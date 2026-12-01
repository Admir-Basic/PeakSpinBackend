import type { ActionResult } from '@peakspin/engine-core';
import { createRng } from '@peakspin/rng';
import type { KockiceRules } from '@peakspin/rules-schema';
import { bestKeep, hasScoring, scoreKeep } from './scoring';
import type { KockiceAction, KockiceBooster, KockiceSnapshot, KockiceEndReason, KockiceEvent, KockiceRejectionCode, KockiceResult, KockiceState } from './types';

type Result = ActionResult<KockiceState, KockiceEvent>;

const reject = (state: KockiceState, code: KockiceRejectionCode, message: string = code): Result => ({ ok: false, state, error: { code, message } });

export function createKockice(rules: KockiceRules, seed: string): KockiceState {
  return {
    rules,
    seed,
    status: 'ready',
    endReason: null,
    nowMs: 0,
    timeLimitMs: rules.time.limitSec * 1000,
    turn: 1,
    phase: 'awaitRoll',
    rollInTurn: 0,
    dice: [],
    kept: [],
    turnPoints: 0,
    total: 0,
    turns: [],
    busts: 0,
    hotDice: 0,
    bestTurn: 0,
    bonus: 0,
    boostersUsed: { addTime: 0, undo: 0 },
    chances: 0,
    bustUndo: null,
  };
}

const snapshot = (s: KockiceState): KockiceSnapshot => ({
  turn: s.turn,
  phase: s.phase,
  rollInTurn: s.rollInTurn,
  dice: s.dice,
  kept: s.kept,
  turnPoints: s.turnPoints,
  total: s.total,
  turns: s.turns,
  busts: s.busts,
  hotDice: s.hotDice,
  bestTurn: s.bestTurn,
});
const boosterLeft = (s: KockiceState, b: KockiceBooster) => (s.rules.boosters.enabled ? Math.max(0, s.rules.boosters.maxPerMatch[b] - s.boostersUsed[b]) : 0);

/**
 * Kocke bacanja: zavise samo od seeda, poteza i rednog broja bacanja u potezu (ne od toga koliko kocki se baca),
 * pa isti izbori daju iste brojeve kod svih igrača u utrci.
 */
export function rollDice(seed: string, turn: number, roll: number, count: number, diceCount: number, chance = 0): number[] {
  // poslije druge šanse (booster) kocke su drugačije; bez nje isti tok kao prije
  const rng = chance > 0 ? createRng(seed, 'kockice', turn, roll, 'chance', chance) : createRng(seed, 'kockice', turn, roll);
  const all = Array.from({ length: diceCount }, () => rng.int(1, 6));
  return all.slice(0, count);
}

const draft = (s: KockiceState): KockiceState => ({ ...s, dice: [...s.dice], kept: [...s.kept], turns: [...s.turns], boostersUsed: { ...s.boostersUsed } });

export function buildKockiceResult(s: KockiceState): KockiceResult | null {
  if (s.status !== 'ended' || !s.endReason) return null;
  return {
    score: s.total + s.bonus,
    total: s.total,
    targetReached: s.total >= s.rules.target.points,
    endReason: s.endReason,
    durationMs: Math.min(s.nowMs, s.timeLimitMs),
    turnsPlayed: s.turns.length,
    busts: s.busts,
    hotDice: s.hotDice,
    bestTurn: s.bestTurn,
    bonus: s.bonus,
  };
}

function finish(s: KockiceState, reason: KockiceEndReason, events: KockiceEvent[]) {
  s.status = 'ended';
  s.endReason = reason;
  s.phase = 'awaitRoll';
  s.dice = [];
  events.push({ type: 'ended', reason, result: buildKockiceResult(s)! });
}

/** Kraj poteza (upis ili pad): sljedeći potez, cilj ili kraj partije. */
function endTurn(s: KockiceState, points: number, busted: boolean, events: KockiceEvent[]) {
  s.turns.push({ turn: s.turn, points, rolls: s.rollInTurn, busted });
  s.bestTurn = Math.max(s.bestTurn, points);
  s.turnPoints = 0;
  s.kept = [];
  s.dice = [];
  s.rollInTurn = 0;
  s.phase = 'awaitRoll';
  if (s.total >= s.rules.target.points) {
    s.bonus = (s.rules.turns.count - s.turn) * s.rules.target.bonusPerTurnLeft;
    events.push({ type: 'targetReached', total: s.total, bonus: s.bonus });
    return finish(s, 'target', events);
  }
  if (s.turn >= s.rules.turns.count) return finish(s, 'completed', events);
  s.turn += 1;
  events.push({ type: 'turnStarted', turn: s.turn });
}

/** Provjeri izdvojene kocke: ispravni indeksi, bez ponavljanja, sve boduju. */
function keepPoints(s: KockiceState, keep: number[]): { ok: true; points: number; values: number[] } | { ok: false; code: KockiceRejectionCode } {
  if (new Set(keep).size !== keep.length || keep.some((i) => !Number.isInteger(i) || i < 0 || i >= s.dice.length)) return { ok: false, code: 'BAD_KEEP' };
  const values = keep.map((i) => s.dice[i]!);
  const points = scoreKeep(values, s.rules.scoring);
  if (points === null) return { ok: false, code: 'NOT_SCORING' };
  return { ok: true, points, values };
}

export function applyKockiceAction(state: KockiceState, action: KockiceAction): Result {
  const events: KockiceEvent[] = [];
  if (action.type === 'start') {
    if (state.status !== 'ready') return reject(state, 'ALREADY_STARTED');
    const s = draft(state);
    s.status = 'playing';
    events.push({ type: 'started', timeLimitMs: s.timeLimitMs }, { type: 'turnStarted', turn: 1 });
    return { ok: true, state: s, events };
  }
  if (state.status === 'ready') return reject(state, 'NOT_STARTED');
  if (state.status === 'ended') return reject(state, 'ENDED');
  if (action.at < state.nowMs) return reject(state, 'TIME_ORDER', `at ${action.at} < ${state.nowMs}`);

  const s = draft(state);
  s.nowMs = action.at;
  if (action.type !== 'forfeit' && action.at >= s.timeLimitMs) {
    s.nowMs = s.timeLimitMs;
    finish(s, 'timeUp', events);
    return { ok: true, state: s, events };
  }

  switch (action.type) {
    case 'tick':
      return { ok: true, state: s, events };
    case 'forfeit':
      finish(s, 'forfeit', events);
      return { ok: true, state: s, events };
    case 'raceEnd':
      finish(s, 'raceEnded', events);
      return { ok: true, state: s, events };

    case 'useBooster': {
      const b = action.booster;
      if (!s.rules.boosters.enabled || (b !== 'addTime' && b !== 'undo')) return reject(state, 'BOOSTER_DISABLED');
      if (boosterLeft(state, b) === 0) return reject(state, 'BOOSTER_LIMIT');
      if (b === 'undo') {
        if (!s.bustUndo) return reject(state, 'NO_BUST');
        Object.assign(s, s.bustUndo, { dice: [...s.bustUndo.dice], kept: [...s.bustUndo.kept], turns: [...s.bustUndo.turns] });
        s.bustUndo = null;
        s.chances += 1;
        s.boostersUsed.undo += 1;
        events.push({ type: 'boosterUsed', booster: b }, { type: 'secondChance', turn: s.turn, turnPoints: s.turnPoints });
      } else {
        const addedMs = s.rules.boosters.addTimeSec * 1000;
        s.timeLimitMs += addedMs;
        s.boostersUsed.addTime += 1;
        events.push({ type: 'boosterUsed', booster: b }, { type: 'timeAdded', addedMs, timeLimitMs: s.timeLimitMs });
      }
      return { ok: true, state: s, events };
    }

    case 'roll': {
      s.bustUndo = null;
      let keptPoints = 0;
      if (s.phase === 'rolled') {
        if (action.keep.length === 0) return reject(state, 'MUST_KEEP');
        const k = keepPoints(s, action.keep);
        if (!k.ok) return reject(state, k.code);
        keptPoints = k.points;
        s.turnPoints += k.points;
        s.kept.push(...k.values);
      } else if (action.keep.length > 0) return reject(state, 'BAD_KEEP');
      const diceCount = s.rules.dice.count;
      // vruće kocke: sve izdvojene su bodovale, baca se opet svih 6 (bodovi poteza ostaju)
      if (s.kept.length >= diceCount) {
        s.kept = [];
        s.hotDice += 1;
        events.push({ type: 'hotDice', turnPoints: s.turnPoints });
      }
      s.rollInTurn += 1;
      s.dice = rollDice(s.seed, s.turn, s.rollInTurn, diceCount - s.kept.length, diceCount, s.chances);
      s.phase = 'rolled';
      events.push({ type: 'rolled', turn: s.turn, roll: s.rollInTurn, dice: [...s.dice], keptPoints, turnPoints: s.turnPoints });
      if (!hasScoring(s.dice, s.rules.scoring)) {
        // pad: bodovi poteza se gube
        const lost = s.turnPoints;
        s.busts += 1;
        events.push({ type: 'busted', turn: s.turn, lost, dice: [...s.dice] });
        endTurn(s, 0, true, events);
        // druga šansa (booster) vraća stanje prije ovog bacanja, dok partija traje
        if (s.status === 'playing' && boosterLeft(s, 'undo') > 0) s.bustUndo = snapshot(state);
      }
      return { ok: true, state: s, events };
    }

    case 'bank': {
      if (s.phase !== 'rolled') return reject(state, 'NOTHING_ROLLED');
      s.bustUndo = null;
      if (action.keep.length === 0) return reject(state, 'MUST_KEEP');
      const k = keepPoints(s, action.keep);
      if (!k.ok) return reject(state, k.code);
      const points = s.turnPoints + k.points;
      if (s.total === 0 && points < s.rules.turns.openingMin) return reject(state, 'BELOW_OPENING', `${points} < ${s.rules.turns.openingMin}`);
      s.total += points;
      events.push({ type: 'banked', turn: s.turn, points, total: s.total });
      endTurn(s, points, false, events);
      return { ok: true, state: s, events };
    }
  }
}

/** Legalne akcije za bota i testove: najbolji izbor pa baci ili upiši (plus baci na početku poteza). */
export function kockiceLegalActions(s: KockiceState): KockiceAction[] {
  if (s.status === 'ready') return [{ type: 'start', at: 0 }];
  if (s.status !== 'playing') return [];
  const at = s.nowMs;
  if (s.phase === 'awaitRoll') return [{ type: 'roll', at, keep: [] }];
  const best = bestKeep(s.dice, s.rules.scoring);
  if (!best) return [];
  const out: KockiceAction[] = [{ type: 'roll', at, keep: best.keep }];
  if (!(s.total === 0 && s.turnPoints + best.points < s.rules.turns.openingMin)) out.push({ type: 'bank', at, keep: best.keep });
  return out;
}
