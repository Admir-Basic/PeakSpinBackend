import { createRng } from '@peakspin/rng';
import type { LudoRules } from '@peakspin/rules-schema';
import {
  IN_BASE,
  LudoEngine,
  absField,
  boardOf,
  isTrail,
  trailCamp,
  ludoCaptures,
  ludoMoves,
  ludoPowerOptions,
  ludoTarget,
  trapAt,
  type LudoAction,
  type LudoResult,
  type LudoState,
} from '@peakspin/engine-ludo';

/** Težina bota za Ne ljuti se (PLAN A16.8). */
export type LudoBotLevel = 'easy' | 'medium' | 'hard';

/**
 * Koliko tuđih figura može stati na apsolutno polje sljedećim bacanjem (1–6 polja iza njega),
 * plus izlazak iz kolibe kad je polje tuđi start. Figure koje bi tim brojem već ušle u kućicu se ne broje.
 */
export function ludoDanger(s: LudoState, seat: number, field: number): number {
  const b = boardOf(s);
  // planinska staza: na kampu se ne jede
  if (isTrail(s) && trailCamp(s, field)) return 0;
  let danger = 0;
  s.pieces.forEach((ps, other) => {
    if (other === seat || s.resigned[other] || s.finished.includes(other)) return;
    const color = s.colors[other]!;
    // izlazak na šesticu: jedna prijetnja po protivniku, ma koliko figura čeka u kolibi
    if (ps.some((p) => p === IN_BASE) && absField(b, color, 0) === field) danger += 0.5;
    for (const p of ps) {
      if (p < 0 || p >= b.track) continue;
      for (let d = 1; d <= 6; d++) {
        const q = p + d;
        if (q >= b.track) break;
        if (absField(b, color, q) === field) danger += 1;
      }
    }
  });
  return danger;
}

/** Ocjena poteza za srednjeg i teškog bota (veće = bolje). */
function scoreMove(s: LudoState, seat: number, piece: number, d: number, level: LudoBotLevel): number {
  const b = boardOf(s);
  const color = s.colors[seat]!;
  const from = s.pieces[seat]![piece]!;
  const to = ludoTarget(s, seat, piece, d)!;
  const victim = ludoCaptures(s, seat, to);
  // planinska staza: kristal (srednji ga voli više, težak ga uzme kad nije skupo)
  const crystal = isTrail(s) && to >= 0 && s.crystals.includes(to);
  // zamke: srednji bježi od bombe, težak računa i šta gubi (napredak figure) i san
  const trap = !isTrail(s) && to >= 0 && to < b.track ? trapAt(s, absField(b, color, to)) : null;
  const shielded = s.shield[seat] === piece;
  if (level === 'medium') {
    // jednostavan redoslijed: jedi, izađi, uđi u kućicu, bježi iz opasnosti, pa figura koja je najdalje
    let score = to;
    if (victim) score += 1000 + s.pieces[victim.seat]![victim.piece]!;
    if (from === IN_BASE) score += 600;
    if (to >= b.track && from < b.track) score += 500;
    if (from >= 0 && from < b.track && ludoDanger(s, seat, absField(b, color, from)) > 0) score += 200;
    if (crystal) score += 150;
    if (trap === 'bomb' && !shielded) score -= 1500;
    if (trap === 'bed' && !shielded) score -= 250;
    return score;
  }
  // težak: dobitak napretka, vrijednost pojedene figure, rizik na novom i starom polju
  let score = (from === IN_BASE ? 8 : to - from) * 1.0;
  if (victim) score += 30 + s.pieces[victim.seat]![victim.piece]! * 1.2;
  if (from === IN_BASE) score += 18;
  if (to >= b.track) score += from < b.track ? 26 + from * 0.4 : 2;
  else {
    const risk = ludoDanger(s, seat, absField(b, color, to));
    score -= risk * (6 + to * 0.45);
  }
  if (from >= 0 && from < b.track) {
    const riskNow = ludoDanger(s, seat, absField(b, color, from));
    score += riskNow * (5 + from * 0.45);
  }
  // ne ostavljaj figuru na svom startu dok čekaju druge u kolibi (na stazi je polazak kamp, pa svejedno)
  if (from === 0 && !isTrail(s) && s.pieces[seat]!.some((p) => p === IN_BASE)) score += 4;
  if (crystal) score += 5;
  if (trap === 'bomb' && !shielded) score -= 40 + to * 1.2;
  if (trap === 'bed' && !shielded) score -= 10;
  return score;
}

/** Figura koju bot pomjera za tekuće bacanje (faza move). Lak bot bira slučajno, ali deterministički. */
export function ludoBotMove(s: LudoState, level: LudoBotLevel, botSeed = s.seed): number {
  const seat = s.current;
  const d = s.dice!;
  const moves = ludoMoves(s, seat, d);
  if (moves.length === 0) throw new Error('bot: nema poteza');
  if (moves.length === 1) return moves[0]!;
  if (level === 'easy') return createRng(botSeed, 'ludo-bot', s.rollCount, seat).pick(moves);
  let best = moves[0]!;
  let bestScore = -Infinity;
  for (const piece of moves) {
    const sc = scoreMove(s, seat, piece, d, level);
    if (sc > bestScore) {
      bestScore = sc;
      best = piece;
    }
  }
  return best;
}

/** Napredak mjesta (figure u kućici i pređena polja); za izbor protivnika koga zalediti. */
function seatProgress(s: LudoState, seat: number): number {
  return s.pieces[seat]!.reduce((a, p) => a + (p + 1), 0);
}

/**
 * Zabava (faza 4): pojačanje koje bot sada koristi, ili null. Lak bot koristi nasumično, srednji po jednostavnim
 * pravilima, težak gleda opasnost i vodećeg protivnika. Sve je determinističko (stanje + botSeed).
 */
export function ludoBotPower(s: LudoState, level: LudoBotLevel, at: number, botSeed = s.seed): LudoAction | null {
  const options = ludoPowerOptions(s);
  if (options.length === 0) return null;
  const seat = s.current;
  const b = boardOf(s);
  const own = s.pieces[seat]!;
  const color = s.colors[seat]!;
  const rng = createRng(botSeed, 'ludo-bot-power', s.rollCount, seat, s.turns);
  // izvučeno Odigraj opet (v6): lak nasumično, srednji uvijek odmah, težak kad je neka figura u opasnosti ili je na stazi sama
  if (s.offer) {
    if (level === 'easy') return rng.next() < 0.5 ? { type: 'power', at, seat, power: 'extra' } : { type: 'pass', at, seat };
    if (level === 'medium') return { type: 'power', at, seat, power: 'extra' };
    const danger = own.some((p) => p >= 0 && p < b.track && ludoDanger(s, seat, absField(b, color, p)) > 0);
    return danger || own.filter((p) => p >= 0 && p < b.track).length <= 1 ? { type: 'power', at, seat, power: 'extra' } : { type: 'pass', at, seat };
  }
  const has = (p: string) => options.find((o) => o.power === p);
  if (level === 'easy') {
    if (rng.next() < 0.6) return null;
    const o = rng.pick(options);
    return {
      type: 'power',
      at,
      seat,
      power: o.power,
      ...(o.pieces ? { piece: rng.pick(o.pieces) } : {}),
      ...(o.targets ? { target: rng.pick(o.targets) } : {}),
      ...(o.fields ? { field: rng.pick(o.fields) } : {}),
    };
  }
  const onTrack = own.filter((p) => p >= 0 && p < b.track).length;
  if (s.phase === 'move') {
    const re = has('reroll');
    if (!re) return null;
    const moves = ludoMoves(s, seat, s.dice!);
    if (level === 'medium') {
      const good = moves.some((pc) => {
        const to = ludoTarget(s, seat, pc, s.dice!)!;
        return ludoCaptures(s, seat, to) || own[pc] === IN_BASE || (to >= b.track && own[pc]! < b.track);
      });
      return !good && s.dice! <= 2 ? { type: 'power', at, seat, power: 'reroll' } : null;
    }
    const best = Math.max(...moves.map((pc) => scoreMove(s, seat, pc, s.dice!, 'hard')));
    return best < 2 ? { type: 'power', at, seat, power: 'reroll' } : null;
  }
  // faza roll: izlazak, štit, zaleđivanje
  const ex = has('exit');
  if (ex) {
    const start = absField(b, color, 0);
    const capture = s.pieces.some((ps, other) => other !== seat && ps.some((p) => p >= 0 && p < b.track && absField(b, s.colors[other]!, p) === start));
    if (onTrack === 0 || capture || (level === 'hard' && own.filter((p) => p === IN_BASE).length >= 2)) return { type: 'power', at, seat, power: 'exit', piece: ex.pieces![0]! };
  }
  const sh = has('shield');
  if (sh) {
    let best: number | null = null;
    let bestScore = 0;
    for (const pc of sh.pieces!) {
      const p = own[pc]!;
      const danger = ludoDanger(s, seat, absField(b, color, p));
      const sc = danger * (level === 'hard' ? 4 + p : p >= 10 ? 1 : 0);
      if (sc > bestScore) {
        bestScore = sc;
        best = pc;
      }
    }
    if (best !== null) return { type: 'power', at, seat, power: 'shield', piece: best };
  }
  const fr = has('freeze');
  if (fr) {
    const mine = seatProgress(s, seat);
    const target = [...fr.targets!].sort((a, c) => seatProgress(s, c) - seatProgress(s, a) || a - c)[0]!;
    if (level === 'medium' || seatProgress(s, target) >= mine - 4) return { type: 'power', at, seat, power: 'freeze', target };
  }
  // Odigraj opet (v6) iz džepa: na početku poteza, kad je neka figura u opasnosti (težak) ili odmah (srednji)
  if (has('extra')) {
    const danger = own.some((p) => p >= 0 && p < b.track && ludoDanger(s, seat, absField(b, color, p)) > 0);
    if (level === 'medium' || danger) return { type: 'power', at, seat, power: 'extra' };
  }
  // bomba i krevet (v6): ispred protivničkih figura (1–6 polja), daleko od svojih; bomba radije pred odmaklu figuru
  for (const power of ['bomb', 'bed'] as const) {
    const o = has(power);
    if (!o?.fields) continue;
    const best = ludoPlantField(s, seat, o.fields, power, level);
    if (best !== null) return { type: 'power', at, seat, power, field: best };
  }
  return null;
}

/**
 * Najbolje polje za bombu ili krevet (null = nema dobrog): svaka figura koja može stati na polje sljedećim
 * bacanjem (1–6 polja ispred nje) donosi bodove, tuđa plus, svoja minus. Bomba vrijedi više pred odmaklom figurom.
 */
export function ludoPlantField(s: LudoState, seat: number, fields: number[], power: 'bomb' | 'bed', level: LudoBotLevel): number | null {
  const b = boardOf(s);
  const ok = new Set(fields);
  const score = new Map<number, number>();
  s.pieces.forEach((ps, other) =>
    ps.forEach((p) => {
      if (p < 0 || p >= b.track) return;
      for (let d = 1; d <= 6; d++) {
        if (p + d >= b.track) break;
        const f = absField(b, s.colors[other]!, p + d);
        if (!ok.has(f)) continue;
        const w = other === seat ? -1.5 : power === 'bomb' && level === 'hard' ? 1 + (p + d) / b.track : 1;
        score.set(f, (score.get(f) ?? 0) + w);
      }
    }),
  );
  let best: number | null = null;
  let bestScore = level === 'hard' ? 0.9 : 0;
  for (const [f, sc] of [...score].sort((x, y) => x[0] - y[0]))
    if (sc > bestScore) {
      bestScore = sc;
      best = f;
    }
  return best;
}

/** Sljedeća akcija bota na potezu (pojačanje, baci ili pomjeri). */
export function ludoBotAction(s: LudoState, level: LudoBotLevel, at: number, botSeed?: string): LudoAction {
  const seat = s.current;
  const power = ludoBotPower(s, level, at, botSeed);
  if (power) return power;
  if (s.phase === 'roll') return { type: 'roll', at, seat };
  return { type: 'move', at, seat, piece: ludoBotMove(s, level, botSeed) };
}

export interface LudoBotGame {
  state: LudoState;
  actions: LudoAction[];
  result: LudoResult;
}

/** Cijela partija u kojoj sva mjesta igraju botovi (testovi, simulacija, pragovi kampanje). */
export function playLudoBots(rules: LudoRules, seed: string, colors: number[], levels: LudoBotLevel[], msPerAction = 800): LudoBotGame {
  let state = LudoEngine.createGame({ rules, seed, setup: { colors } });
  const actions: LudoAction[] = [];
  const apply = (a: LudoAction) => {
    const r = LudoEngine.applyAction(state, a);
    if (!r.ok) throw new Error(`Bot je napravio nedozvoljen potez: ${r.error.code}`);
    state = r.state;
    actions.push(a);
  };
  apply({ type: 'start', at: 0 });
  let at = 0;
  for (let guard = 0; state.status === 'playing'; guard++) {
    if (guard > 20_000) throw new Error('bot: partija ne završava');
    at += msPerAction;
    apply(ludoBotAction(state, levels[state.current] ?? 'medium', at));
  }
  return { state, actions, result: LudoEngine.getResult(state)! };
}
