import type { FiveRules } from '@peakspin/rules-schema';

/** Koliko igrača sjedi za stolom i u kojim bojama (u aplikaciji kamenčići: 0 tirkizna, 1 koralna, 2 limun, 3 ljubičasta). */
export interface FiveSetup {
  colors: number[];
}

export type FiveStatus = 'ready' | 'playing' | 'ended';
/** line = neko je složio niz, draw = puna tabla ili najviše poteza, resigned = ostao jedan igrač */
export type FiveEndReason = 'line' | 'draw' | 'resigned';

/** Sadržaj polja: prazno, kamenčić mjesta 0–3, kamen (prepreka). */
export const EMPTY = -1;
export const ROCK = 9;

/** Dio table u kojem se smije igrati (uključivo); raste, nikad se ne smanjuje. */
export interface FiveBounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface FiveSeatStats {
  /** postavljeni kamenčići */
  moves: number;
  /** najduži niz do sada */
  longest: number;
  /** uzete zvijezde (kampanja) */
  stars: number;
  /** preskočeni potezi (sat) */
  timeouts: number;
}

export interface FiveState {
  readonly rules: FiveRules;
  readonly seed: string;
  readonly colors: number[];
  /** strana najveće table (`rules.board.max`) */
  readonly size: number;
  /** dužina pobjedničkog niza za ovaj broj igrača */
  readonly lineLength: number;
  status: FiveStatus;
  endReason: FiveEndReason | null;
  nowMs: number;
  /** početak tekućeg poteza (sat poteza se mjeri od njega) */
  phaseStartMs: number;
  /** polja reda po red: `cells[y * size + x]` */
  cells: number[];
  bounds: FiveBounds;
  /** zvijezde koje još stoje (indeksi polja) */
  stars: number[];
  /** pijesak: polje → prvi potez (redni broj kamenčića u partiji, od 1) kad se smije zauzeti */
  sand: Record<number, number>;
  current: number;
  /** koliko je kamenčića stavljeno u partiji */
  placed: number;
  /** boss: ovo mjesto igra još jednom prije nego potez pređe dalje */
  extra: boolean;
  /** koliko je poteza odigralo svako mjesto (za boss "svaki n-ti") */
  turnsBy: number[];
  resigned: boolean[];
  stats: FiveSeatStats[];
  /** zadnji kamenčić (za prikaz) */
  last: number | null;
  winner: number | null;
  /** polja pobjedničkog niza */
  line: number[];
}

export type FiveAction =
  | { type: 'start'; at: number }
  | { type: 'place'; at: number; seat: number; x: number; y: number }
  /** istekao sat poteza: mjesto preskače */
  | { type: 'timeout'; at: number; seat: number }
  | { type: 'resign'; at: number; seat: number };

export type FiveEvent =
  | { type: 'started' }
  | { type: 'turn'; seat: number }
  | { type: 'placed'; seat: number; x: number; y: number; cell: number }
  | { type: 'grew'; bounds: FiveBounds }
  | { type: 'star'; seat: number; cell: number }
  /** boss: isto mjesto igra još jednom */
  | { type: 'double'; seat: number }
  | { type: 'skipped'; seat: number }
  | { type: 'resigned'; seat: number }
  | { type: 'won'; seat: number; line: number[] }
  | { type: 'draw' };

export interface FiveResult {
  /** plasman po mjestu (1 = prvi); neriješeno = svi 1 */
  places: number[];
  draw: boolean;
  winner: number | null;
  endReason: FiveEndReason;
  moves: number[];
  longest: number[];
  stars: number[];
  durationMs: number;
}
