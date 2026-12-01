import type { GameEngine } from '@peakspin/engine-core';
import type { SpiderRules } from '@peakspin/rules-schema';
import { applySpiderAction, buildSpiderResult, dealSpider, spiderLegalActions } from './engine';
import type { SpiderAction, SpiderEvent, SpiderResult, SpiderSetup, SpiderState } from './types';

export * from './types';
export { applySpiderAction, buildSpiderResult, canDeal, checkMove, dealSpider, fitsOn, legalMoves, rankOf, runLength, spiderLegalActions } from './engine';

export const SPIDER_ENGINE_VERSION = 2; // 2: boosteri (A10) i boss pauk žuri (A11)

export const SpiderEngine: GameEngine<SpiderRules, SpiderSetup, SpiderState, SpiderAction, SpiderEvent, SpiderResult> = {
  gameId: 'spider',
  engineVersion: SPIDER_ENGINE_VERSION,
  createGame: ({ rules, seed }) => dealSpider(rules, seed),
  applyAction: applySpiderAction,
  getLegalActions: spiderLegalActions,
  getResult: buildSpiderResult,
};
