import type { ActionRejection } from '@peakspin/engine-core';
import type { HexaRules } from '@peakspin/rules-schema';

/** Saće nema rasporeda: partija je samo seed (niz komada). */
export type HexaSetup = Record<string, never>;

/**
 * Polje table: 0 prazno, 1–7 šestougao te boje, od 8 prepreke (kampanja), 15 rupa (nije dio table).
 * Sve što nije 0 zauzima polje i puni red (rupa nije u redovima).
 */
export const STONE = 8;
/** led: prvo čišćenje ga napukne (ostaje), drugo ga skine */
export const ICE = 9;
export const ICE_CRACKED = 10;
/** med: čišćenje ga skupi (`obstacles.honeyPoints`, cilj `target.honey`) */
export const HONEY = 11;
export const HOLE = 15;
/** prepreke za `obstaclesLeft` (kamen nije prepreka) */
export const isHexObstacle = (c: number) => c === ICE || c === ICE_CRACKED || c === HONEY;
export const HEX_START_CELL: Record<string, number> = { '.': 0, F: 0, '#': STONE, I: ICE, H: HONEY, x: HOLE };

export const HEXA_BOOSTERS = ['undo', 'hammer', 'shuffle'] as const;
export type HexaBooster = (typeof HEXA_BOOSTERS)[number];

/** Komad u ladici: indeks oblika iz `HEX_SHAPES` i boja (1–7). */
export interface HexTrayPiece {
  shape: number;
  color: number;
}

export type HexaStatus = 'ready' | 'playing' | 'ended';
export type HexaEndReason = 'noMoves' | 'timeUp' | 'forfeit' | 'raceEnded' | 'target' | 'outOfPieces';

export interface HexaState {
  readonly rules: HexaRules;
  readonly seed: string;
  status: HexaStatus;
  endReason: HexaEndReason | null;
  nowMs: number;
  timeLimitMs: number;

  radius: number;
  /** polja table (vidi `hexGeometry`): 0 prazno, 1–7 boja, prepreke, 15 rupa */
  board: number[];
  /** polja sa cvijetom koji još nije pokriven */
  flowers: number[];
  tray: (HexTrayPiece | null)[];
  trays: number;

  score: number;
  /** očišćeni redovi */
  lines: number;
  combo: number;
  maxCombo: number;
  placed: number;
  cells: number;
  perfectClears: number;
  refills: number;

  honeyCollected: number;
  flowersCollected: number;
  obstaclesStart: number;
  stuck: boolean;
  boostersUsed: Record<HexaBooster, number>;
  shuffles: number;
  undo: HexaSnapshot | null;
  attacksReceived: number;
  stonesReceived: number;
}

export type HexaSnapshot = Omit<HexaState, 'rules' | 'seed' | 'nowMs' | 'boostersUsed' | 'undo' | 'shuffles' | 'attacksReceived' | 'stonesReceived'>;

export type HexaAction =
  | { type: 'start'; at: 0 }
  /** postavi komad iz ladice (`slot`) tako da mu prvo polje (sidro) bude na polju `cell` */
  | { type: 'place'; at: number; slot: number; cell: number }
  | { type: 'tick'; at: number }
  | { type: 'forfeit'; at: number }
  | { type: 'raceEnd'; at: number }
  /** booster; čekić traži polje `cell` */
  | { type: 'useBooster'; at: number; booster: HexaBooster; cell?: number }
  | { type: 'finish'; at: number }
  /** dvoboj: kamenje od protivnika */
  | { type: 'stones'; at: number; count: number };

export type HexaRejectionCode = 'NOT_STARTED' | 'ALREADY_STARTED' | 'ENDED' | 'TIME_ORDER' | 'BAD_SLOT' | 'EMPTY_SLOT' | 'NO_FIT' | 'BOOSTERS_OFF' | 'BOOSTER_LIMIT' | 'NOTHING_TO_UNDO' | 'BAD_CELL' | 'NOT_STUCK' | 'VERSUS_OFF' | 'BAD_COUNT';
export type HexaRejection = ActionRejection<HexaRejectionCode>;

export type HexaEvent =
  | { type: 'started'; timeLimitMs: number }
  | { type: 'trayDealt'; tray: HexTrayPiece[]; refill: boolean }
  | { type: 'placed'; slot: number; cell: number; color: number; cells: number[] }
  /** očišćeni redovi (indeksi u `geometry.lines`); `cells` = polja sa bojom prije čišćenja */
  | { type: 'cleared'; lines: number[]; cells: { i: number; color: number }[]; points: number }
  | { type: 'combo'; combo: number }
  | { type: 'perfectClear'; points: number }
  | { type: 'iceCracked'; cells: number[] }
  | { type: 'honeyCollected'; cells: number[]; points: number }
  | { type: 'flowerCollected'; cells: number[]; points: number }
  /** boss osa: kamenje na prazna polja */
  | { type: 'stonesDropped'; cells: number[] }
  | { type: 'attack'; stones: number }
  | { type: 'stonesReceived'; cells: number[] }
  | { type: 'stuck' }
  | { type: 'boosterUsed'; booster: HexaBooster; cells?: { i: number; color: number }[] }
  | { type: 'ended'; reason: HexaEndReason };

export interface HexaResult {
  score: number;
  lines: number;
  placed: number;
  maxCombo: number;
  perfectClears: number;
  endReason: HexaEndReason;
  durationMs: number;
  targetReached: boolean;
  honeyCollected: number;
  flowersCollected: number;
  /** cvijeće koje nije pokriveno */
  flowersLeft: number;
  obstaclesLeft: number;
}
