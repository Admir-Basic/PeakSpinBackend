import type { ActionRejection } from '@peakspin/engine-core';
import type { KockiceRules } from '@peakspin/rules-schema';

/** Kockice nemaju rasporeda: partija je samo seed. */
export type KockiceSetup = Record<string, never>;

export type KockiceStatus = 'ready' | 'playing' | 'ended';
/** completed = odigrani svi potezi, target = dostignut cilj */
export type KockiceEndReason = 'completed' | 'target' | 'timeUp' | 'forfeit' | 'raceEnded';

/**
 * Faza poteza: awaitRoll = početak poteza (bacaju se sve kocke), rolled = bačene kocke čekaju izbor
 * (izdvoji pa baci ponovo ili upiši).
 */
export type KockicePhase = 'awaitRoll' | 'rolled';

export interface KockiceTurn {
  turn: number;
  points: number;
  rolls: number;
  busted: boolean;
}

export interface KockiceState {
  readonly rules: KockiceRules;
  readonly seed: string;
  status: KockiceStatus;
  endReason: KockiceEndReason | null;
  nowMs: number;
  timeLimitMs: number;

  /** tekući potez (1..turns.count) */
  turn: number;
  phase: KockicePhase;
  /** bacanje u potezu (0 = još nije bačeno); ulazi u seed bacanja */
  rollInTurn: number;
  /** bačene kocke (vrijednosti 1–6) koje se mogu izdvojiti */
  dice: number[];
  /** izdvojene kocke u ovom potezu (od zadnjih vrućih kocki) */
  kept: number[];
  /** bodovi poteza (još neupisani) */
  turnPoints: number;
  total: number;
  turns: KockiceTurn[];
  busts: number;
  hotDice: number;
  bestTurn: number;
  bonus: number;
  /** potrošeni boosteri u partiji (PLAN A10) */
  boostersUsed: { addTime: number; undo: number };
  /** koliko puta je iskorištena druga šansa: ulazi u seed bacanja poslije nje (0 = isto kao bez boostera) */
  chances: number;
  /** stanje prije bacanja koje je donijelo pad (druga šansa ga vraća); null kad zadnja akcija nije bila pad */
  bustUndo: KockiceSnapshot | null;
}

/** Dio stanja koji druga šansa vraća. */
export type KockiceSnapshot = Pick<KockiceState, 'turn' | 'phase' | 'rollInTurn' | 'dice' | 'kept' | 'turnPoints' | 'total' | 'turns' | 'busts' | 'hotDice' | 'bestTurn'>;

export type KockiceBooster = 'addTime' | 'undo';

export type KockiceAction =
  | { type: 'start'; at: 0 }
  /** baci kocke; `keep` = indeksi kocki iz zadnjeg bacanja koje se izdvajaju (prazno samo na početku poteza) */
  | { type: 'roll'; at: number; keep: number[] }
  /** izdvoji `keep` i upiši bodove poteza */
  | { type: 'bank'; at: number; keep: number[] }
  /** booster (PLAN A10): +vrijeme ili druga šansa (poništi pad, kocke se bacaju ponovo) */
  | { type: 'useBooster'; at: number; booster: KockiceBooster }
  | { type: 'tick'; at: number }
  | { type: 'forfeit'; at: number }
  /** utrka firstTarget: neko drugi je dostigao cilj */
  | { type: 'raceEnd'; at: number };

export type KockiceRejectionCode =
  | 'NOT_STARTED'
  | 'ALREADY_STARTED'
  | 'ENDED'
  | 'TIME_ORDER'
  | 'MUST_KEEP' //       poslije bacanja se mora izdvojiti bar jedna kocka koja boduje
  | 'BAD_KEEP' //        indeks ne postoji ili se ponavlja
  | 'NOT_SCORING' //     izdvojena kocka ne boduje
  | 'NOTHING_ROLLED' //  upis prije bacanja
  | 'BELOW_OPENING' //   prvi upis manji od turns.openingMin
  | 'BOOSTER_DISABLED'
  | 'BOOSTER_LIMIT'
  | 'NO_BUST'; //        druga šansa samo odmah poslije pada

export type KockiceRejection = ActionRejection<KockiceRejectionCode>;

export type KockiceEvent =
  | { type: 'started'; timeLimitMs: number }
  | { type: 'rolled'; turn: number; roll: number; dice: number[]; keptPoints: number; turnPoints: number }
  | { type: 'hotDice'; turnPoints: number }
  | { type: 'busted'; turn: number; lost: number; dice: number[] }
  | { type: 'banked'; turn: number; points: number; total: number }
  | { type: 'turnStarted'; turn: number }
  | { type: 'boosterUsed'; booster: KockiceBooster }
  | { type: 'timeAdded'; addedMs: number; timeLimitMs: number }
  /** druga šansa: pad je poništen, potez se nastavlja (kocke se bacaju ponovo) */
  | { type: 'secondChance'; turn: number; turnPoints: number }
  | { type: 'targetReached'; total: number; bonus: number }
  | { type: 'ended'; reason: KockiceEndReason; result: KockiceResult };

export interface KockiceResult {
  score: number;
  total: number;
  targetReached: boolean;
  endReason: KockiceEndReason;
  durationMs: number;
  turnsPlayed: number;
  busts: number;
  hotDice: number;
  bestTurn: number;
  bonus: number;
}
