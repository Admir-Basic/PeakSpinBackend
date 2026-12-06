import type { GameEngine } from '@peakspin/engine-core';
import type { PeaksRules } from '@peakspin/rules-schema';
import { applyPeaksAction, peaksLegalActions } from './engine';
import { buildResult, deal } from './rules';
import type { PeaksAction, PeaksEvent, PeaksResult, PeaksSetup, PeaksState } from './types';

export * from './cards';
export * from './types';
export * from './rules';
export * from './engine';
export * from './mahjong';
export * from './series';

export const PEAKS_ENGINE_VERSION = 6; // 2: Golf i Piramida (layout.variant), 3: Mahjong, 4: prepreke (A1.11), 5: Mahjong sa ledom (led popusti kad nema para), 6: boss lavina (A11)

export const PeaksEngine: GameEngine<PeaksRules, PeaksSetup, PeaksState, PeaksAction, PeaksEvent, PeaksResult> = {
  gameId: 'peaks',
  engineVersion: PEAKS_ENGINE_VERSION,
  createGame: ({ rules, seed, setup }) => deal(rules, seed, setup.layout),
  applyAction: applyPeaksAction,
  getLegalActions: peaksLegalActions,
  getResult: buildResult,
};
