import type { GameEngine } from '@peakspin/engine-core';
import type { LudoRules } from '@peakspin/rules-schema';
import { applyLudoAction, buildLudoResult, createLudo, ludoLegalActions } from './engine';
import type { LudoAction, LudoEvent, LudoResult, LudoSetup, LudoState } from './types';

export * from './types';
export * from './board';
export { applyLudoAction, boardOf, buildLudoResult, createLudo, defaultMove, ludoCaptures, ludoDie, ludoLegalActions, ludoMoves, ludoPowerOptions, ludoTarget, occupant, powerProblem, seatHome } from './engine';

/** Ne ljuti se čovječe (PLAN A16.4, A16.8). Svaka izmjena logike povećava verziju. */
export const LUDO_ENGINE_VERSION = 2;

export const LudoEngine: GameEngine<LudoRules, LudoSetup, LudoState, LudoAction, LudoEvent, LudoResult> = {
  gameId: 'ludo',
  engineVersion: LUDO_ENGINE_VERSION,
  createGame: ({ rules, seed, setup }) => createLudo(rules, seed, setup),
  applyAction: applyLudoAction,
  getLegalActions: ludoLegalActions,
  getResult: buildLudoResult,
};
