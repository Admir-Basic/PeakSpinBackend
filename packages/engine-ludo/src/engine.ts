import type { ActionResult } from '@peakspin/engine-core';
import { createRng } from '@peakspin/rng';
import { LUDO_PLANT_POWERS, ludoTrapCount, type LudoPower, type LudoRules, type LudoTrap } from '@peakspin/rules-schema';
import { absField, ludoBoardOf, trailCells, type LudoBoard } from './board';
import { IN_BASE, type LudoAction, type LudoEvent, type LudoRejectionCode, type LudoResult, type LudoSetup, type LudoState, type TrailEffect } from './types';

type Result = ActionResult<LudoState, LudoEvent>;

const reject = (state: LudoState, code: LudoRejectionCode, message: string = code): Result => ({ ok: false, state, error: { code, message } });

export const boardOf = (s: Pick<LudoState, 'rules'>): LudoBoard => ludoBoardOf(s.rules);

/** planinska staza (kampanja, faza 6) */
export const isTrail = (s: Pick<LudoState, 'rules'>) => s.rules.board.shape === 'trail';

/** Kocka: zavisi samo od seeda i rednog broja bacanja u partiji. */
export function ludoDie(seed: string, rollCount: number): number {
  return createRng(seed, 'ludo', rollCount).int(1, 6);
}

export function createLudo(rules: LudoRules, seed: string, setup: LudoSetup): LudoState {
  const board = ludoBoardOf(rules);
  const trail = rules.board.shape === 'trail';
  const cells = trail ? trailCells(rules) : [];
  const colors = [...setup.colors];
  const ok = colors.length >= 2 && colors.length <= board.colors && new Set(colors).size === colors.length && colors.every((c) => Number.isInteger(c) && c >= 0 && c < board.colors);
  if (!ok) throw new Error(`neispravna mjesta: ${JSON.stringify(setup.colors)}`);
  const s: LudoState = {
    rules,
    seed,
    colors,
    status: 'ready',
    endReason: null,
    nowMs: 0,
    phaseStartMs: 0,
    pieces: colors.map(() => Array.from({ length: rules.pieces.count }, () => IN_BASE)),
    current: 0,
    phase: 'roll',
    dice: null,
    rollCount: 0,
    triesLeft: 1,
    sixesInRow: 0,
    finished: [],
    bots: [...new Set(setup.bots ?? [])].filter((i) => Number.isInteger(i) && i >= 0 && i < colors.length).sort((a, b) => a - b),
    resigned: colors.map(() => false),
    stats: colors.map(() => ({ rolls: 0, sixes: 0, moves: 0, captures: 0, captured: 0, picked: 0, powers: 0, crystals: 0, bombed: 0, slept: 0 })),
    turns: 0,
    powerFields: [],
    pockets: colors.map(() => []),
    shield: colors.map(() => null),
    frozen: colors.map(() => false),
    skipped: colors.map(() => false),
    powerUsed: false,
    extra: false,
    offer: false,
    powerDraws: 0,
    fieldSpawns: 0,
    bridgeLeft: cells.map((c) => (c?.kind === 'bridge' ? (c.hold ?? 3) : 0)),
    crystals: cells.flatMap((c, i) => (c?.kind === 'crystal' ? [i] : [])),
    round: 0,
    traps: [],
    sleep: colors.map(() => Array.from({ length: rules.pieces.count }, () => 0)),
    trapSpawns: 0,
  };
  // v7: sa `every` > 0 partija počinje sa jednim "?" i bez zamki, ostalo niče postepeno (`growBoard`)
  if (powersOn(s)) for (let i = 0; i < (fieldsEvery(s) > 0 ? Math.min(1, rules.powers.fields) : rules.powers.fields); i++) spawnField(s, []);
  if (trapsOn(s) && trapsEvery(s) === 0) {
    for (let i = 0; i < ludoTrapCount(rules.traps.bombs, colors.length); i++) spawnTrap(s, 'bomb', null);
    for (let i = 0; i < ludoTrapCount(rules.traps.beds, colors.length); i++) spawnTrap(s, 'bed', null);
  }
  return s;
}

/** svakih koliko poteza niče novo "?" polje / nova zamka (v7); 0 = sve od početka, uzeto odmah niče ponovo */
const fieldsEvery = (s: Pick<LudoState, 'rules'>) => s.rules.powers?.every ?? 0;
const trapsEvery = (s: Pick<LudoState, 'rules'>) => s.rules.traps?.every ?? 0;

/**
 * Početak poteza (v7): svakih `powers.every` poteza nikne "?" polje, svakih `traps.every` bomba ili krevet,
 * dok ih ne bude koliko pravila kažu (zamke koje su postavili igrači se ne broje). Vrsta zamke: ona koje
 * nedostaje, a kad nedostaju obje, nasumično (seed + redni broj zamke).
 */
function growBoard(s: LudoState, events: LudoEvent[]) {
  const fe = fieldsEvery(s);
  if (powersOn(s) && fe > 0 && s.turns % fe === 0 && s.powerFields.length < s.rules.powers.fields) spawnField(s, events);
  const te = trapsEvery(s);
  if (!trapsOn(s) || te <= 0 || s.turns % te !== 0) return;
  const n = s.colors.length;
  const missing = (['bomb', 'bed'] as const).filter((k) => s.traps.filter((t) => t.by === undefined && t.kind === k).length < ludoTrapCount(k === 'bomb' ? s.rules.traps.bombs : s.rules.traps.beds, n));
  if (missing.length === 0) return;
  const kind = missing.length === 1 ? missing[0]! : createRng(s.seed, 'ludo-trap-kind', s.trapSpawns).pick(missing);
  spawnTrap(s, kind, events);
}

const powersOn = (s: Pick<LudoState, 'rules'>) => !!s.rules.powers?.enabled;
/** zamke (v5): samo na plus tabli */
const trapsOn = (s: Pick<LudoState, 'rules'>) => !!s.rules.traps?.enabled && !isTrail(s);

/** Slobodna polja staze: nisu startovi, "?" ni zamke i na njima ne stoji figura. */
function freeFields(s: LudoState): number[] {
  const b = boardOf(s);
  const taken = new Set<number>([...b.starts, ...s.powerFields, ...(s.traps ?? []).map((t) => t.field)]);
  s.pieces.forEach((ps, seat) => ps.forEach((p) => p >= 0 && p < b.track && taken.add(absField(b, s.colors[seat]!, p))));
  const free: number[] = [];
  for (let f = 0; f < b.track; f++) if (!taken.has(f)) free.push(f);
  return free;
}

/** Nova zamka na slobodnom polju (seed + redni broj); nema mjesta = nema zamke. */
function spawnTrap(s: LudoState, kind: LudoTrap, events: LudoEvent[] | null) {
  const free = freeFields(s);
  const k = s.trapSpawns;
  s.trapSpawns += 1;
  if (free.length === 0) return;
  const field = createRng(s.seed, 'ludo-trap', k).pick(free);
  s.traps.push({ field, kind });
  events?.push({ type: 'trapSpawned', field, kind });
}

/** Zamka na apsolutnom polju staze, ili null. */
export function trapAt(s: Pick<LudoState, 'traps'>, field: number): LudoTrap | null {
  return s.traps?.find((t) => t.field === field)?.kind ?? null;
}

/** Figura spava (ne može se pomjeriti). */
export const asleep = (s: Pick<LudoState, 'sleep'>, seat: number, piece: number) => (s.sleep?.[seat]?.[piece] ?? 0) > 0;

/**
 * Figura je stala na stazi: bomba = nazad u kolibu, krevet = zaspi. Zamka nestane i nikne nova (zamka koju je
 * postavio igrač, v6, se ne obnavlja). Figura pod štitom je zaštićena (zamka ipak nestane).
 */
function stepOnTrap(s: LudoState, seat: number, piece: number, events: LudoEvent[]) {
  // postavljene zamke (v6) postoje i kad zamke u pravilima nisu uključene
  if (isTrail(s) || !s.traps?.length) return;
  const b = boardOf(s);
  const p = s.pieces[seat]![piece]!;
  if (p < 0 || p >= b.track) return;
  const field = absField(b, s.colors[seat]!, p);
  const idx = s.traps.findIndex((t) => t.field === field);
  if (idx < 0) return;
  const { kind, by } = s.traps[idx]!;
  s.traps.splice(idx, 1);
  const blocked = s.shield[seat] === piece;
  events.push({ type: 'trap', seat, piece, field, kind, ...(blocked ? { blocked: true } : {}) });
  if (!blocked) {
    if (kind === 'bomb') {
      s.pieces[seat]![piece] = IN_BASE;
      s.stats[seat]!.bombed += 1;
    } else {
      s.sleep[seat]![piece] = 2;
      s.stats[seat]!.slept += 1;
    }
  }
  if (by === undefined && trapsOn(s) && trapsEvery(s) === 0) spawnTrap(s, kind, events);
}

const isPlant = (p: LudoPower): p is LudoTrap => (LUDO_PLANT_POWERS as readonly string[]).includes(p);

/** Polja na koja igrač sada smije postaviti bombu ili krevet (v6): slobodna polja staze, ne na planinskoj stazi. */
export function ludoPlantFields(s: LudoState): number[] {
  return isTrail(s) ? [] : freeFields(s);
}

/** Potez mjesta je prošao (odigran ili preskočen): san njegovih figura se smanji, na 0 se bude. */
function passSleep(s: LudoState, seat: number, events: LudoEvent[]) {
  const z = s.sleep?.[seat];
  if (!z) return;
  z.forEach((v, piece) => {
    if (v <= 0) return;
    z[piece] = v - 1;
    if (v === 1) events.push({ type: 'woke', seat, piece });
  });
}

/**
 * Novo "?" polje: nasumično (seed + redni broj) među poljima staze koja nisu startovi, nisu već "?" i
 * na kojima ne stoji figura. Nema mjesta = nema novog polja.
 */
function spawnField(s: LudoState, events: LudoEvent[] | null) {
  const free = freeFields(s);
  const k = s.fieldSpawns;
  s.fieldSpawns += 1;
  if (free.length === 0) return;
  const field = createRng(s.seed, 'ludo-field', k).pick(free);
  s.powerFields.push(field);
  events?.push({ type: 'powerSpawned', field });
}

/** Figura je stala na stazi: ako je tu "?" i ima mjesta u džepu, uzima pojačanje i niče novo polje. */
function pickPower(s: LudoState, seat: number, piece: number, events: LudoEvent[]) {
  if (!powersOn(s)) return;
  const b = boardOf(s);
  const p = s.pieces[seat]![piece]!;
  if (p < 0 || p >= b.track) return;
  const field = absField(b, s.colors[seat]!, p);
  const idx = s.powerFields.indexOf(field);
  if (idx < 0 || s.pockets[seat]!.length >= s.rules.powers.pocket) return;
  s.powerFields.splice(idx, 1);
  // planinska staza nema bombu ni krevet (izvlači se samo iz ostalih)
  const list = isTrail(s) ? s.rules.powers.list.filter((p) => !isPlant(p)) : s.rules.powers.list;
  const power = createRng(s.seed, 'ludo-power', s.powerDraws).pick(list.length ? list : s.rules.powers.list) as LudoPower;
  s.powerDraws += 1;
  s.pockets[seat]!.push(power);
  s.stats[seat]!.picked += 1;
  events.push({ type: 'powerPicked', seat, piece, field, power });
  // v7: novo polje dolazi sa `growBoard`
  if (fieldsEvery(s) === 0) spawnField(s, events);
}

const draft = (s: LudoState): LudoState => ({
  ...s,
  pieces: s.pieces.map((p) => [...p]),
  finished: [...s.finished],
  resigned: [...s.resigned],
  stats: s.stats.map((x) => ({ ...x })),
  powerFields: [...s.powerFields],
  pockets: s.pockets.map((p) => [...p]),
  shield: [...s.shield],
  frozen: [...s.frozen],
  skipped: [...s.skipped],
  bridgeLeft: [...s.bridgeLeft],
  crystals: [...s.crystals],
  traps: (s.traps ?? []).map((t) => ({ ...t })),
  sleep: (s.sleep ?? s.pieces.map((p) => p.map(() => 0))).map((z) => [...z]),
});

const exitValue = (r: LudoRules, d: number) => d === 6 || (r.start.exitOn === 'oneOrSix' && d === 1);
const isDone = (s: LudoState, seat: number) => s.finished.includes(seat) || s.resigned[seat]!;

/** sve figure su u kućici */
export function seatHome(s: LudoState, seat: number): boolean {
  const t = boardOf(s).track;
  return s.pieces[seat]!.every((p) => p >= t);
}

/** Ko stoji na apsolutnom polju staze (mjesto i figura), ili null. */
export function occupant(s: LudoState, field: number): { seat: number; piece: number } | null {
  const b = boardOf(s);
  for (let seat = 0; seat < s.pieces.length; seat++) {
    const ps = s.pieces[seat]!;
    for (let i = 0; i < ps.length; i++) {
      const p = ps[i]!;
      if (p >= 0 && p < b.track && absField(b, s.colors[seat]!, p) === field) return { seat, piece: i };
    }
  }
  return null;
}

/**
 * Gdje figura stiže za bacanje `d` (napredak), ili null kad potez nije moguć.
 * Ne gleda obavezne poteze (izlazak, start, jedenje); to radi `ludoMoves`.
 */
export function ludoTarget(s: LudoState, seat: number, piece: number, d: number): number | null {
  // zamke: figura koja spava se ne pomjera
  if (asleep(s, seat, piece)) return null;
  if (isTrail(s)) return trailMove(s, seat, piece, d)?.final ?? null;
  const b = boardOf(s);
  const r = s.rules;
  const own = s.pieces[seat]!;
  const p = own[piece];
  if (p === undefined) return null;
  const ownAt = (q: number) => own.some((x, i) => i !== piece && x === q);
  if (p === IN_BASE) {
    if (!exitValue(r, d) || ownAt(0)) return null;
    return landingOk(s, seat, 0) ? 0 : null;
  }
  const last = b.track + b.home - 1;
  let to = p + d;
  if (to > last) {
    if (r.home.exactRoll) return null;
    to = last;
  }
  if (to >= b.track) {
    // u kućici: zauzeto mjesto se ne smije zauzeti, a bez preskakanja ni preći
    const from = Math.max(p + 1, b.track);
    if (!r.home.exactRoll && p + d > last) {
      // veći broj staje na zadnje slobodno mjesto do kojeg se može doći
      let best: number | null = null;
      for (let q = from; q <= last; q++) {
        if (ownAt(q)) {
          if (!r.home.jumpInHome) break;
          continue;
        }
        best = q;
      }
      return best !== null && best > p ? best : null;
    }
    if (ownAt(to)) return null;
    if (!r.home.jumpInHome) for (let q = from; q < to; q++) if (ownAt(q)) return null;
    return to;
  }
  if (ownAt(to)) return null;
  return landingOk(s, seat, to) ? to : null;
}

/** tuđa figura na sigurnom startu se ne može pojesti, pa se tu ne može ni stati */
function landingOk(s: LudoState, seat: number, p: number): boolean {
  const b = boardOf(s);
  const field = absField(b, s.colors[seat]!, p);
  const occ = occupant(s, field);
  if (!occ || occ.seat === seat) return true;
  // Zabava: figura pod štitom se ne može pojesti
  if (s.shield[occ.seat] === occ.piece) return false;
  if (!s.rules.capture.safeStart) return true;
  const victimP = s.pieces[occ.seat]![occ.piece]!;
  return victimP !== 0;
}

/** da li potez jede tuđu figuru */
export function ludoCaptures(s: LudoState, seat: number, to: number): { seat: number; piece: number } | null {
  const b = boardOf(s);
  if (to < 0 || to >= b.track) return null;
  if (isTrail(s)) return trailCamp(s, to) ? null : opponentAt(s, seat, to);
  const occ = occupant(s, absField(b, s.colors[seat]!, to));
  return occ && occ.seat !== seat ? occ : null;
}

// ─────────────────────────── planinska staza (faza 6) ───────────────────────────

/** kamp: sigurno polje (polje 0 i polja `camp`), na njemu može stajati više figura bilo koje boje */
export function trailCamp(s: Pick<LudoState, 'rules'>, field: number): boolean {
  return field === 0 || trailCells(s.rules)[field]?.kind === 'camp';
}

/** Tuđa figura na polju (ne gleda kampove), ili null. */
function opponentAt(s: LudoState, seat: number, field: number): { seat: number; piece: number } | null {
  for (let other = 0; other < s.pieces.length; other++) {
    if (other === seat) continue;
    const i = s.pieces[other]!.indexOf(field);
    if (i >= 0) return { seat: other, piece: i };
  }
  return null;
}

/** Gdje ide pojedena ili pala figura sa polja `field`: zadnji kamp ispod nje (bez polazka), inače u kolibu dole. */
export function trailReturn(s: Pick<LudoState, 'rules'>, field: number): number {
  const cells = trailCells(s.rules);
  for (let q = Math.min(field, cells.length) - 1; q >= 1; q--) if (cells[q]?.kind === 'camp') return q;
  return IN_BASE;
}

export interface TrailMove {
  /** polje na koje je figura stala bacanjem */
  landing: number;
  /** gdje figura završi poslije polja (odron, led, žičara, vjetar, most) */
  final: number;
  effect: TrailEffect | null;
  /** koraci za animaciju (do `landing`; sa odbijanjem od vrha i nazad) */
  path: number[];
}

/**
 * Potez na planinskoj stazi, ili null kad ne može. Polja ne lančaju (odron ne pokreće novi odron), osim što
 * figura koju polje odnese na pukli most pada. Na kampu nema jedenja i može stajati više figura; drugdje svoja
 * figura blokira polje, a tuđa se pojede (vraća se na zadnji kamp ispod sebe).
 */
export function trailMove(s: LudoState, seat: number, piece: number, d: number): TrailMove | null {
  const T = boardOf(s).track;
  const cells = trailCells(s.rules);
  const own = s.pieces[seat]!;
  const p = own[piece];
  if (p === undefined || p >= T) return null;
  if (p === IN_BASE) return exitValue(s.rules, d) ? { landing: 0, final: 0, effect: null, path: [0] } : null;
  const path: number[] = [];
  let landing = p + d;
  if (landing > T) {
    if (!s.rules.trail.bounce) return null;
    for (let q = p + 1; q <= T; q++) path.push(q);
    landing = 2 * T - landing;
    for (let q = T - 1; q >= landing; q--) path.push(q);
  } else for (let q = p + 1; q <= landing; q++) path.push(q);
  if (landing === T) return { landing, final: T, effect: null, path };
  const camp = (q: number) => trailCamp(s, q);
  const ownAt = (q: number) => q >= 0 && q < T && !camp(q) && own.some((x, i) => i !== piece && x === q);
  const anyAt = (q: number) => s.pieces.some((ps, os) => ps.some((x, i) => x === q && !(os === seat && i === piece)));
  const broken = (q: number) => cells[q]?.kind === 'bridge' && (s.bridgeLeft[q] ?? 0) <= 0;
  let final = landing;
  let effect: TrailEffect | null = null;
  const c = cells[landing];
  if (c?.kind === 'bridge' && (s.bridgeLeft[landing] ?? 0) <= 1) {
    // pukao most ili ovaj korak ga lomi: pada do kampa
    final = trailReturn(s, landing);
    effect = 'fall';
  } else if (c?.kind === 'rockfall') {
    final = Math.max(0, landing - 3);
    while (final > 0 && ownAt(final)) final--;
    effect = 'rockfall';
  } else if (c?.kind === 'ice') {
    let q = landing;
    while (q < T && cells[q]?.kind === 'ice') q++;
    final = q;
    effect = 'ice';
  } else if (c?.kind === 'lift' && c.to !== undefined && !ownAt(c.to)) {
    final = c.to;
    effect = 'lift';
  } else if (c?.kind === 'wind') {
    let q = landing + 1;
    while (q < T && anyAt(q)) q++;
    if (q < T) {
      final = q;
      effect = 'wind';
    }
  }
  if (effect && effect !== 'fall' && final >= 0 && final < T && broken(final)) {
    final = trailReturn(s, final);
    effect = 'fall';
  }
  if (ownAt(final)) return null;
  // Zabava i na stazi: figura pod štitom se ne može pojesti
  if (final >= 0 && final < T && !camp(final)) {
    const o = opponentAt(s, seat, final);
    if (o && s.shield[o.seat] === o.piece) return null;
  }
  return { landing, final, effect, path };
}

/** Lavina (boss): figure u zoni ispod vrha (osim na kampu) se vraćaju do kampa ispod zone. */
function avalanche(s: LudoState, events: LudoEvent[]) {
  const T = boardOf(s).track;
  const zoneStart = Math.max(1, T - s.rules.trail.avalanche.zone);
  const dest = trailReturn(s, zoneStart);
  const moves: { seat: number; piece: number; from: number; to: number }[] = [];
  s.pieces.forEach((ps, seat) =>
    ps.forEach((p, piece) => {
      if (p >= zoneStart && p < T && !trailCamp(s, p)) {
        ps[piece] = dest;
        moves.push({ seat, piece, from: p, to: dest });
      }
    }),
  );
  events.push({ type: 'avalanche', moves });
}

/** Lavina za koliko krugova (null = nema lavine). */
export function avalancheIn(s: LudoState): number | null {
  const every = isTrail(s) ? s.rules.trail.avalanche.every : 0;
  if (every <= 0) return null;
  return every - (s.round % every);
}

function doTrailMove(s: LudoState, piece: number, at: number, events: LudoEvent[]) {
  const seat = s.current;
  const T = boardOf(s).track;
  const d = s.dice!;
  const from = s.pieces[seat]![piece]!;
  const m = trailMove(s, seat, piece, d)!;
  s.pieces[seat]![piece] = m.final;
  s.stats[seat]!.moves += 1;
  events.push({ type: 'moved', seat, piece, from, to: m.final, path: m.path });
  if (from === IN_BASE) events.push({ type: 'entered', seat, piece });
  // mostovi preko kojih je figura prešla (i na koji je stala) gube jedan prelazak
  const cells = trailCells(s.rules);
  const broke: number[] = [];
  for (const q of new Set(m.path)) {
    if (q <= 0 || q >= T || cells[q]?.kind !== 'bridge' || s.bridgeLeft[q]! <= 0) continue;
    s.bridgeLeft[q] = s.bridgeLeft[q]! - 1;
    if (s.bridgeLeft[q] === 0) broke.push(q);
  }
  for (const q of broke) events.push({ type: 'bridgeBroke', field: q });
  if (m.effect) events.push({ type: 'trail', seat, piece, effect: m.effect, from: m.landing, to: m.final });
  // ko stoji na mostu koji je upravo pukao, pada
  for (const q of broke)
    s.pieces.forEach((ps, os) =>
      ps.forEach((p, oi) => {
        if (p !== q) return;
        const to = trailReturn(s, q);
        ps[oi] = to;
        events.push({ type: 'trail', seat: os, piece: oi, effect: 'fall', from: q, to });
      }),
    );
  const fin = s.pieces[seat]![piece]!;
  if (fin >= 0 && fin < T) {
    const ci = s.crystals.indexOf(fin);
    if (ci >= 0) {
      s.crystals.splice(ci, 1);
      s.stats[seat]!.crystals += 1;
      events.push({ type: 'crystal', seat, piece, field: fin });
    }
    const victim = trailCamp(s, fin) ? null : opponentAt(s, seat, fin);
    if (victim) {
      const to = trailReturn(s, fin);
      s.pieces[victim.seat]![victim.piece] = to;
      s.stats[seat]!.captures += 1;
      s.stats[victim.seat]!.captured += 1;
      events.push({ type: 'captured', seat, piece, victimSeat: victim.seat, victimPiece: victim.piece, field: fin, to });
    }
  }
  if (fin >= T) events.push({ type: 'homed', seat, piece, spot: s.pieces[seat]!.filter((p) => p >= T).length - 1 });
  afterMove(s, seat, d, at, events);
}

/** Dozvoljene figure za bacanje `d` (sa obaveznim potezima iz pravila). */
export function ludoMoves(s: LudoState, seat: number, d: number): number[] {
  const r = s.rules;
  const own = s.pieces[seat]!;
  const all: { piece: number; to: number }[] = [];
  own.forEach((_, i) => {
    const to = ludoTarget(s, seat, i, d);
    if (to !== null) all.push({ piece: i, to });
  });
  if (all.length === 0) return [];
  let list = all;
  const inBase = own.some((p) => p === IN_BASE);
  const exits = list.filter((m) => own[m.piece] === IN_BASE);
  if (r.start.mustExit && exits.length > 0) list = exits;
  else if (r.start.mustClearStart && inBase && !isTrail(s)) {
    const fromStart = list.filter((m) => own[m.piece] === 0);
    if (fromStart.length > 0) list = fromStart;
  }
  if (r.capture.mustCapture) {
    const caps = all.filter((m) => ludoCaptures(s, seat, m.to));
    if (caps.length > 0) {
      const both = caps.filter((m) => list.includes(m));
      list = both.length > 0 ? both : caps;
    }
  }
  return list.map((m) => m.piece);
}

/** Igrač nema figuru koja bi se ikad mogla pomjeriti malim brojem: sve su u kolibi ili složene na kraju kućice. */
function stuck(s: LudoState, seat: number): boolean {
  const b = boardOf(s);
  const own = s.pieces[seat]!;
  if (own.some((p) => p >= 0 && p < b.track)) return false;
  // staza: figure na vrhu se ne pomjeraju
  if (isTrail(s)) return true;
  // figure u kućici moraju biti zbijene na kraju (ne mogu se pomjeriti)
  const home = own.filter((p) => p >= b.track).sort((a, c) => c - a);
  return home.every((p, i) => p === b.track + b.home - 1 - i);
}

const triesFor = (s: LudoState, seat: number) => (s.rules.start.threeTries && stuck(s, seat) ? 3 : 1);

/** Zadani potez (sat poteza istekao): jedenje, pa izlazak, pa figura koja je najdalje. */
export function defaultMove(s: LudoState, seat: number, d: number): number | null {
  const moves = ludoMoves(s, seat, d);
  if (moves.length === 0) return null;
  const score = (i: number) => {
    const to = ludoTarget(s, seat, i, d)!;
    const p = s.pieces[seat]![i]!;
    const b = boardOf(s);
    const trap = to >= 0 && to < b.track && !isTrail(s) ? trapAt(s, absField(b, s.colors[seat]!, to)) : null;
    const trapCost = trap === 'bomb' ? 2000 : trap === 'bed' ? 300 : 0;
    return (ludoCaptures(s, seat, to) ? 1000 : 0) + (p === IN_BASE ? 500 : 0) + p - trapCost;
  };
  return [...moves].sort((a, c) => score(c) - score(a) || a - c)[0]!;
}

export function ludoLegalActions(s: LudoState): LudoAction[] {
  if (s.status === 'ready') return [{ type: 'start', at: 0 }];
  if (s.status !== 'playing') return [];
  const seat = s.current;
  if (s.offer) return [{ type: 'pass', at: s.nowMs, seat }, { type: 'power', at: s.nowMs, seat, power: 'extra' }];
  if (s.phase === 'roll') return [{ type: 'roll', at: s.nowMs, seat }];
  return ludoMoves(s, seat, s.dice!).map((piece) => ({ type: 'move', at: s.nowMs, seat, piece }));
}

/** progres za poredak onih koji nisu završili: prvo broj figura u kućici, pa pređena polja (v4) */
function progress(s: LudoState, seat: number): number {
  const ps = s.pieces[seat]!;
  const track = boardOf(s).track;
  return ps.filter((p) => p >= track).length * 10000 + ps.reduce((a, p) => a + (p + 1), 0);
}

export function buildLudoResult(s: LudoState): LudoResult | null {
  if (s.status !== 'ended' || !s.endReason) return null;
  const n = s.colors.length;
  const rest = Array.from({ length: n }, (_, i) => i).filter((i) => !s.finished.includes(i));
  rest.sort((a, c) => Number(s.resigned[a]) - Number(s.resigned[c]) || progress(s, c) - progress(s, a) || a - c);
  const order = [...s.finished, ...rest];
  const places = Array.from({ length: n }, (_, i) => order.indexOf(i) + 1);
  const b = boardOf(s);
  return {
    order,
    places,
    winner: order[0]!,
    endReason: s.endReason,
    durationMs: s.nowMs,
    turns: s.turns,
    rolls: s.rollCount,
    stats: s.stats.map((x) => ({ ...x })),
    home: s.pieces.map((ps) => ps.filter((p) => p >= b.track).length),
  };
}

/**
 * Kraj kad ostane najviše jedan igrač koji igra (ili prvi završi, firstFinish), ili kad su svi ljudi gotovi a igraju
 * još samo botovi (`setup.bots`): ostatak poretka je po napretku, bez čekanja.
 */
function checkEnd(s: LudoState, events: LudoEvent[]): boolean {
  const active = s.colors.map((_, i) => i).filter((i) => !isDone(s, i));
  const anyResigned = s.resigned.some(Boolean);
  const bots = s.bots ?? [];
  const onlyBotsLeft = bots.length > 0 && bots.length < s.colors.length && active.every((i) => bots.includes(i));
  if ((s.rules.end.mode === 'firstFinish' && s.finished.length > 0) || active.length <= 1 || onlyBotsLeft) {
    s.status = 'ended';
    s.endReason = s.finished.length > 0 || !anyResigned ? 'finished' : 'resigned';
    s.phase = 'roll';
    s.dice = null;
    events.push({ type: 'ended', reason: s.endReason });
    return true;
  }
  return false;
}

/** Početak poteza mjesta (ili preskočenog poteza): štit tog igrača ističe. */
function endShield(s: LudoState, seat: number, events: LudoEvent[]) {
  const piece = s.shield[seat];
  if (piece === null || piece === undefined) return;
  s.shield[seat] = null;
  events.push({ type: 'shieldEnded', seat, piece });
}

/**
 * Potez bi prešao na sljedećeg (v6): Odigraj opet iskorišteno u ovom potezu = još jedno bacanje; upravo izvučeno
 * Odigraj opet (u ovom potezu još bez pojačanja) = ponuda (igrač bira). Inače sljedeći igrač.
 */
function endTurn(s: LudoState, at: number, events: LudoEvent[]) {
  const seat = s.current;
  if (s.extra) {
    s.extra = false;
    againRoll(s, seat, at);
    events.push({ type: 'rollAgain', seat, extra: true });
    return;
  }
  const picked = events.some((e) => e.type === 'powerPicked' && e.seat === seat && e.power === 'extra');
  if (picked && !s.powerUsed && s.pockets[seat]!.includes('extra')) {
    s.offer = true;
    s.phase = 'roll';
    s.dice = null;
    s.phaseStartMs = at;
    events.push({ type: 'extraOffer', seat });
    return;
  }
  nextTurn(s, at, events);
}

/** Isti igrač baca ponovo kao na početku poteza (Odigraj opet). */
function againRoll(s: LudoState, seat: number, at: number) {
  s.phase = 'roll';
  s.dice = null;
  s.sixesInRow = 0;
  s.triesLeft = triesFor(s, seat);
  s.phaseStartMs = at;
}

function nextTurn(s: LudoState, at: number, events: LudoEvent[]) {
  const n = s.colors.length;
  s.extra = false;
  s.offer = false;
  // potez igrača koji je bio na redu je prošao: njegove figure se bude (ili spavaju još jedan potez)
  passSleep(s, s.current, events);
  let seat = s.current;
  for (let k = 0; k < 2 * n; k++) {
    seat = (seat + 1) % n;
    if (isDone(s, seat)) continue;
    if (s.frozen[seat]) {
      // zaleđen: preskače ovaj potez (i ne može biti ponovo zaleđen dok ne odigra); preskočen potez je i potez sna
      s.frozen[seat] = false;
      s.skipped[seat] = true;
      endShield(s, seat, events);
      events.push({ type: 'skipped', seat });
      passSleep(s, seat, events);
      continue;
    }
    break;
  }
  s.skipped[seat] = false;
  s.powerUsed = false;
  endShield(s, seat, events);
  if (isTrail(s) && seat === 0) {
    s.round += 1;
    const every = s.rules.trail.avalanche.every;
    if (every > 0 && s.round % every === 0) avalanche(s, events);
  }
  s.current = seat;
  s.phase = 'roll';
  s.dice = null;
  s.sixesInRow = 0;
  s.triesLeft = triesFor(s, seat);
  s.phaseStartMs = at;
  s.turns += 1;
  growBoard(s, events);
  events.push({ type: 'turn', seat });
}

function doRoll(s: LudoState, at: number, events: LudoEvent[]) {
  const seat = s.current;
  const value = ludoDie(s.seed, s.rollCount);
  s.rollCount += 1;
  s.stats[seat]!.rolls += 1;
  if (value === 6) {
    s.stats[seat]!.sixes += 1;
    s.sixesInRow += 1;
  }
  events.push({ type: 'rolled', seat, value, rollCount: s.rollCount });
  const moves = ludoMoves(s, seat, value);
  if (moves.length > 0) {
    s.phase = 'move';
    s.dice = value;
    s.phaseStartMs = at;
    return;
  }
  s.triesLeft -= 1;
  const sixAgain = value === 6 && moreSixes(s);
  const again = s.triesLeft > 0 || sixAgain;
  events.push({ type: 'noMove', seat, value, again });
  if (again) {
    if (sixAgain) s.triesLeft = Math.max(s.triesLeft, 1);
    s.dice = value;
    s.phaseStartMs = at;
    return;
  }
  endTurn(s, at, events);
}

/** Figura staje na `to`: jedenje i "?" polje. */
function placePiece(s: LudoState, seat: number, piece: number, from: number, to: number, path: number[], events: LudoEvent[]) {
  const b = boardOf(s);
  const victim = ludoCaptures(s, seat, to);
  s.pieces[seat]![piece] = to;
  s.stats[seat]!.moves += 1;
  events.push({ type: 'moved', seat, piece, from, to, path });
  if (from === IN_BASE) events.push({ type: 'entered', seat, piece });
  if (victim) {
    s.pieces[victim.seat]![victim.piece] = IN_BASE;
    s.stats[seat]!.captures += 1;
    s.stats[victim.seat]!.captured += 1;
    events.push({ type: 'captured', seat, piece, victimSeat: victim.seat, victimPiece: victim.piece, field: absField(b, s.colors[seat]!, to) });
    // pojedena figura se budi
    if (s.sleep[victim.seat]) s.sleep[victim.seat]![victim.piece] = 0;
  }
  stepOnTrap(s, seat, piece, events);
  pickPower(s, seat, piece, events);
}

function doMove(s: LudoState, piece: number, at: number, events: LudoEvent[]) {
  if (isTrail(s)) return doTrailMove(s, piece, at, events);
  const seat = s.current;
  const b = boardOf(s);
  const d = s.dice!;
  const from = s.pieces[seat]![piece]!;
  const to = ludoTarget(s, seat, piece, d)!;
  const path: number[] = [];
  if (from === IN_BASE) path.push(0);
  else for (let q = from + 1; q <= to; q++) path.push(q);
  placePiece(s, seat, piece, from, to, path, events);
  if (to >= b.track && from < b.track) {
    events.push({ type: 'homed', seat, piece, spot: to - b.track });
    if (s.shield[seat] === piece) s.shield[seat] = null;
  }
  afterMove(s, seat, d, at, events);
}

/** Šestica baca ponovo: `sixLimit` 0 = dok god pada šestica (v6), inače najviše toliko zaredom. */
function moreSixes(s: LudoState): boolean {
  return s.rules.dice.sixAgain && (s.rules.dice.sixLimit === 0 || s.sixesInRow < s.rules.dice.sixLimit);
}

/** Kraj poteza: završena figura, šestica baca ponovo, ili sljedeći igrač. */
function afterMove(s: LudoState, seat: number, d: number, at: number, events: LudoEvent[]) {
  if (seatHome(s, seat) && !s.finished.includes(seat)) {
    s.finished.push(seat);
    events.push({ type: 'seatFinished', seat, place: s.finished.length });
    if (checkEnd(s, events)) return;
    nextTurn(s, at, events);
    return;
  }
  if (d === 6 && moreSixes(s)) {
    s.phase = 'roll';
    s.dice = null;
    s.triesLeft = 1;
    s.phaseStartMs = at;
    events.push({ type: 'rollAgain', seat });
    return;
  }
  endTurn(s, at, events);
}

export function applyLudoAction(state: LudoState, action: LudoAction): Result {
  if (action.type === 'start') {
    if (state.status !== 'ready') return reject(state, 'ALREADY_STARTED');
    const s = draft(state);
    s.status = 'playing';
    s.nowMs = 0;
    s.phaseStartMs = 0;
    s.triesLeft = triesFor(s, 0);
    s.turns = 1;
    return { ok: true, state: s, events: [{ type: 'started' }, { type: 'turn', seat: 0 }] };
  }
  if (state.status === 'ready') return reject(state, 'NOT_STARTED');
  if (state.status === 'ended') return reject(state, 'ENDED');
  if (action.at < state.nowMs) return reject(state, 'TIME_ORDER');
  if (!Number.isInteger(action.seat) || action.seat < 0 || action.seat >= state.colors.length) return reject(state, 'BAD_SEAT');

  if (action.type === 'resign') {
    if (isDone(state, action.seat)) return reject(state, 'BAD_SEAT');
    const s = draft(state);
    s.nowMs = action.at;
    s.resigned[action.seat] = true;
    s.pieces[action.seat] = s.pieces[action.seat]!.map(() => IN_BASE);
    s.shield[action.seat] = null;
    s.frozen[action.seat] = false;
    if (s.sleep[action.seat]) s.sleep[action.seat] = s.sleep[action.seat]!.map(() => 0);
    const events: LudoEvent[] = [{ type: 'resigned', seat: action.seat }];
    if (checkEnd(s, events)) return { ok: true, state: s, events };
    if (s.current === action.seat) nextTurn(s, action.at, events);
    return { ok: true, state: s, events };
  }

  if (action.seat !== state.current) return reject(state, 'NOT_YOUR_TURN');
  const s = draft(state);
  s.nowMs = action.at;
  const events: LudoEvent[] = [];

  switch (action.type) {
    case 'roll':
      if (state.phase !== 'roll' || state.offer) return reject(state, 'WRONG_PHASE');
      doRoll(s, action.at, events);
      break;
    case 'pass':
      if (!state.offer) return reject(state, 'NO_OFFER');
      s.offer = false;
      events.push({ type: 'passed', seat: action.seat });
      nextTurn(s, action.at, events);
      break;
    case 'move': {
      if (state.phase !== 'move') return reject(state, 'WRONG_PHASE');
      if (!Number.isInteger(action.piece) || action.piece < 0 || action.piece >= state.pieces[action.seat]!.length) return reject(state, 'BAD_PIECE');
      if (!ludoMoves(state, action.seat, state.dice!).includes(action.piece)) return reject(state, 'ILLEGAL_MOVE');
      doMove(s, action.piece, action.at, events);
      break;
    }
    case 'timeout': {
      const limit = state.rules.turn.timeSec * 1000;
      if (limit <= 0) return reject(state, 'NO_TIMER');
      if (action.at < state.phaseStartMs + limit) return reject(state, 'TOO_EARLY');
      events.push({ type: 'timedOut', seat: action.seat, phase: state.phase });
      if (state.offer) {
        // ponuda Odigraj opet: karta ostaje, potez ide dalje
        s.offer = false;
        events.push({ type: 'passed', seat: action.seat });
        nextTurn(s, action.at, events);
      } else if (state.phase === 'roll') doRoll(s, action.at, events);
      else doMove(s, defaultMove(state, action.seat, state.dice!)!, action.at, events);
      break;
    }
    case 'power': {
      const why = powerProblem(state, action);
      if (why) return reject(state, why);
      usePower(s, action, events);
      break;
    }
  }
  return { ok: true, state: s, events };
}

/** Zašto pojačanje sada ne može (null = može). */
export function powerProblem(s: LudoState, a: { seat: number; power: LudoPower; piece?: number; target?: number; field?: number }): LudoRejectionCode | null {
  if (!powersOn(s)) return 'NO_POWERS';
  if (s.status !== 'playing') return s.status === 'ready' ? 'NOT_STARTED' : 'ENDED';
  if (a.seat !== s.current) return 'NOT_YOUR_TURN';
  if (!s.pockets[a.seat]?.includes(a.power)) return 'NO_POWER';
  if (s.powerUsed) return 'POWER_USED';
  // ponuda Odigraj opet: sada samo ono (ili pass)
  if (s.offer && a.power !== 'extra') return 'WRONG_PHASE';
  const b = boardOf(s);
  const own = s.pieces[a.seat]!;
  switch (a.power) {
    case 'extra':
      return null;
    case 'shield': {
      const p = a.piece === undefined ? undefined : own[a.piece];
      if (p === undefined || !Number.isInteger(a.piece)) return 'BAD_PIECE';
      return p >= 0 && p < b.track ? null : 'BAD_PIECE';
    }
    case 'reroll':
      return s.phase === 'move' ? null : 'WRONG_PHASE';
    case 'exit': {
      if (s.phase !== 'roll') return 'WRONG_PHASE';
      const piece = a.piece ?? own.indexOf(IN_BASE);
      if (!Number.isInteger(piece) || own[piece] !== IN_BASE) return 'BAD_PIECE';
      if (own.includes(0) || !landingOk(s, a.seat, 0)) return 'ILLEGAL_MOVE';
      return null;
    }
    case 'freeze': {
      if (s.phase !== 'roll') return 'WRONG_PHASE';
      const t = a.target;
      if (t === undefined || !Number.isInteger(t) || t < 0 || t >= s.colors.length || t === a.seat) return 'BAD_TARGET';
      if (isDone(s, t) || s.frozen[t] || s.skipped[t]) return 'BAD_TARGET';
      return null;
    }
    case 'bomb':
    case 'bed': {
      // u bilo kojoj fazi svog poteza, na slobodno polje staze
      const f = a.field;
      if (f === undefined || !Number.isInteger(f)) return 'BAD_FIELD';
      return ludoPlantFields(s).includes(f) ? null : 'BAD_FIELD';
    }
  }
  return 'NO_POWER';
}

/** Pojačanja koja igrač na potezu sada može iskoristiti (sa mogućim figurama / metama). */
export function ludoPowerOptions(s: LudoState): { power: LudoPower; pieces?: number[]; targets?: number[]; fields?: number[] }[] {
  if (!powersOn(s) || s.status !== 'playing' || s.powerUsed) return [];
  const seat = s.current;
  // ponuda Odigraj opet: samo ono
  if (s.offer) return s.pockets[seat]!.includes('extra') ? [{ power: 'extra' }] : [];
  const out: { power: LudoPower; pieces?: number[]; targets?: number[]; fields?: number[] }[] = [];
  for (const power of new Set(s.pockets[seat]!)) {
    if (power === 'shield' || power === 'exit') {
      const pieces = s.pieces[seat]!.map((_, i) => i).filter((piece) => powerProblem(s, { seat, power, piece }) === null);
      if (pieces.length) out.push({ power, pieces });
    } else if (power === 'freeze') {
      const targets = s.colors.map((_, i) => i).filter((target) => powerProblem(s, { seat, power, target }) === null);
      if (targets.length) out.push({ power, targets });
    } else if (isPlant(power)) {
      const fields = ludoPlantFields(s);
      if (fields.length) out.push({ power, fields });
    } else if (powerProblem(s, { seat, power }) === null) out.push({ power });
  }
  return out;
}

function usePower(s: LudoState, a: Extract<LudoAction, { type: 'power' }>, events: LudoEvent[]) {
  const seat = a.seat;
  const pocket = s.pockets[seat]!;
  pocket.splice(pocket.indexOf(a.power), 1);
  s.powerUsed = true;
  s.stats[seat]!.powers += 1;
  switch (a.power) {
    case 'shield':
      s.shield[seat] = a.piece!;
      events.push({ type: 'powerUsed', seat, power: a.power, piece: a.piece! });
      return;
    case 'reroll':
      events.push({ type: 'powerUsed', seat, power: a.power });
      // staro bacanje se ne igra (šestica se ne broji u nizu)
      if (s.dice === 6) s.sixesInRow = Math.max(0, s.sixesInRow - 1);
      s.phase = 'roll';
      s.dice = null;
      s.triesLeft = Math.max(1, s.triesLeft);
      doRoll(s, a.at, events);
      return;
    case 'exit': {
      const piece = a.piece ?? s.pieces[seat]!.indexOf(IN_BASE);
      events.push({ type: 'powerUsed', seat, power: a.power, piece });
      placePiece(s, seat, piece, IN_BASE, 0, [0], events);
      // ima figuru na stazi: nema više tri bacanja
      s.triesLeft = 1;
      return;
    }
    case 'freeze':
      s.frozen[a.target!] = true;
      events.push({ type: 'powerUsed', seat, power: a.power, target: a.target! });
      return;
    case 'extra':
      events.push({ type: 'powerUsed', seat, power: a.power });
      if (s.offer) {
        // izvučeno upravo sada: baca odmah
        s.offer = false;
        againRoll(s, seat, a.at);
        events.push({ type: 'rollAgain', seat, extra: true });
      } else s.extra = true;
      return;
    case 'bomb':
    case 'bed':
      s.traps.push({ field: a.field!, kind: a.power, by: seat });
      events.push({ type: 'powerUsed', seat, power: a.power, field: a.field! });
      events.push({ type: 'trapSpawned', field: a.field!, kind: a.power, by: seat });
      return;
  }
}
