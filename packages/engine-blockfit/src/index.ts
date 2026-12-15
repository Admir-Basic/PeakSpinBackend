import type { GameEngine } from '@peakspin/engine-core';
import type { BlockFitRules } from '@peakspin/rules-schema';
import { applyBlockFitAction, blockFitLegalActions, buildBlockFitResult, createBlockFit } from './engine';
import type { BlockFitAction, BlockFitEvent, BlockFitResult, BlockFitSetup, BlockFitState } from './types';

export * from './types';
export { BLOCKFIT_COLORS, SHAPES, shapeCells, shapeCellCount, shapeSize, type ShapeDef } from './shapes';
export { allowedShapes, anyFits, applyBlockFitAction, attackStones, blockFitLegalActions, buildBlockFitResult, canPlaceAnywhere, clearPoints, countObstacles, createBlockFit, dealTray, fits, fullLines, linesThrough, placements, previewClear, startBoard, targetMet } from './engine';

// 1 (2026-12-14): prva verzija (PLAN A17 faza 1)
// 2 (2026-12-15): prepreke, cilj, ograničenje komada, boss kamenje, boosteri; čiste se samo linije kroz postavljen komad (faza 5)
// 3 (2026-12-15): dvoboj (čišćenje šalje kamenje protivnicima, akcija `stones`)
export const BLOCKFIT_ENGINE_VERSION = 3;

export const BlockFitEngine: GameEngine<BlockFitRules, BlockFitSetup, BlockFitState, BlockFitAction, BlockFitEvent, BlockFitResult> = {
  gameId: 'blockfit',
  engineVersion: BLOCKFIT_ENGINE_VERSION,
  createGame: ({ rules, seed }) => createBlockFit(rules, seed),
  applyAction: applyBlockFitAction,
  getLegalActions: blockFitLegalActions,
  getResult: buildBlockFitResult,
};
