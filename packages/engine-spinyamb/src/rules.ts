/**
 * Čiste funkcije pravila Spin Yamba.
 */
import { createRng } from '@peakspin/rng';
import { roundGoal, WILD_SYMBOL_ID, type Combination, type SpinYambRules } from '@peakspin/rules-schema';
import type { ReelValue, SpinYambSetup, SpinYambState } from './types';

export function newGame(rules: SpinYambRules, seed: string, setup: SpinYambSetup): SpinYambState {
  const n = rules.reels.count;
  return {
    rules,
    seed,
    streamKey: setup.streamKey,
    status: 'ready',
    endReason: null,
    nowMs: 0,
    round: 1,
    phase: 'awaitingSpin',
    roundGoal: roundGoal(rules, 1),
    roundStartMs: 0,
    roundTimerStartMs: null,
    rollsThisTurn: 0,
    reels: Array(n).fill(null),
    held: Array(n).fill(false),
    holdUsedThisTurn: false,
    reelSpinCount: Array(n).fill(0),
    usedCombos: [],
    holdTurnsInRow: 0,
    boostersUsed: { addTime: 0, undo: 0 },
    extraRolls: 0,
    addedMs: 0,
    holdLocked: false,
    roundScore: 0,
    totalScore: 0,
    rounds: [],
    currentPicks: [],
    allGoalsBonus: 0,
  };
}

/**
 * Ishod jedne vrtnje jedne rolne. Zavisi samo od (seed, streamKey, rolna, koja vrtnja te rolne),
 * pa je isti kod svih igrača sa istim streamKey i istim odlukama.
 */
export function reelOutcome(rules: SpinYambRules, seed: string, streamKey: string, reel: number, spinIndex: number): ReelValue {
  const items = rules.reels.symbols.map((s) => ({ value: s.id, weight: s.weight }));
  if (rules.reels.wild.enabled && rules.reels.wild.weight > 0) items.push({ value: WILD_SYMBOL_ID, weight: rules.reels.wild.weight });
  return createRng(seed, 'spinyamb', streamKey, 'reel', reel, spinIndex).weighted(items);
}

function countSymbols(reels: readonly ReelValue[]) {
  const counts = new Map<string, number>();
  let wild = 0;
  for (const r of reels) {
    if (r === WILD_SYMBOL_ID) wild++;
    else counts.set(r, (counts.get(r) ?? 0) + 1);
  }
  return { counts, wild };
}

/** Da li rolne ispunjavaju kombinaciju. Wild zamjenjuje bilo koji simbol. */
export function matchesCombination(rules: SpinYambRules, reels: readonly ReelValue[], combo: Combination): boolean {
  const { counts, wild } = countSymbols(reels);
  const c = (id: string) => counts.get(id) ?? 0;
  const allIds = rules.reels.symbols.map((s) => s.id);

  switch (combo.type) {
    case 'chance':
      return true;
    case 'ofAKind':
      if (combo.symbolId) return c(combo.symbolId) + wild >= combo.count;
      return Math.max(0, ...allIds.map(c)) + wild >= combo.count;
    case 'fullHouse':
      // grupa od 3 i grupa od 2 različitih simbola (5 istih nije ful, kao u prototipu)
      for (const a of allIds)
        for (const b of allIds) {
          if (a === b) continue;
          if (Math.max(0, 3 - c(a)) + Math.max(0, 2 - c(b)) <= wild) return true;
        }
      return false;
    case 'allDifferent':
      return [...counts.values()].every((n) => n <= 1) && reels.length <= allIds.length;
  }
}

/** Kombinacije koje se sad mogu upisati (uključene, neiskorištene, ispunjene). */
export function availableCombinations(state: SpinYambState): Combination[] {
  if (state.phase !== 'rolled' || state.reels.some((r) => r === null)) return [];
  const reels = state.reels as ReelValue[];
  return state.rules.combinations.filter(
    (cb) => cb.enabled && !state.usedCombos.includes(cb.id) && matchesCombination(state.rules, reels, cb),
  );
}

/** Bodovi upisa poslije `roll`-te vrtnje (1-based). */
export function pickPoints(rules: SpinYambRules, combo: Combination, roll: number): { penaltyPercent: number; points: number } {
  const list = rules.rolls.penaltyPercentByRoll;
  const penaltyPercent = list[Math.min(Math.max(roll, 1), list.length) - 1] ?? 0;
  return { penaltyPercent, points: Math.round((combo.points * (100 - penaltyPercent)) / 100) };
}

/** Vrtnje u ovom potezu: pravilo + booster "+1 vrtnja". */
export const rollLimit = (state: Pick<SpinYambState, 'rules' | 'extraRolls'>) => state.rules.rolls.maxRolls + (state.extraRolls ?? 0);

/** Cilj runde važi: dovoljno bodova i (boss A11) upisana obavezna kombinacija. */
export function roundGoalMet(state: Pick<SpinYambState, 'rules' | 'roundScore' | 'roundGoal' | 'usedCombos'>): boolean {
  const req = state.rules.boss?.requiredCombo;
  return state.roundScore >= state.roundGoal && (!req || state.usedCombos.includes(req));
}

/** Rok tajmera runde (ms od starta meča) ili null ako tajmer još nije krenuo. */
export function timerDeadline(state: SpinYambState): number | null {
  return state.roundTimerStartMs === null ? null : state.roundTimerStartMs + state.rules.timer.roundSec * 1000 + (state.addedMs ?? 0);
}

/** Bonus za preostale pune sekunde runde (daje se kad je cilj dostignut). */
export function timeBonus(state: SpinYambState): number {
  const deadline = timerDeadline(state);
  if (deadline === null) return 0;
  return Math.max(0, Math.floor((deadline - state.nowMs) / 1000)) * state.rules.timer.timeBonusPerSecond;
}

/** Da li runda mora završiti jer nema više opcija. */
export function noOptionsLeft(state: SpinYambState): boolean {
  const enabled = state.rules.combinations.filter((c) => c.enabled);
  if (enabled.every((c) => state.usedCombos.includes(c.id))) return true;
  return state.rollsThisTurn >= rollLimit(state) && availableCombinations(state).length === 0;
}

/** Hold: može li se rolna zadržati/otpustiti. Vraća kod greške ili null. */
export function holdCheck(state: SpinYambState, reel: number): 'HOLD_DISABLED' | 'HOLD_LOCKED' | 'HOLD_LIMIT' | 'BAD_REEL' | null {
  const h = state.rules.hold;
  if (!h.enabled) return 'HOLD_DISABLED';
  if (reel < 0 || reel >= state.rules.reels.count) return 'BAD_REEL';
  if (state.holdLocked) return 'HOLD_LOCKED';
  const heldNow = state.held.filter(Boolean).length;
  if (!state.held[reel] && heldNow >= h.maxHeldReels) return 'HOLD_LIMIT';
  return null;
}
