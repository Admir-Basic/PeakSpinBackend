import type { GameEngine } from '@peakspin/engine-core';
import type { KockiceRules } from '@peakspin/rules-schema';
import { applyKockiceAction, buildKockiceResult, createKockice, kockiceLegalActions } from './engine';
import type { KockiceAction, KockiceEvent, KockiceResult, KockiceSetup, KockiceState } from './types';

export * from './types';
export * from './scoring';
export { applyKockiceAction, buildKockiceResult, createKockice, kockiceLegalActions, rollDice } from './engine';

export const KOCKICE_ENGINE_VERSION = 2; // 2: boosteri (A10) i boss zabranjena trojka (A11)

export const KockiceEngine: GameEngine<KockiceRules, KockiceSetup, KockiceState, KockiceAction, KockiceEvent, KockiceResult> = {
  gameId: 'kockice',
  engineVersion: KOCKICE_ENGINE_VERSION,
  createGame: ({ rules, seed }) => createKockice(rules, seed),
  applyAction: applyKockiceAction,
  getLegalActions: kockiceLegalActions,
  getResult: buildKockiceResult,
};
