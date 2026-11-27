import type { ActionRejection } from '@peakspin/engine-core';
import type { SpiderRules } from '@peakspin/rules-schema';

/**
 * Karta: id 0–103 (jedinstven u partiji). Rang = id % 13 + 1 (A..K), boja iz `state.suit[id]`
 * (zavisi od deal.suits: 1 = sve pik, 2 = pik i herc, 4 = sve četiri).
 */
export type CardId = number;

export type SpiderSetup = Record<string, never>;
export type SpiderStatus = 'ready' | 'playing' | 'ended';
export type SpiderEndReason = 'solved' | 'noMoves' | 'timeUp' | 'forfeit' | 'raceEnded';

export interface SpiderSnapshot {
  cols: CardId[][];
  /** koliko karata na dnu kolone je licem dolje */
  hidden: number[];
  stock: CardId[];
  runs: number;
  runSuits: number[];
  score: number;
  moves: number;
}

export interface SpiderState {
  readonly rules: SpiderRules;
  readonly seed: string;
  /** boja svake karte (0 ♠ 1 ♥ 2 ♦ 3 ♣), indeks = id karte */
  readonly suit: readonly number[];
  status: SpiderStatus;
  endReason: SpiderEndReason | null;
  nowMs: number;
  timeLimitMs: number;

  /** kolone; vrh (karta koja se može uzeti) je zadnji element */
  cols: CardId[][];
  hidden: number[];
  /** špil za dijeljenje (po 10 karata); vrh je zadnji element */
  stock: CardId[];
  /** završeni nizovi K–A (0–8) i njihove boje (za prikaz kuća) */
  runs: number;
  runSuits: number[];

  score: number;
  moves: number;
  undosUsed: number;
  history: SpiderSnapshot[];
  bonus: { time: number; moves: number };
}

export type SpiderAction =
  | { type: 'start'; at: 0 }
  /** niz od `count` karata sa vrha kolone `from` na kolonu `to` */
  | { type: 'move'; at: number; from: number; to: number; count?: number }
  /** podijeli po jednu kartu iz špila na svaku kolonu */
  | { type: 'deal'; at: number }
  | { type: 'undo'; at: number }
  | { type: 'tick'; at: number }
  | { type: 'forfeit'; at: number }
  | { type: 'raceEnd'; at: number };

export type SpiderRejectionCode =
  | 'NOT_STARTED'
  | 'ALREADY_STARTED'
  | 'ENDED'
  | 'TIME_ORDER'
  | 'BAD_SOURCE'
  | 'BAD_TARGET'
  | 'NOT_A_SEQUENCE' // ispod gornje karte nije niz iste boje
  | 'ILLEGAL' //       karta ne ide na tu kartu
  | 'STOCK_EMPTY'
  | 'EMPTY_COLUMN' //  dijeljenje uz praznu kolonu (deal.noEmptyToDeal)
  | 'NO_UNDO';

export type SpiderRejection = ActionRejection<SpiderRejectionCode>;

export type SpiderEvent =
  | { type: 'started'; timeLimitMs: number }
  | { type: 'moved'; from: number; to: number; cards: CardId[] }
  | { type: 'dealt'; cards: CardId[]; stockLeft: number }
  | { type: 'revealed'; col: number; card: CardId; points: number }
  | { type: 'runCompleted'; col: number; suit: number; runs: number; points: number }
  | { type: 'undone'; undosLeft: number }
  | { type: 'bonusApplied'; time: number; moves: number }
  | { type: 'ended'; reason: SpiderEndReason; result: SpiderResult };

export interface SpiderResult {
  score: number;
  solved: boolean;
  endReason: SpiderEndReason;
  durationMs: number;
  timeLeftMs: number;
  runs: number;
  moves: number;
  undosUsed: number;
  bonus: { time: number; moves: number };
}
