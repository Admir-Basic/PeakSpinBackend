import type { GameEngine } from '@peakspin/engine-core';
import type { FreeCellRules } from '@peakspin/rules-schema';
import { applyFreeCellAction, freeCellLegalActions } from './engine';
import { buildResult, dealFreeCell } from './rules';
import type { FreeCellAction, FreeCellEvent, FreeCellResult, FreeCellSetup, FreeCellState } from './types';

export * from './types';
export * from './rules';
export { applyFreeCellAction, checkMove, freeCellLegalActions, legalMoves } from './engine';

export const FREECELL_ENGINE_VERSION = 3; // 2: buildBy (isti znak) i emptyColumn (samo K), 3: boosteri (A10) i boss zaključana ćelija (A11)

export const FreeCellEngine: GameEngine<FreeCellRules, FreeCellSetup, FreeCellState, FreeCellAction, FreeCellEvent, FreeCellResult> = {
  gameId: 'freecell',
  engineVersion: FREECELL_ENGINE_VERSION,
  createGame: ({ rules, seed }) => dealFreeCell(rules, seed),
  applyAction: applyFreeCellAction,
  getLegalActions: freeCellLegalActions,
  getResult: buildResult,
};
