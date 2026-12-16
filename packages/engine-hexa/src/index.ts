import type { GameEngine } from '@peakspin/engine-core';
import type { HexaRules } from '@peakspin/rules-schema';
import { applyHexaAction, buildHexaResult, createHexa, hexaLegalActions } from './engine';
import type { HexaAction, HexaEvent, HexaResult, HexaSetup, HexaState } from './types';

export * from './types';
export { HEX_DIRS, cellAt, hexCenter, hexGeometry, rowRange, type HexCell, type HexGeometry, type HexLine } from './geometry';
export { HEXA_COLORS, HEX_SHAPES, hexShapeCellCount, hexShapeCells, hexShapeLayout, type HexShapeDef } from './shapes';
export {
  applyHexaAction,
  buildHexaResult,
  countHexObstacles,
  createHexa,
  dealHexTray,
  geometryOf,
  hexAllowedShapes,
  hexAnyFits,
  hexAttackStones,
  hexCanPlaceAnywhere,
  hexClearPoints,
  hexFits,
  hexLinesThrough,
  hexPieceCells,
  hexPlacements,
  hexPreviewClear,
  hexTargetMet,
  hexaLegalActions,
  startHexBoard,
} from './engine';

// 1 (2026-12-16): prva verzija (PLAN A18.2): tabla, komadi, redovi u tri smjera, prepreke, boosteri, dvoboj
// 2 (2026-12-16): prazno saće samo kad potez očisti i nešto što je bilo na tabli prije poteza
export const HEXA_ENGINE_VERSION = 2;

export const HexaEngine: GameEngine<HexaRules, HexaSetup, HexaState, HexaAction, HexaEvent, HexaResult> = {
  gameId: 'hexa',
  engineVersion: HEXA_ENGINE_VERSION,
  createGame: ({ rules, seed }) => createHexa(rules, seed),
  applyAction: applyHexaAction,
  getLegalActions: hexaLegalActions,
  getResult: buildHexaResult,
};
