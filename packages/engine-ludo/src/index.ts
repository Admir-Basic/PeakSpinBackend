import type { GameEngine } from '@peakspin/engine-core';
import type { LudoRules } from '@peakspin/rules-schema';
import { applyLudoAction, buildLudoResult, createLudo, ludoLegalActions } from './engine';
import type { LudoAction, LudoEvent, LudoResult, LudoSetup, LudoState } from './types';

export * from './types';
export * from './board';
export { applyLudoAction, avalancheIn, boardOf, buildLudoResult, createLudo, defaultMove, isTrail, ludoCaptures, ludoPlantFields, ludoDie, ludoLegalActions, ludoMoves, ludoPowerOptions, ludoTarget, occupant, asleep, trapAt, powerProblem, seatHome, trailCamp, trailMove, trailReturn, type TrailMove } from './engine';

/** Ne ljuti se čovječe (PLAN A16.4, A16.8). Svaka izmjena logike povećava verziju. v3: planinska staza (kampanja), v5: zamke, v6: kartice bomba i krevet (igrač postavlja zamku), v7: "?" polja i zamke niču postepeno do maksimuma. */
export const LUDO_ENGINE_VERSION = 7;

export const LudoEngine: GameEngine<LudoRules, LudoSetup, LudoState, LudoAction, LudoEvent, LudoResult> = {
  gameId: 'ludo',
  engineVersion: LUDO_ENGINE_VERSION,
  createGame: ({ rules, seed, setup }) => createLudo(rules, seed, setup),
  applyAction: applyLudoAction,
  getLegalActions: ludoLegalActions,
  getResult: buildLudoResult,
};
