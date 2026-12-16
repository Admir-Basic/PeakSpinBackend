import type { GameEngine } from '@peakspin/engine-core';
import type { FiveRules } from '@peakspin/rules-schema';
import { applyFiveAction, buildFiveResult, createFive, fiveLegalActions } from './engine';
import type { FiveAction, FiveEvent, FiveResult, FiveSetup, FiveState } from './types';

export * from './types';
export { applyFiveAction, buildFiveResult, canPlace, cellIndex, cellXY, createFive, FIVE_DIRS, fiveCenter, fiveFreeCells, fiveLegalActions, fiveSize, inBounds, runThrough } from './engine';

/** Pet u nizu (PLAN A18.3). Svaka izmjena logike povećava verziju. */
export const FIVE_ENGINE_VERSION = 1;

export const FiveEngine: GameEngine<FiveRules, FiveSetup, FiveState, FiveAction, FiveEvent, FiveResult> = {
  gameId: 'five',
  engineVersion: FIVE_ENGINE_VERSION,
  createGame: ({ rules, seed, setup }) => createFive(rules, seed, setup),
  applyAction: applyFiveAction,
  getLegalActions: fiveLegalActions,
  getResult: buildFiveResult,
};
