import type { ActionRejection } from '@peakspin/engine-core';
import type { SpinYambRules, SymbolId } from '@peakspin/rules-schema';

// ─────────────────────────── Setup ───────────────────────────

export interface SpinYambSetup {
  /**
   * Ključ RNG toka za rolne. U utrci, izazovu i turniru svi igrači imaju 'shared':
   * isti niz ishoda po rolni, pa iste odluke daju iste rezultate (fer poređenje).
   * Tuđe rolne se ne vide uživo (samo traka napretka), pa zajednički tok ništa ne otkriva.
   */
  streamKey: string;
}

/** Simbol na rolni: običan simbol ili 'wild' (samo eventi). */
export type ReelValue = SymbolId;

// ─────────────────────────── Stanje ───────────────────────────

export type SpinYambStatus = 'ready' | 'playing' | 'ended';

export type RoundPhase =
  | 'awaitingSpin' // potez počinje: čeka prvu vrtnju
  | 'rolled' //       bar jedna vrtnja; može hold/spin/pick
  | 'roundOver'; //   runda gotova, čeka nextRound

export type RoundEndReason = 'goalReached' | 'timeUp' | 'noOptions' | 'forfeit';
export type SpinYambEndReason = 'completed' | 'failedRound' | 'forfeit' | 'eliminated';

export interface PickRecord {
  comboId: string;
  roll: number; //       poslije koje vrtnje je upisano (1..maxRolls)
  basePoints: number;
  penaltyPercent: number;
  points: number;
  reels: ReelValue[];
  at: number;
}

export interface RoundSummary {
  round: number;
  goal: number;
  score: number; //       zbir upisa, bez time bonusa
  timeBonus: number;
  goalReached: boolean;
  endReason: RoundEndReason;
  picks: PickRecord[];
  /** trajanje runde u ms (od početka runde do kraja) */
  durationMs: number;
}

export interface SpinYambState {
  readonly rules: SpinYambRules;
  readonly seed: string;
  readonly streamKey: string;

  status: SpinYambStatus;
  endReason: SpinYambEndReason | null;
  nowMs: number;

  round: number; //                 1-based
  phase: RoundPhase;
  roundGoal: number;
  /** kad je runda počela (start / nextRound) */
  roundStartMs: number;
  /** kad je krenuo tajmer runde; null dok nije (startsOn = firstSpin) */
  roundTimerStartMs: number | null;

  rollsThisTurn: number;
  reels: (ReelValue | null)[]; //   null prije prve vrtnje u igri
  held: boolean[];
  /** da li je u ovom potezu bar jedna vrtnja bila sa zadržanim rolnama */
  holdUsedThisTurn: boolean;
  /** koliko puta je svaka rolna zavrtjena u cijelom meču (indeks u RNG toku) */
  reelSpinCount: number[];

  usedCombos: string[]; //          u ovoj rundi
  /** potezi zaredom u kojima je korišten hold (za hold.lockAfterTurns) */
  holdTurnsInRow: number;
  /** hold zabranjen u ovom potezu */
  holdLocked: boolean;

  roundScore: number;
  totalScore: number;
  rounds: RoundSummary[]; //        završene runde
  currentPicks: PickRecord[];
  allGoalsBonus: number;
  /** potrošeni boosteri u partiji (PLAN A10) */
  boostersUsed: { addTime: number; undo: number };
  /** dodatne vrtnje u ovom potezu (booster "druga šansa" = +1 vrtnja) */
  extraRolls: number;
  /** dodano vrijeme runde (booster +vrijeme), ms */
  addedMs: number;
}

// ─────────────────────────── Akcije ───────────────────────────

export type SpinYambBooster = 'addTime' | 'undo';

export type SpinYambAction =
  | { type: 'start'; at: 0 }
  | { type: 'spin'; at: number }
  | { type: 'toggleHold'; at: number; reel: number }
  | { type: 'pick'; at: number; comboId: string }
  /** sljedeća runda; u multiplayeru je šalje server/host svima u isto vrijeme */
  | { type: 'nextRound'; at: number }
  /** booster (PLAN A10): +vrijeme rundi ili +1 vrtnja u potezu */
  | { type: 'useBooster'; at: number; booster: SpinYambBooster }
  | { type: 'tick'; at: number }
  | { type: 'forfeit'; at: number }
  /** eliminacija u multiplayeru (sync.elimination): šalje je samo host, između rundi, igraču sa najmanje bodova */
  | { type: 'eliminate'; at: number };

export type SpinYambRejectionCode =
  | 'NOT_STARTED'
  | 'ALREADY_STARTED'
  | 'ENDED'
  | 'TIME_ORDER'
  | 'ROUND_OVER'
  | 'ROUND_NOT_OVER'
  | 'NOT_ROLLED'
  | 'NO_ROLLS_LEFT'
  | 'ALL_HELD'
  | 'BAD_REEL'
  | 'HOLD_DISABLED'
  | 'HOLD_LIMIT'
  | 'HOLD_LOCKED'
  | 'COMBO_UNKNOWN'
  | 'COMBO_DISABLED'
  | 'COMBO_USED'
  | 'COMBO_NOT_MATCHED'
  | 'BOOSTER_DISABLED'
  | 'BOOSTER_LIMIT'
  | 'ROUND_NOT_OVER';

export type SpinYambRejection = ActionRejection<SpinYambRejectionCode>;

// ─────────────────────────── Događaji ───────────────────────────

export type SpinYambEvent =
  | { type: 'started' }
  | { type: 'roundStarted'; round: number; goal: number }
  | { type: 'timerStarted'; deadlineMs: number }
  | { type: 'spun'; roll: number; reels: ReelValue[]; spunReels: number[] }
  | { type: 'holdChanged'; reel: number; held: boolean }
  | { type: 'holdLocked' }
  | { type: 'boosterUsed'; booster: SpinYambBooster }
  /** booster +vrijeme: novi rok runde (null dok tajmer nije krenuo) */
  | { type: 'timeAdded'; addedMs: number; deadlineMs: number | null }
  /** booster +1 vrtnja: koliko vrtnji ima ovaj potez */
  | { type: 'extraRoll'; maxRolls: number }
  | { type: 'picked'; pick: PickRecord; roundScore: number; goalPercent: number }
  | { type: 'goalReached'; round: number; timeBonus: number }
  | { type: 'roundEnded'; summary: RoundSummary }
  | { type: 'allGoalsBonus'; points: number }
  | { type: 'ended'; reason: SpinYambEndReason; result: SpinYambResult };

// ─────────────────────────── Rezultat ───────────────────────────

export interface SpinYambResult {
  totalScore: number;
  endReason: SpinYambEndReason;
  rounds: RoundSummary[];
  goalsReached: number;
  allGoalsBonus: number;
  /** najbolji pojedinačni upis (za tie-break i achievemente) */
  bestPick: PickRecord | null;
}

// ─────────────────────────── Multiplayer (sinhronizovane runde) ───────────────────────────

/** Jedan igrač u utrci, kako ga vidi server/host. */
export interface RacePlayer {
  playerId: string;
  state: SpinYambState;
  connected: boolean;
  /** kliknuo "spreman" u pauzi između rundi */
  ready: boolean;
}

export interface RoundStanding {
  playerId: string;
  place: number; //               1-based; isti rezultat = isto mjesto
  roundScore: number; //          score + timeBonus u toj rundi
  goalReached: boolean;
  placementPoints: number; //     za ovu rundu (ako je uključeno)
  totalScore: number; //          ukupno do sada
  totalPlacementPoints: number; // ukupno do sada
}

export interface RaceRanking {
  playerId: string;
  place: number;
  totalScore: number;
  totalPlacementPoints: number;
  goalsReached: number;
}
