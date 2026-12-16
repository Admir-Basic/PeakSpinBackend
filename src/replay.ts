import { BlockFitEngine, type BlockFitResult } from '@peakspin/engine-blockfit';
import { LudoEngine, type LudoAction, type LudoResult } from '@peakspin/engine-ludo';
import { fiveBotAction, ludoBotAction, tictacBotAction, type FiveBotLevel, type LudoBotLevel, type TictacBotLevel } from '@peakspin/bots';
import { FiveEngine, type FiveAction, type FiveResult } from '@peakspin/engine-five';
import { TictacEngine, type TictacAction, type TictacResult } from '@peakspin/engine-tictac';
import { stableStringify } from '@peakspin/net';
import { BlocksEngine, type BlocksResult } from '@peakspin/engine-blocks';
import { HexaEngine, type HexaResult } from '@peakspin/engine-hexa';
import { FreeCellEngine, type FreeCellResult } from '@peakspin/engine-freecell';
import { KockiceEngine, type KockiceResult } from '@peakspin/engine-kockice';
import { PeaksEngine, type PeaksResult } from '@peakspin/engine-peaks';
import { SpiderEngine, type SpiderResult } from '@peakspin/engine-spider';
import { SpinYambEngine, type SpinYambResult } from '@peakspin/engine-spinyamb';
import { ludoColors, type FiveRules, type TictacRules, type GameId, type LudoRules, type PeaksLayout } from '@peakspin/rules-schema';

/** Stream rolni u solo Spin Yambu (isto kao SpinYambSession u aplikaciji). */
export const SOLO_STREAM = 'solo';

export type AnyResult = PeaksResult | FreeCellResult | KockiceResult | SpiderResult | SpinYambResult | BlocksResult | BlockFitResult | LudoResult | HexaResult | FiveResult | TictacResult;

export class ReplayError extends Error {
  constructor(
    readonly code: 'INVALID_REPLAY' | 'NOT_FINISHED',
    message: string = code,
  ) {
    super(message);
  }
}

interface AnyEngine {
  createGame(i: { rules: never; seed: string; setup: never }): unknown;
  applyAction(s: never, a: never): { ok: true; state: unknown } | { ok: false; error: { code: string } };
  getResult(s: never): AnyResult | null;
}
const ENGINES: Record<GameId, AnyEngine> = {
  peaks: PeaksEngine as unknown as AnyEngine,
  freecell: FreeCellEngine as unknown as AnyEngine,
  kockice: KockiceEngine as unknown as AnyEngine,
  spider: SpiderEngine as unknown as AnyEngine,
  spinyamb: SpinYambEngine as unknown as AnyEngine,
  blocks: BlocksEngine as unknown as AnyEngine,
  blockfit: BlockFitEngine as unknown as AnyEngine,
  ludo: LudoEngine as unknown as AnyEngine,
  hexa: HexaEngine as unknown as AnyEngine,
  five: FiveEngine as unknown as AnyEngine,
  tictac: TictacEngine as unknown as AnyEngine,
};

/**
 * Ponovo odigra solo partiju bilo koje igre (pravila su već provjerena šemom) i vrati rezultat enginea.
 * Vrijeme akcija ne smije ići unazad; partija mora biti završena.
 */
export function replayGame(game: 'peaks', rules: unknown, seed: string, actions: readonly { at: number }[], layout: PeaksLayout): PeaksResult;
export function replayGame(game: GameId, rules: unknown, seed: string, actions: readonly { at: number }[], layout?: PeaksLayout): AnyResult;
export function replayGame(game: GameId, rules: unknown, seed: string, actions: readonly { at: number }[], layout?: PeaksLayout): AnyResult {
  const engine = ENGINES[game];
  const setup = game === 'peaks' ? { layout } : game === 'spinyamb' ? { streamKey: SOLO_STREAM } : {};
  let state = engine.createGame({ rules: rules as never, seed, setup: setup as never });
  let last = 0;
  for (const [i, a] of actions.entries()) {
    if (a.at < last) throw new ReplayError('INVALID_REPLAY', `akcija #${i}: vrijeme ide unazad`);
    last = a.at;
    const r = engine.applyAction(state as never, a as never);
    if (!r.ok) throw new ReplayError('INVALID_REPLAY', `akcija #${i}: ${r.error.code}`);
    state = r.state;
  }
  const res = engine.getResult(state as never);
  if (!res) throw new ReplayError('NOT_FINISHED', 'Partija nije završena');
  return res;
}

/**
 * Ne ljuti se protiv botova (solo i kampanja): igrač je mjesto 0, botovi sjede na ostalim mjestima
 * (`ludoColors(bots + 1)`). Svaki potez bota se ponovo izračuna (`ludoBotAction` sa `${seed}/bot`) i mora biti isti;
 * igrač ne smije poslati `timeout` ni `resign`.
 * Od engine v4 (2026-12-16) botovi su u `setup.bots`, pa partija završi čim igrač završi; partije starijih
 * aplikacija (botovi igraju do kraja) se provjere bez toga.
 */
export function replayLudoBots(rules: LudoRules, seed: string, actions: readonly { at: number }[], bots: number, level: LudoBotLevel): { result: LudoResult; seats: number } {
  try {
    return replayLudoBotsWith(rules, seed, actions, bots, level, true);
  } catch (e) {
    if (!(e instanceof ReplayError)) throw e;
    try {
      return replayLudoBotsWith(rules, seed, actions, bots, level, false);
    } catch {
      throw e;
    }
  }
}

function replayLudoBotsWith(rules: LudoRules, seed: string, actions: readonly { at: number }[], bots: number, level: LudoBotLevel, endWithPlayer: boolean): { result: LudoResult; seats: number } {
  const botSeats = endWithPlayer ? Array.from({ length: bots }, (_, i) => i + 1) : [];
  let s = LudoEngine.createGame({ rules, seed, setup: { colors: ludoColors(bots + 1), bots: botSeats } });
  const botSeed = `${seed}/bot`;
  let last = 0;
  for (const [i, w] of actions.entries()) {
    if (w.at < last) throw new ReplayError('INVALID_REPLAY', `akcija #${i}: vrijeme ide unazad`);
    last = w.at;
    const a = w as unknown as LudoAction;
    if (a.type !== 'start') {
      if (s.status !== 'playing' || a.seat !== s.current) throw new ReplayError('INVALID_REPLAY', `akcija #${i}: nije na potezu`);
      if (a.seat !== 0 && stableStringify(ludoBotAction(s, level, a.at, botSeed)) !== stableStringify(a)) throw new ReplayError('INVALID_REPLAY', `akcija #${i}: potez bota se ne slaže`);
      if (a.seat === 0 && (a.type === 'timeout' || a.type === 'resign')) throw new ReplayError('INVALID_REPLAY', `akcija #${i}: ${a.type}`);
    }
    const r = LudoEngine.applyAction(s, a);
    if (!r.ok) throw new ReplayError('INVALID_REPLAY', `akcija #${i}: ${r.error.code}`);
    s = r.state;
  }
  const result = LudoEngine.getResult(s);
  if (!result) throw new ReplayError('NOT_FINISHED', 'Partija nije završena');
  return { result, seats: s.colors.length };
}

/**
 * Pet u nizu protiv botova (solo i kampanja, PLAN A18.3): igrač je mjesto 0, botovi mjesta 1..n (boje redom).
 * Svaki potez bota se ponovo izračuna (`fiveBotAction` sa `${seed}/bot`) i mora biti isti; igrač ne smije poslati
 * `timeout` (solo nema sat), a smije odustati.
 */
export function replayFiveBots(rules: FiveRules, seed: string, actions: readonly { at: number }[], bots: number, level: FiveBotLevel): { result: FiveResult; seats: number } {
  let s = FiveEngine.createGame({ rules, seed, setup: { colors: Array.from({ length: bots + 1 }, (_, i) => i) } });
  const botSeed = `${seed}/bot`;
  let last = 0;
  for (const [i, w] of actions.entries()) {
    if (w.at < last) throw new ReplayError('INVALID_REPLAY', `akcija #${i}: vrijeme ide unazad`);
    last = w.at;
    const a = w as unknown as FiveAction;
    if (a.type !== 'start') {
      if (s.status !== 'playing' || a.seat !== s.current) throw new ReplayError('INVALID_REPLAY', `akcija #${i}: nije na potezu`);
      if (a.seat !== 0 && stableStringify(fiveBotAction(s, level, a.at, botSeed)) !== stableStringify(a)) throw new ReplayError('INVALID_REPLAY', `akcija #${i}: potez bota se ne slaže`);
      if (a.seat === 0 && a.type === 'timeout') throw new ReplayError('INVALID_REPLAY', `akcija #${i}: ${a.type}`);
    }
    const r = FiveEngine.applyAction(s, a);
    if (!r.ok) throw new ReplayError('INVALID_REPLAY', `akcija #${i}: ${r.error.code}`);
    s = r.state;
  }
  const result = FiveEngine.getResult(s);
  if (!result) throw new ReplayError('NOT_FINISHED', 'Partija nije završena');
  return { result, seats: s.colors.length };
}

/**
 * Iks-oks protiv bota (solo i kampanja, PLAN A18.4): igrač je mjesto 0 (X), bot mjesto 1 (O).
 * Svaki potez bota se ponovo izračuna (`tictacBotAction` sa `${seed}/bot`) i mora biti isti; igrač ne smije poslati
 * `timeout` (solo nema sat), a smije odustati.
 */
export function replayTictacBot(rules: TictacRules, seed: string, actions: readonly { at: number }[], level: TictacBotLevel): { result: TictacResult } {
  let s = TictacEngine.createGame({ rules, seed, setup: { colors: [0, 1] } });
  const botSeed = `${seed}/bot`;
  let last = 0;
  for (const [i, w] of actions.entries()) {
    if (w.at < last) throw new ReplayError('INVALID_REPLAY', `akcija #${i}: vrijeme ide unazad`);
    last = w.at;
    const a = w as unknown as TictacAction;
    if (a.type !== 'start') {
      if (s.status !== 'playing' || (a.seat !== s.current && a.type !== 'resign')) throw new ReplayError('INVALID_REPLAY', `akcija #${i}: nije na potezu`);
      if (a.seat !== 0 && stableStringify(tictacBotAction(s, level, a.at, botSeed)) !== stableStringify(a)) throw new ReplayError('INVALID_REPLAY', `akcija #${i}: potez bota se ne slaže`);
      if (a.seat === 0 && a.type === 'timeout') throw new ReplayError('INVALID_REPLAY', `akcija #${i}: ${a.type}`);
    }
    const r = TictacEngine.applyAction(s, a);
    if (!r.ok) throw new ReplayError('INVALID_REPLAY', `akcija #${i}: ${r.error.code}`);
    s = r.state;
  }
  const result = TictacEngine.getResult(s);
  if (!result) throw new ReplayError('NOT_FINISHED', 'Partija nije završena');
  return { result };
}
