import type { GameEngine } from '@peakspin/engine-core';
import type { SpinYambRules } from '@peakspin/rules-schema';
import { applySpinYambAction, buildSpinYambResult, spinYambLegalActions } from './engine';
import { newGame } from './rules';
import type { SpinYambAction, SpinYambEvent, SpinYambResult, SpinYambSetup, SpinYambState } from './types';

export * from './types';
export * from './rules';
export * from './engine';
export * from './sync';

export const SPINYAMB_ENGINE_VERSION = 3; // 2: eliminacija u multiplayeru (akcija eliminate), 3: boosteri (A10) i boss obavezna kombinacija (A11)

export const SpinYambEngine: GameEngine<SpinYambRules, SpinYambSetup, SpinYambState, SpinYambAction, SpinYambEvent, SpinYambResult> = {
  gameId: 'spinyamb',
  engineVersion: SPINYAMB_ENGINE_VERSION,
  createGame: ({ rules, seed, setup }) => newGame(rules, seed, setup),
  applyAction: applySpinYambAction,
  getLegalActions: spinYambLegalActions,
  getResult: buildSpinYambResult,
};
