import type { GameEngine } from '@peakspin/engine-core';
import type { BlocksRules } from '@peakspin/rules-schema';
import { applyBlocksAction, blocksLegalActions, buildBlocksResult, createBlocks } from './engine';
import type { BlocksAction, BlocksEvent, BlocksResult, BlocksSetup, BlocksState } from './types';

export * from './types';
export { boxSize, kindOfValue, kindValue, pieceAt, pieceCells, pieceSequence, ROTATE_KICKS } from './pieces';
export { activeCells, applyBlocksAction, attackLines, columnHeights, garbageHole, blocksLegalActions, buildBlocksResult, createBlocks, dropDistance, fallInterval, fits, nextKinds } from './engine';

export const BLOCKS_ENGINE_VERSION = 2;

export const BlocksEngine: GameEngine<BlocksRules, BlocksSetup, BlocksState, BlocksAction, BlocksEvent, BlocksResult> = {
  gameId: 'blocks',
  engineVersion: BLOCKS_ENGINE_VERSION,
  createGame: ({ rules, seed }) => createBlocks(rules, seed),
  applyAction: applyBlocksAction,
  getLegalActions: blocksLegalActions,
  getResult: buildBlocksResult,
};
