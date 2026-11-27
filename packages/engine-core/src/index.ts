/**
 * @peakspin/engine-core
 *
 * Zajednički ugovor za sve engine pakete.
 *
 * Pravila za svaki engine:
 * 1. Čist TS: bez React/RN importa, bez I/O, bez Date.now(), bez Math.random().
 * 2. Deterministički: (rules, seed, setup, akcije) → uvijek isto stanje.
 * 3. Nepromjenjivo stanje: applyAction vraća novo stanje, staro se ne dira.
 * 4. Vrijeme ulazi samo kroz akcije: svaka akcija nosi `at` (ms od početka meča).
 * 5. Stanje je JSON-serijalizabilno (šalje se preko mreže, kešira, snima).
 */

/** Svaka akcija nosi vrijeme u ms od početka meča (akcija `start` je at = 0). */
export interface TimedAction {
  type: string;
  at: number;
}

/** Odbijena akcija: stanje se ne mijenja. Npr. klik na pokrivenu kartu. */
export interface ActionRejection<C extends string = string> {
  code: C;
  message: string;
}

export type ActionResult<S, E> =
  | { ok: true; state: S; events: E[] }
  | { ok: false; state: S; error: ActionRejection };

export interface GameEngine<Rules, Setup, State, Action extends TimedAction, Event, Result> {
  readonly gameId: string;
  /** povećava se kad se promijeni logika; ide u replay */
  readonly engineVersion: number;

  createGame(input: { rules: Rules; seed: string; setup: Setup }): State;
  applyAction(state: State, action: Action): ActionResult<State, Event>;
  /** sve trenutno dozvoljene akcije (za "nema poteza", hintove, bota i testove) */
  getLegalActions(state: State): Action[];
  /** null dok partija traje */
  getResult(state: State): Result | null;
}

/**
 * Replay: sve što je potrebno da server ponovo odigra partiju i potvrdi rezultat.
 * rulesHash i setupHash sprečavaju podmetanje drugih pravila ili layouta.
 */
export interface Replay<Action extends TimedAction, Setup = unknown> {
  gameId: string;
  engineVersion: number;
  matchId: string;
  playerId: string;
  ruleSetId: string;
  rulesVersion: number;
  rulesHash: string;
  seed: string;
  setup: Setup;
  setupHash: string;
  actions: Action[];
  /** rezultat koji klijent tvrdi; server ga poredi sa svojim */
  claimedResult: unknown;
}

export type ReplayVerdict<Result> =
  | { valid: true; result: Result }
  | { valid: false; reason: 'ENGINE_VERSION' | 'HASH_MISMATCH' | 'ILLEGAL_ACTION' | 'TIME_ORDER' | 'RESULT_MISMATCH' | 'NOT_FINISHED'; detail?: string };

/** Ponovo odigra replay i uporedi rezultat. Hash provjere radi pozivalac (server). */
export function verifyReplay<Rules, Setup, State, Action extends TimedAction, Event, Result>(
  engine: GameEngine<Rules, Setup, State, Action, Event, Result>,
  replay: Replay<Action, Setup>,
  rules: Rules,
  resultsEqual: (a: Result, claimed: unknown) => boolean,
): ReplayVerdict<Result> {
  if (replay.engineVersion !== engine.engineVersion) return { valid: false, reason: 'ENGINE_VERSION' };
  let state = engine.createGame({ rules, seed: replay.seed, setup: replay.setup });
  let lastAt = 0;
  for (const [i, action] of replay.actions.entries()) {
    if (action.at < lastAt) return { valid: false, reason: 'TIME_ORDER', detail: `akcija #${i}` };
    lastAt = action.at;
    const r = engine.applyAction(state, action);
    if (!r.ok) return { valid: false, reason: 'ILLEGAL_ACTION', detail: `akcija #${i}: ${r.error.code}` };
    state = r.state;
  }
  const result = engine.getResult(state);
  if (!result) return { valid: false, reason: 'NOT_FINISHED' };
  if (!resultsEqual(result, replay.claimedResult)) return { valid: false, reason: 'RESULT_MISMATCH' };
  return { valid: true, result };
}
