import type { ActionRejection } from '@peakspin/engine-core';
import type { FreeCellRules } from '@peakspin/rules-schema';

/** Karta: id = suit * 13 + (rank - 1); rank 1..13 (A..K), suit 0..3 (♠ ♥ ♦ ♣). Isto kodiranje kao u Peaksu. */
export type CardId = number;

/** FreeCell nema rasporeda: partija je samo seed. */
export type FreeCellSetup = Record<string, never>;

export type FreeCellStatus = 'ready' | 'playing' | 'ended';
export type FreeCellEndReason = 'solved' | 'noMoves' | 'timeUp' | 'forfeit' | 'raceEnded';

/** Mjesto karte: kolona, slobodna ćelija ili kuća (kuća po znaku karte). */
/** Kuća kao izvor (samo uz play.fromFoundation) mora navesti znak. */
export type Loc = { kind: 'col'; i: number } | { kind: 'cell'; i: number } | { kind: 'home'; suit?: number };

export interface FreeCellSnapshot {
  cols: CardId[][];
  cells: (CardId | null)[];
  home: number[];
  score: number;
  moves: number;
  combo: number;
  maxCombo: number;
  lastHomeAt: number;
}

export interface FreeCellState {
  readonly rules: FreeCellRules;
  readonly seed: string;
  status: FreeCellStatus;
  endReason: FreeCellEndReason | null;
  nowMs: number;
  timeLimitMs: number;

  /** kolone; vrh (karta koja se može uzeti) je zadnji element */
  cols: CardId[][];
  cells: (CardId | null)[];
  /** kuće po znaku (♠ ♥ ♦ ♣): broj karata u kući = rang gornje karte (0 = prazna) */
  home: number[];

  score: number;
  moves: number;
  /** niz karata u kuću u vremenskom prozoru (množilac) */
  combo: number;
  maxCombo: number;
  /** `at` zadnje karte u kuću, -1 = još nema */
  lastHomeAt: number;
  undosUsed: number;
  /** potrošeni boosteri u partiji (PLAN A10) */
  boostersUsed: { addTime: number; undo: number };
  /** stanja prije zadnjih poteza (za undo, najviše onoliko koliko je undo-a i boostera ostalo) */
  history: FreeCellSnapshot[];
  bonus: { time: number; moves: number };
}

export type FreeCellBooster = 'addTime' | 'undo';

export type FreeCellAction =
  | { type: 'start'; at: 0 }
  /** karta (ili niz od `count` karata sa vrha kolone) sa `from` na `to` */
  | { type: 'move'; at: number; from: Loc; to: Loc; count?: number }
  | { type: 'undo'; at: number }
  /** booster (PLAN A10): +vrijeme ili druga šansa (undo i kad su obični potrošeni) */
  | { type: 'useBooster'; at: number; booster: FreeCellBooster }
  | { type: 'tick'; at: number }
  | { type: 'forfeit'; at: number }
  | { type: 'raceEnd'; at: number };

export type FreeCellRejectionCode =
  | 'NOT_STARTED'
  | 'ALREADY_STARTED'
  | 'ENDED'
  | 'TIME_ORDER'
  | 'BAD_SOURCE' //    prazno mjesto, nepostojeća kolona/ćelija, ili kuća kad se iz nje ne smije
  | 'BAD_TARGET' //    nepostojeće odredište, isto mjesto
  | 'ILLEGAL' //       karta ne ide tamo (boja, rang, znak, puna ćelija)
  | 'NOT_A_SEQUENCE' // karte nisu niz naizmjeničnih boja u opadajućem redu
  | 'TOO_MANY' //      niz je duži nego što slobodne ćelije i prazne kolone dozvoljavaju
  | 'NO_UNDO' //       undo-i su potrošeni ili isključeni
  | 'NOTHING_TO_UNDO'
  | 'CELL_LOCKED' //   boss: zadnja ćelija je zaključana
  | 'BOOSTER_DISABLED'
  | 'BOOSTER_LIMIT';

export type FreeCellRejection = ActionRejection<FreeCellRejectionCode>;

export type FreeCellEvent =
  | { type: 'started'; timeLimitMs: number }
  | { type: 'moved'; from: Loc; to: Loc; cards: CardId[] }
  /** karta u kuću (ručno ili sama) */
  | { type: 'homed'; card: CardId; from: Loc; auto: boolean; combo: number; multiplier: number; points: number }
  | { type: 'comboBroken'; combo: number }
  | { type: 'undone'; undosLeft: number }
  | { type: 'boosterUsed'; booster: FreeCellBooster }
  | { type: 'timeAdded'; addedMs: number; timeLimitMs: number }
  /** boss: zaključana ćelija se otvorila */
  | { type: 'cellUnlocked'; cell: number }
  | { type: 'bonusApplied'; time: number; moves: number }
  | { type: 'ended'; reason: FreeCellEndReason; result: FreeCellResult };

export interface FreeCellResult {
  score: number;
  solved: boolean;
  endReason: FreeCellEndReason;
  durationMs: number;
  timeLeftMs: number;
  /** karte u kućama (0–52) */
  homeCards: number;
  moves: number;
  maxCombo: number;
  undosUsed: number;
  bonus: { time: number; moves: number };
}
