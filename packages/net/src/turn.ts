import { fiveBotAction, ludoBotAction, tictacBotAction, type FiveBotLevel, type LudoBotLevel, type TictacBotLevel } from '@peakspin/bots';
import { FiveEngine, type FiveAction, type FiveState } from '@peakspin/engine-five';
import { LudoEngine, boardOf, type LudoAction, type LudoState } from '@peakspin/engine-ludo';
import { TictacEngine, type TictacAction, type TictacState } from '@peakspin/engine-tictac';
import type { RankingRow, WireAction } from '@peakspin/protocol';
import { LUDO_POWERS, type FiveOpponentKind, type FiveRules, type LudoOpponentKind, type LudoPower, type LudoRules, type TictacOpponentKind, type TictacRules } from '@peakspin/rules-schema';

/**
 * Igre na poteze u sobi (PLAN A18.1): jedno zajedničko stanje kod domaćina, telefoni šalju samo akcije,
 * domaćin svima šalje stanje i događaje (poruka `shared`). `RoomHost` vodi mjesta, botove i sat poteza,
 * a adapter igre zna pravila (engine, bot, sat, poredak). Ne ljuti se je prvi adapter, Pet u nizu drugi, Iks-oks treći.
 */

export type TurnBotLevel = 'easy' | 'medium' | 'hard';
export type TurnSeat = { playerId: string; name: string; bot?: TurnBotLevel };
export type TurnGameId = 'ludo' | 'five' | 'tictac';

type Ev = { type: string; path?: readonly number[]; seat?: number };
type Applied = { ok: true; events: Ev[] } | { ok: false; code: string; message: string };

export interface TurnGame {
  readonly gameId: TurnGameId;
  /** stanje partije (sa seedom; telefonima ide `publicState`) */
  readonly state: { status: string; nowMs: number; current: number };
  /** sve primijenjene akcije poslije `start` (za replay) */
  readonly log: WireAction[];
  /** stanje bez seeda (telefon ne smije unaprijed znati kocku) */
  publicState(): { status: string };
  apply(a: WireAction): Applied;
  /** akcija sa telefona → akcija enginea za mjesto (null = nepoznata) */
  fromClient(action: WireAction, seat: number, at: number): WireAction | null;
  botAction(level: TurnBotLevel, at: number, seed: string): WireAction;
  /** koliko bot "misli" prije poteza (poslije animacije) */
  botThinkMs(): number;
  /** sat poteza: od kada se mjeri i koliko traje (null = bez sata) */
  turnClock(): { startMs: number; limitMs: number } | null;
  timeoutAction(seat: number, at: number): WireAction;
  /** koliko telefoni animiraju ove događaje (domaćin toliko čeka prije bota ili sata) */
  animMs(events: readonly Ev[]): number;
  /** mjesto je završilo (svi kući, odustao, ili cijela partija gotova) */
  seatEnded(seat: number): boolean;
  progress(seat: number): { score: number; progress: number };
  resultRows(seats: readonly TurnSeat[]): RankingRow[];
  claimedResult(): unknown;
  /** prvi događaji partije */
  startEvents(): Ev[];
}

// ─────────────────────────── Ne ljuti se ───────────────────────────

/** Ne ljuti se: koliko bot čeka prije bacanja / poteza (poslije animacije prethodnog poteza na telefonima). */
export const LUDO_BOT_ROLL_MS = 900;
export const LUDO_BOT_MOVE_MS = 700;

/**
 * Koliko telefoni animiraju događaje jednog poteza (kocka, figura polje po polje, jedenje); domaćin toliko čeka
 * prije poteza bota ili isteka sata, da igrač vidi šta se desilo. Isti brojevi kao u `LudoScreen`.
 */
export function ludoAnimMs(events: readonly { type: string; path?: readonly number[]; kind?: string; blocked?: boolean }[]): number {
  let ms = 0;
  for (const e of events) {
    if (e.type === 'rolled') ms += 650;
    if (e.type === 'moved') ms += Math.max(1, e.path?.length ?? 1) * 150 + 120;
    if (e.type === 'captured') ms += 560;
    // Zabava: uzeto pojačanje, iskorišteno pojačanje, preskočen potez
    // kartica pojačanja: iskoči nasred table i odleti igraču; tuđe pojačanje kartica pa efekat
    if (e.type === 'powerPicked') ms += 1700;
    if (e.type === 'powerUsed') ms += 1000;
    if (e.type === 'skipped') ms += 700;
    // zamke: bomba (eksplozija i let u kolibu), krevet, štit
    if (e.type === 'trap') ms += e.kind === 'bomb' && !e.blocked ? 1050 : 500;
  }
  return ms;
}

export class LudoTurn implements TurnGame {
  readonly gameId = 'ludo' as const;
  state: LudoState;
  log: WireAction[] = [];

  /** `bots`: mjesta botova iz postavki sobe; kad ljudi završe, partija se završi bez čekanja botova */
  constructor(rules: LudoRules, seed: string, colors: number[], bots: number[] = []) {
    const s = LudoEngine.createGame({ rules, seed, setup: { colors, bots } });
    const r = LudoEngine.applyAction(s, { type: 'start', at: 0 });
    if (!r.ok) throw new Error(r.error.code);
    this.state = r.state;
  }

  publicState() {
    const { seed: _seed, ...state } = this.state;
    return state as unknown as { status: string };
  }

  apply(a: WireAction): Applied {
    const res = LudoEngine.applyAction(this.state, a as unknown as LudoAction);
    if (!res.ok) return { ok: false, code: res.error.code, message: res.error.message };
    this.state = res.state;
    this.log.push(a);
    return { ok: true, events: res.events as unknown as Ev[] };
  }

  fromClient(action: WireAction, seat: number, at: number): WireAction | null {
    if (action.type === 'roll') return { type: 'roll', at, seat };
    if (action.type === 'pass') return { type: 'pass', at, seat };
    if (action.type === 'move' && typeof action.piece === 'number') return { type: 'move', at, seat, piece: action.piece };
    if (action.type === 'power' && typeof action.power === 'string' && (LUDO_POWERS as readonly string[]).includes(action.power))
      return {
        type: 'power',
        at,
        seat,
        power: action.power as LudoPower,
        ...(typeof action.piece === 'number' ? { piece: action.piece } : {}),
        ...(typeof action.target === 'number' ? { target: action.target } : {}),
        ...(typeof action.field === 'number' ? { field: action.field } : {}),
      };
    return null;
  }

  botAction(level: TurnBotLevel, at: number, seed: string): WireAction {
    return ludoBotAction(this.state, level as LudoBotLevel, at, seed) as unknown as WireAction;
  }

  botThinkMs() {
    return this.state.phase === 'roll' ? LUDO_BOT_ROLL_MS : LUDO_BOT_MOVE_MS;
  }

  turnClock() {
    const limit = this.state.rules.turn.timeSec * 1000;
    return limit > 0 ? { startMs: this.state.phaseStartMs, limitMs: limit } : null;
  }

  timeoutAction(seat: number, at: number): WireAction {
    return { type: 'timeout', at, seat };
  }

  animMs(events: readonly Ev[]) {
    return ludoAnimMs(events);
  }

  seatEnded(seat: number) {
    const l = this.state;
    return l.status === 'ended' || l.finished.includes(seat) || l.resigned[seat] === true;
  }

  progress(seat: number) {
    const l = this.state;
    const t = l.pieces[seat]?.length ?? 0;
    const track = boardOf(l).track;
    const home = (l.pieces[seat] ?? []).filter((p) => p >= track).length;
    return { score: l.stats[seat]?.captures ?? 0, progress: t ? home / t : 0 };
  }

  resultRows(seats: readonly TurnSeat[]): RankingRow[] {
    const s = this.state;
    const res = LudoEngine.getResult(s);
    const n = s.colors.length;
    return seats
      .map((x, seat) => {
        const place = res?.places[seat] ?? seat + 1;
        const st = s.stats[seat]!;
        // bodovi: 10 po igraču iza tebe + pojedene figure (serija sabira)
        return { playerId: x.playerId, name: x.name, place, score: 10 * (n - place) + st.captures, detail: res?.home[seat] ?? 0 };
      })
      .sort((a, b) => a.place - b.place);
  }

  claimedResult() {
    return LudoEngine.getResult(this.state);
  }

  startEvents(): Ev[] {
    return [{ type: 'started' }, { type: 'turn', seat: 0 }];
  }

  /** ishod za rang listu (PLAN A16.8 faza 5) */
  outcome(seats: readonly TurnSeat[]): { seats: { playerId: string; place: number; captures: number }[]; kinds: LudoOpponentKind[]; fun: boolean } | null {
    const s = this.state;
    const res = s.status === 'ended' ? LudoEngine.getResult(s) : null;
    if (!res) return null;
    return {
      seats: seats.map((x, seat) => ({ playerId: x.playerId, place: res.places[seat] ?? seat + 1, captures: s.stats[seat]?.captures ?? 0 })),
      kinds: seats.map((x) => x.bot ?? 'human'),
      fun: !!s.rules.powers?.enabled,
    };
  }
}

// ─────────────────────────── Pet u nizu ───────────────────────────

/** Pet u nizu: bot "misli" ovoliko poslije animacije kamenčića. */
export const FIVE_BOT_MS = 650;

/** Animacija na telefonu: kamenčić padne, tabla naraste, pobjednički niz zasvijetli. Isto kao `FiveScreen`. */
export function fiveAnimMs(events: readonly { type: string }[]): number {
  let ms = 0;
  for (const e of events) {
    if (e.type === 'placed') ms += 280;
    if (e.type === 'grew') ms += 200;
    if (e.type === 'star') ms += 350;
    if (e.type === 'double') ms += 650;
    if (e.type === 'skipped') ms += 500;
  }
  return ms;
}

export class FiveTurn implements TurnGame {
  readonly gameId = 'five' as const;
  state: FiveState;
  log: WireAction[] = [];

  constructor(rules: FiveRules, seed: string, colors: number[]) {
    const s = FiveEngine.createGame({ rules, seed, setup: { colors } });
    const r = FiveEngine.applyAction(s, { type: 'start', at: 0 });
    if (!r.ok) throw new Error(r.error.code);
    this.state = r.state;
  }

  publicState() {
    const { seed: _seed, ...state } = this.state;
    return state as unknown as { status: string };
  }

  apply(a: WireAction): Applied {
    const res = FiveEngine.applyAction(this.state, a as unknown as FiveAction);
    if (!res.ok) return { ok: false, code: res.error.code, message: res.error.message };
    this.state = res.state;
    this.log.push(a);
    return { ok: true, events: res.events as unknown as Ev[] };
  }

  fromClient(action: WireAction, seat: number, at: number): WireAction | null {
    if (action.type === 'place' && typeof action.x === 'number' && typeof action.y === 'number') return { type: 'place', at, seat, x: action.x, y: action.y };
    if (action.type === 'resign') return { type: 'resign', at, seat };
    return null;
  }

  botAction(level: TurnBotLevel, at: number, seed: string): WireAction {
    return fiveBotAction(this.state, level as FiveBotLevel, at, seed) as unknown as WireAction;
  }

  botThinkMs() {
    return FIVE_BOT_MS;
  }

  turnClock() {
    const limit = this.state.rules.turn.timeSec * 1000;
    return limit > 0 ? { startMs: this.state.phaseStartMs, limitMs: limit } : null;
  }

  timeoutAction(seat: number, at: number): WireAction {
    return { type: 'timeout', at, seat };
  }

  animMs(events: readonly Ev[]) {
    return fiveAnimMs(events);
  }

  seatEnded(seat: number) {
    return this.state.status === 'ended' || this.state.resigned[seat] === true;
  }

  progress(seat: number) {
    const st = this.state.stats[seat];
    const L = this.state.lineLength;
    return { score: st?.longest ?? 0, progress: Math.min(1, (st?.longest ?? 0) / L) };
  }

  resultRows(seats: readonly TurnSeat[]): RankingRow[] {
    const s = this.state;
    const res = FiveEngine.getResult(s);
    const n = s.colors.length;
    return seats
      .map((x, seat) => {
        const place = res?.places[seat] ?? seat + 1;
        // bodovi: 10 po igraču iza tebe (neriješeno 5 svakome), detalj = najduži niz
        const score = res?.draw ? 5 : 10 * (n - place);
        return { playerId: x.playerId, name: x.name, place, score, detail: s.stats[seat]?.longest ?? 0 };
      })
      .sort((a, b) => a.place - b.place);
  }

  claimedResult() {
    return FiveEngine.getResult(this.state);
  }

  startEvents(): Ev[] {
    return [{ type: 'started' }, { type: 'turn', seat: 0 }];
  }

  /** ishod za rang listu (PLAN A18.3) */
  outcome(seats: readonly TurnSeat[]): { seats: { playerId: string; place: number }[]; kinds: FiveOpponentKind[]; draw: boolean } | null {
    const res = this.state.status === 'ended' ? FiveEngine.getResult(this.state) : null;
    if (!res) return null;
    return { seats: seats.map((x, seat) => ({ playerId: x.playerId, place: res.places[seat] ?? seat + 1 })), kinds: seats.map((x) => x.bot ?? 'human'), draw: res.draw };
  }
}

// ─────────────────────────── Iks-oks ───────────────────────────

/** Iks-oks: bot "misli" ovoliko poslije animacije poteza. */
export const TICTAC_BOT_MS = 600;

/** Animacija na telefonu: znak se iscrta, figura sleti, mala tabla se osvoji, niz zasvijetli. Isto kao `TictacScreen`. */
export function tictacAnimMs(events: readonly { type: string }[]): number {
  let ms = 0;
  for (const e of events) {
    if (e.type === 'placed') ms += 380;
    if (e.type === 'moved') ms += 450;
    if (e.type === 'faded') ms += 300;
    if (e.type === 'boardWon') ms += 450;
    if (e.type === 'boardDrawn') ms += 250;
    if (e.type === 'skipped') ms += 500;
  }
  return ms;
}

export class TictacTurn implements TurnGame {
  readonly gameId = 'tictac' as const;
  state: TictacState;
  log: WireAction[] = [];

  constructor(rules: TictacRules, seed: string, colors: number[]) {
    const s = TictacEngine.createGame({ rules, seed, setup: { colors } });
    const r = TictacEngine.applyAction(s, { type: 'start', at: 0 });
    if (!r.ok) throw new Error(r.error.code);
    this.state = r.state;
  }

  publicState() {
    const { seed: _seed, ...state } = this.state;
    return state as unknown as { status: string };
  }

  apply(a: WireAction): Applied {
    const res = TictacEngine.applyAction(this.state, a as unknown as TictacAction);
    if (!res.ok) return { ok: false, code: res.error.code, message: res.error.message };
    this.state = res.state;
    this.log.push(a);
    return { ok: true, events: res.events as unknown as Ev[] };
  }

  fromClient(action: WireAction, seat: number, at: number): WireAction | null {
    if (action.type === 'place' && typeof action.cell === 'number') return { type: 'place', at, seat, cell: action.cell, ...(typeof action.size === 'number' ? { size: action.size } : {}) };
    if (action.type === 'move' && typeof action.from === 'number' && typeof action.to === 'number') return { type: 'move', at, seat, from: action.from, to: action.to };
    if (action.type === 'resign') return { type: 'resign', at, seat };
    return null;
  }

  botAction(level: TurnBotLevel, at: number, seed: string): WireAction {
    return tictacBotAction(this.state, level as TictacBotLevel, at, seed) as unknown as WireAction;
  }

  botThinkMs() {
    return TICTAC_BOT_MS;
  }

  turnClock() {
    const limit = this.state.rules.turn.timeSec * 1000;
    return limit > 0 ? { startMs: this.state.phaseStartMs, limitMs: limit } : null;
  }

  timeoutAction(seat: number, at: number): WireAction {
    return { type: 'timeout', at, seat };
  }

  animMs(events: readonly Ev[]) {
    return tictacAnimMs(events);
  }

  seatEnded(seat: number) {
    return this.state.status === 'ended' || this.state.resigned[seat] === true;
  }

  progress(seat: number) {
    const s = this.state;
    const st = s.stats[seat];
    if (s.mode === 'ultimate') return { score: st?.boards ?? 0, progress: Math.min(1, (st?.boards ?? 0) / 5) };
    return { score: st?.moves ?? 0, progress: s.status === 'ended' && s.winner === seat ? 1 : 0 };
  }

  resultRows(seats: readonly TurnSeat[]): RankingRow[] {
    const s = this.state;
    const res = TictacEngine.getResult(s);
    return seats
      .map((x, seat) => {
        const place = res?.places[seat] ?? seat + 1;
        // bodovi: pobjeda 10, neriješeno 5; detalj = osvojene male table (Tabla u tabli) ili potezi
        const score = res?.draw ? 5 : place === 1 ? 10 : 0;
        return { playerId: x.playerId, name: x.name, place, score, detail: s.mode === 'ultimate' ? (s.stats[seat]?.boards ?? 0) : (s.stats[seat]?.moves ?? 0) };
      })
      .sort((a, b) => a.place - b.place);
  }

  claimedResult() {
    return TictacEngine.getResult(this.state);
  }

  startEvents(): Ev[] {
    return [{ type: 'started' }, { type: 'turn', seat: this.state.current }];
  }

  /** ishod za rang listu (PLAN A18.4) */
  outcome(seats: readonly TurnSeat[]): { seats: { playerId: string; place: number }[]; kinds: TictacOpponentKind[]; draw: boolean; mode: TictacState['mode'] } | null {
    const res = this.state.status === 'ended' ? TictacEngine.getResult(this.state) : null;
    if (!res) return null;
    return { seats: seats.map((x, seat) => ({ playerId: x.playerId, place: res.places[seat] ?? seat + 1 })), kinds: seats.map((x) => x.bot ?? 'human'), draw: res.draw, mode: this.state.mode };
  }
}
