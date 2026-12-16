import type { TictacMode, TictacRules } from '@peakspin/rules-schema';

/** Dva mjesta: 0 = X, 1 = O (u aplikaciji kredom: narandžasto i tirkizno). */
export interface TictacSetup {
  colors: number[];
}

export type TictacStatus = 'ready' | 'playing' | 'ended';
/** line = niz, boards = više osvojenih malih tabli, draw = neriješeno, resigned = protivnik odustao */
export type TictacEndReason = 'line' | 'boards' | 'draw' | 'resigned';

export const EMPTY = -1;
/** mala tabla bez pobjednika (puna) */
export const DRAWN = 2;

/** Babuške: figura (mjesto i veličina 0–2). */
export interface Doll {
  seat: number;
  size: number;
}

export interface TictacSeatStats {
  /** odigrani potezi */
  moves: number;
  /** osvojene male table (Tabla u tabli) */
  boards: number;
  /** pokrivene figure (Babuške) */
  covers: number;
  timeouts: number;
}

export interface TictacState {
  readonly rules: TictacRules;
  readonly seed: string;
  readonly mode: TictacMode;
  readonly colors: number[];
  status: TictacStatus;
  endReason: TictacEndReason | null;
  nowMs: number;
  phaseStartMs: number;
  /** Klasik i Tabla u tabli: vlasnik polja (-1 = prazno). Babuške: vlasnik gornje figure. */
  cells: number[];
  /** Babuške: figure po polju, odozdo prema gore (gornja je zadnja) */
  stacks: Doll[][];
  /** Babuške: zaliha po mjestu i veličini */
  reserve: number[][];
  /** Tabla u tabli: stanje malih tabli (-1 otvorena, 0/1 osvojio, 2 puna bez pobjednika) */
  boards: number[];
  /** Tabla u tabli: mala tabla u kojoj se mora igrati (-1 = bilo koja otvorena) */
  next: number;
  /** Spužva (Klasik sa `fade`): polja po mjestu redom kako su stavljena */
  history: number[][];
  current: number;
  /** ukupno odigranih poteza */
  played: number;
  resigned: boolean[];
  stats: TictacSeatStats[];
  /** zadnji potez (polje) za prikaz */
  last: number | null;
  winner: number | null;
  /** polja pobjedničkog niza (Tabla u tabli: indeksi malih tabli) */
  line: number[];
}

export type TictacAction =
  | { type: 'start'; at: number }
  /** Klasik / Tabla u tabli: znak na polje; Babuške: figura veličine `size` iz zalihe */
  | { type: 'place'; at: number; seat: number; cell: number; size?: number }
  /** Babuške: svoju gornju figuru sa polja `from` na polje `to` */
  | { type: 'move'; at: number; seat: number; from: number; to: number }
  | { type: 'timeout'; at: number; seat: number }
  | { type: 'resign'; at: number; seat: number };

export type TictacEvent =
  | { type: 'started' }
  | { type: 'turn'; seat: number; next: number }
  | { type: 'placed'; seat: number; cell: number; size?: number; covered?: Doll }
  | { type: 'moved'; seat: number; from: number; to: number; size: number; covered?: Doll; revealed?: Doll }
  /** Spužva obrisala najstariji znak */
  | { type: 'faded'; seat: number; cell: number }
  | { type: 'boardWon'; seat: number; board: number; line: number[] }
  | { type: 'boardDrawn'; board: number }
  | { type: 'skipped'; seat: number }
  | { type: 'resigned'; seat: number }
  /** `revealed`: pobjednik je dobio niz jer je protivnik pomjerio figuru */
  | { type: 'won'; seat: number; line: number[]; byBoards?: boolean; revealed?: boolean }
  | { type: 'draw' };

export interface TictacResult {
  places: number[];
  draw: boolean;
  winner: number | null;
  endReason: TictacEndReason;
  moves: number[];
  boards: number[];
  covers: number[];
  durationMs: number;
}
