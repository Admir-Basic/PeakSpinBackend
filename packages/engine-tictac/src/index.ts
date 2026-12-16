import type { GameEngine } from '@peakspin/engine-core';
import type { TictacRules } from '@peakspin/rules-schema';
import { applyTictacAction, buildTictacResult, createTictac, tictacLegalActions } from './engine';
import type { TictacAction, TictacEvent, TictacResult, TictacSetup, TictacState } from './types';

export * from './types';
export { applyTictacAction, buildTictacResult, canMove, canPlace, createTictac, lineOf, openBoards, TICTAC_LINES, tictacCellCount, tictacLegalActions, tictacMoves } from './engine';

/** Iks-oks (PLAN A18.4). Svaka izmjena logike povećava verziju. */
export const TICTAC_ENGINE_VERSION = 1;

export const TictacEngine: GameEngine<TictacRules, TictacSetup, TictacState, TictacAction, TictacEvent, TictacResult> = {
  gameId: 'tictac',
  engineVersion: TICTAC_ENGINE_VERSION,
  createGame: ({ rules, seed, setup }) => createTictac(rules, seed, setup),
  applyAction: applyTictacAction,
  getLegalActions: tictacLegalActions,
  getResult: buildTictacResult,
};
