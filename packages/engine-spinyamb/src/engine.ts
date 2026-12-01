import type { ActionResult } from '@peakspin/engine-core';
import { roundGoal } from '@peakspin/rules-schema';
import {
  availableCombinations,
  holdCheck,
  matchesCombination,
  noOptionsLeft,
  rollLimit,
  roundGoalMet,
  pickPoints,
  reelOutcome,
  timeBonus,
  timerDeadline,
} from './rules';
import type {
  PickRecord,
  ReelValue,
  RoundEndReason,
  SpinYambAction,
  SpinYambEndReason,
  SpinYambEvent,
  SpinYambRejectionCode,
  SpinYambResult,
  SpinYambState,
} from './types';

type Result = ActionResult<SpinYambState, SpinYambEvent>;

const reject = (state: SpinYambState, code: SpinYambRejectionCode, message: string = code): Result => ({
  ok: false,
  state,
  error: { code, message },
});

/** Kopija stanja koja se smije mijenjati (rules ostaje zajednička referenca). */
function draft(s: SpinYambState): SpinYambState {
  return {
    ...s,
    reels: [...s.reels],
    held: [...s.held],
    reelSpinCount: [...s.reelSpinCount],
    usedCombos: [...s.usedCombos],
    rounds: [...s.rounds],
    currentPicks: [...s.currentPicks],
    boostersUsed: { ...s.boostersUsed },
  };
}

export function buildSpinYambResult(state: SpinYambState): SpinYambResult | null {
  if (state.status !== 'ended' || !state.endReason) return null;
  const picks = state.rounds.flatMap((r) => r.picks);
  return {
    totalScore: state.totalScore,
    endReason: state.endReason,
    rounds: state.rounds,
    goalsReached: state.rounds.filter((r) => r.goalReached).length,
    allGoalsBonus: state.allGoalsBonus,
    bestPick: picks.reduce<PickRecord | null>((best, p) => (!best || p.points > best.points ? p : best), null),
  };
}

function endGame(s: SpinYambState, reason: SpinYambEndReason, events: SpinYambEvent[]) {
  s.status = 'ended';
  s.endReason = reason;
  events.push({ type: 'ended', reason, result: buildSpinYambResult(s)! });
}

function startTimer(s: SpinYambState, at: number, events: SpinYambEvent[]) {
  s.roundTimerStartMs = at;
  events.push({ type: 'timerStarted', deadlineMs: timerDeadline(s)! });
}

function resetTurn(s: SpinYambState) {
  s.held = s.held.map(() => false);
  s.rollsThisTurn = 0;
  s.extraRolls = 0;
  s.holdUsedThisTurn = false;
  s.phase = 'awaitingSpin';
}

function endRound(s: SpinYambState, reason: RoundEndReason, events: SpinYambEvent[]) {
  const r = s.rules.rounds;
  const goalReached = roundGoalMet(s);
  const bonus = goalReached ? timeBonus(s) : 0;
  const deadline = timerDeadline(s);
  const endMs = deadline === null ? s.nowMs : Math.min(s.nowMs, deadline);
  const summary = {
    round: s.round,
    goal: s.roundGoal,
    score: s.roundScore,
    timeBonus: bonus,
    goalReached,
    endReason: reason,
    picks: s.currentPicks,
    durationMs: Math.max(0, endMs - s.roundStartMs),
  };
  s.rounds.push(summary);
  s.totalScore += s.roundScore + bonus;
  resetTurn(s);
  s.phase = 'roundOver';
  if (goalReached) events.push({ type: 'goalReached', round: s.round, timeBonus: bonus });
  events.push({ type: 'roundEnded', summary });

  if (reason === 'forfeit') return endGame(s, 'forfeit', events);
  if (r.failEndsGame && !goalReached) return endGame(s, 'failedRound', events);
  if (s.round >= r.count) {
    if (r.allGoalsBonusEnabled && s.rounds.every((x) => x.goalReached)) {
      s.allGoalsBonus = r.allGoalsBonus;
      s.totalScore += r.allGoalsBonus;
      events.push({ type: 'allGoalsBonus', points: r.allGoalsBonus });
    }
    endGame(s, 'completed', events);
  }
}

export function applySpinYambAction(state: SpinYambState, action: SpinYambAction): Result {
  const events: SpinYambEvent[] = [];

  if (action.type === 'start') {
    if (state.status !== 'ready') return reject(state, 'ALREADY_STARTED');
    const s = draft(state);
    s.status = 'playing';
    s.nowMs = 0;
    s.roundStartMs = 0;
    events.push({ type: 'started' }, { type: 'roundStarted', round: 1, goal: s.roundGoal });
    if (s.rules.timer.startsOn === 'roundStart') startTimer(s, 0, events);
    return { ok: true, state: s, events };
  }

  if (state.status === 'ready') return reject(state, 'NOT_STARTED');
  if (state.status === 'ended') return reject(state, 'ENDED');
  if (action.at < state.nowMs) return reject(state, 'TIME_ORDER', `at ${action.at} < ${state.nowMs}`);

  const s = draft(state);
  s.nowMs = action.at;

  // istek tajmera runde ima prednost nad akcijom
  const deadline = timerDeadline(s);
  if (s.phase !== 'roundOver' && deadline !== null && action.at >= deadline) {
    endRound(s, 'timeUp', events);
    const stillApplies = action.type === 'nextRound' || action.type === 'forfeit';
    if (!stillApplies || s.status !== 'playing') return { ok: true, state: s, events };
  }

  switch (action.type) {
    case 'tick':
      return { ok: true, state: s, events };

    case 'forfeit':
      if (s.phase === 'roundOver') endGame(s, 'forfeit', events);
      else endRound(s, 'forfeit', events);
      return { ok: true, state: s, events };

    case 'eliminate':
      if (s.phase !== 'roundOver') return reject(state, 'ROUND_NOT_OVER');
      endGame(s, 'eliminated', events);
      return { ok: true, state: s, events };

    case 'spin': {
      if (s.phase === 'roundOver') return reject(state, 'ROUND_OVER');
      if (s.rollsThisTurn >= rollLimit(s)) return reject(state, 'NO_ROLLS_LEFT');
      if (s.phase === 'rolled' && s.held.every(Boolean)) return reject(state, 'ALL_HELD');
      if (s.roundTimerStartMs === null) startTimer(s, action.at, events);

      const spunReels: number[] = [];
      for (let i = 0; i < s.rules.reels.count; i++) {
        if (s.phase === 'rolled' && s.held[i]) continue;
        s.reels[i] = reelOutcome(s.rules, s.seed, s.streamKey, i, s.reelSpinCount[i]!);
        s.reelSpinCount[i]! += 1;
        spunReels.push(i);
      }
      if (s.phase === 'rolled' && s.held.some(Boolean)) s.holdUsedThisTurn = true;
      s.rollsThisTurn += 1;
      s.phase = 'rolled';
      events.push({ type: 'spun', roll: s.rollsThisTurn, reels: s.reels as ReelValue[], spunReels });
      if (s.rules.rounds.noOptionsEndsRound && noOptionsLeft(s)) endRound(s, 'noOptions', events);
      return { ok: true, state: s, events };
    }

    case 'useBooster': {
      const b = action.booster;
      if (!s.rules.boosters.enabled || (b !== 'addTime' && b !== 'undo')) return reject(state, 'BOOSTER_DISABLED');
      if (s.phase === 'roundOver') return reject(state, 'ROUND_OVER');
      if (!(s.rules.boosters.maxPerMatch[b] > s.boostersUsed[b])) return reject(state, 'BOOSTER_LIMIT');
      s.boostersUsed[b] += 1;
      events.push({ type: 'boosterUsed', booster: b });
      if (b === 'addTime') {
        const addedMs = s.rules.boosters.addTimeSec * 1000;
        s.addedMs += addedMs;
        events.push({ type: 'timeAdded', addedMs, deadlineMs: timerDeadline(s) });
      } else {
        s.extraRolls += 1;
        events.push({ type: 'extraRoll', maxRolls: rollLimit(s) });
      }
      return { ok: true, state: s, events };
    }

    case 'toggleHold': {
      if (s.phase !== 'rolled') return reject(state, 'NOT_ROLLED');
      if (s.rollsThisTurn >= rollLimit(s)) return reject(state, 'NO_ROLLS_LEFT');
      const err = holdCheck(s, action.reel);
      if (err) return reject(state, err);
      s.held[action.reel] = !s.held[action.reel];
      events.push({ type: 'holdChanged', reel: action.reel, held: s.held[action.reel]! });
      return { ok: true, state: s, events };
    }

    case 'pick': {
      if (s.phase !== 'rolled') return reject(state, 'NOT_ROLLED');
      const combo = s.rules.combinations.find((c) => c.id === action.comboId);
      if (!combo) return reject(state, 'COMBO_UNKNOWN');
      if (!combo.enabled) return reject(state, 'COMBO_DISABLED');
      if (s.usedCombos.includes(combo.id)) return reject(state, 'COMBO_USED');
      const reels = s.reels as ReelValue[];
      if (!matchesCombination(s.rules, reels, combo)) return reject(state, 'COMBO_NOT_MATCHED');

      const { penaltyPercent, points } = pickPoints(s.rules, combo, s.rollsThisTurn);
      const pick: PickRecord = { comboId: combo.id, roll: s.rollsThisTurn, basePoints: combo.points, penaltyPercent, points, reels: [...reels], at: action.at };
      s.currentPicks.push(pick);
      s.usedCombos.push(combo.id);
      s.roundScore += points;
      events.push({ type: 'picked', pick, roundScore: s.roundScore, goalPercent: s.roundGoal > 0 ? Math.min(100, (s.roundScore / s.roundGoal) * 100) : 100 });

      // hold ograničenje za sljedeći potez
      const h = s.rules.hold;
      s.holdTurnsInRow = s.holdUsedThisTurn ? s.holdTurnsInRow + 1 : 0;
      s.holdLocked = false;
      if (h.lockAfterTurns > 0 && s.holdTurnsInRow >= h.lockAfterTurns) {
        s.holdLocked = true;
        s.holdTurnsInRow = 0;
        events.push({ type: 'holdLocked' });
      }
      resetTurn(s);

      if (s.rules.rounds.goalEndsRound && roundGoalMet(s)) endRound(s, 'goalReached', events);
      else if (s.rules.rounds.noOptionsEndsRound && noOptionsLeft(s)) endRound(s, 'noOptions', events);
      return { ok: true, state: s, events };
    }

    case 'nextRound': {
      if (s.phase !== 'roundOver') return reject(state, 'ROUND_NOT_OVER');
      s.round += 1;
      s.roundGoal = roundGoal(s.rules, s.round);
      s.roundStartMs = action.at;
      s.roundTimerStartMs = null;
      s.addedMs = 0;
      s.roundScore = 0;
      s.usedCombos = [];
      s.currentPicks = [];
      s.holdLocked = false;
      s.holdTurnsInRow = 0;
      resetTurn(s);
      events.push({ type: 'roundStarted', round: s.round, goal: s.roundGoal });
      if (s.rules.timer.startsOn === 'roundStart') startTimer(s, action.at, events);
      return { ok: true, state: s, events };
    }
  }
}

export function spinYambLegalActions(state: SpinYambState): SpinYambAction[] {
  if (state.status === 'ready') return [{ type: 'start', at: 0 }];
  if (state.status !== 'playing') return [];
  const at = state.nowMs;
  if (state.phase === 'roundOver') return [{ type: 'nextRound', at }];
  const actions: SpinYambAction[] = [];
  const rollsLeft = state.rollsThisTurn < rollLimit(state);
  if (rollsLeft && !(state.phase === 'rolled' && state.held.every(Boolean))) actions.push({ type: 'spin', at });
  if (state.phase === 'rolled') {
    if (rollsLeft) for (let i = 0; i < state.rules.reels.count; i++) if (holdCheck(state, i) === null) actions.push({ type: 'toggleHold', at, reel: i });
    for (const c of availableCombinations(state)) actions.push({ type: 'pick', at, comboId: c.id });
  }
  return actions;
}
