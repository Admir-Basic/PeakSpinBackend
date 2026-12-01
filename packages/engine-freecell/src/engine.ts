import type { ActionResult } from '@peakspin/engine-core';
import { buildResult, cardAt, cellLocked, computeEndBonus, fitsHome, homeCards, isSafeHome, isSolved, maxMovable, rankOf, runLength, stacksOn, suitOf } from './rules';
import type { CardId, FreeCellAction, FreeCellBooster, FreeCellEndReason, FreeCellEvent, FreeCellRejectionCode, FreeCellSnapshot, FreeCellState, Loc } from './types';

type Result = ActionResult<FreeCellState, FreeCellEvent>;

const reject = (state: FreeCellState, code: FreeCellRejectionCode, message: string = code): Result => ({ ok: false, state, error: { code, message } });

/** Kopija stanja koja se smije mijenjati (rules ostaju zajednička referenca). */
function draft(s: FreeCellState): FreeCellState {
  return { ...s, cols: s.cols.map((c) => [...c]), cells: [...s.cells], home: [...s.home], history: [...s.history], bonus: { ...s.bonus }, boostersUsed: { ...s.boostersUsed } };
}

const snapshot = (s: FreeCellState): FreeCellSnapshot => ({
  cols: s.cols,
  cells: s.cells,
  home: s.home,
  score: s.score,
  moves: s.moves,
  combo: s.combo,
  maxCombo: s.maxCombo,
  lastHomeAt: s.lastHomeAt,
});

const undosLeft = (s: FreeCellState) => Math.max(0, s.rules.play.undos - s.undosUsed);
/** boosteri iste vrste koji se još smiju potrošiti u partiji */
const boosterLeft = (s: FreeCellState, b: FreeCellBooster) => (s.rules.boosters.enabled ? Math.max(0, s.rules.boosters.maxPerMatch[b] - s.boostersUsed[b]) : 0);
/** koliko stanja se pamti za vraćanje: obični undo-i + druga šansa */
const historyKeep = (s: FreeCellState) => undosLeft(s) + boosterLeft(s, 'undo');

function finish(s: FreeCellState, reason: FreeCellEndReason, events: FreeCellEvent[]) {
  const solved = reason === 'solved';
  const bonus = computeEndBonus(s, solved);
  s.bonus = bonus;
  if (bonus.time || bonus.moves) {
    s.score += bonus.time + bonus.moves;
    events.push({ type: 'bonusApplied', time: bonus.time, moves: bonus.moves });
  }
  s.status = 'ended';
  s.endReason = reason;
  s.history = [];
  events.push({ type: 'ended', reason, result: buildResult(s)! });
}

/** Karta u kuću: niz raste ako je stigla u vremenskom prozoru poslije prethodne. */
function sendHome(s: FreeCellState, card: CardId, from: Loc, auto: boolean, events: FreeCellEvent[]) {
  const sc = s.rules.scoring;
  const inWindow = s.lastHomeAt >= 0 && s.nowMs - s.lastHomeAt <= sc.comboWindowSec * 1000;
  if (!inWindow) {
    if (s.combo > 1) events.push({ type: 'comboBroken', combo: s.combo });
    s.combo = 0;
  }
  s.combo += 1;
  s.maxCombo = Math.max(s.maxCombo, s.combo);
  s.lastHomeAt = s.nowMs;
  s.home[suitOf(card)] = rankOf(card);
  const multiplier = Math.min(s.combo, sc.comboCap);
  const points = sc.foundationPoints * multiplier;
  s.score += points;
  events.push({ type: 'homed', card, from, auto, combo: s.combo, multiplier, points });
}

/** Sigurne karte same idu u kuću (ponavlja se dok ih ima). */
function autoHome(s: FreeCellState, events: FreeCellEvent[]) {
  if (!s.rules.play.autoFoundation) return;
  for (;;) {
    let moved = false;
    for (let i = 0; i < s.cells.length; i++) {
      const c = s.cells[i];
      if (c !== null && c !== undefined && isSafeHome(s, c)) {
        s.cells[i] = null;
        sendHome(s, c, { kind: 'cell', i }, true, events);
        moved = true;
      }
    }
    for (let i = 0; i < s.cols.length; i++) {
      const col = s.cols[i]!;
      const c = col[col.length - 1];
      if (c !== undefined && isSafeHome(s, c)) {
        col.pop();
        sendHome(s, c, { kind: 'col', i }, true, events);
        moved = true;
      }
    }
    if (!moved) return;
  }
}

/** Provjera poteza bez izmjene stanja: karte koje se pomjeraju ili razlog odbijanja. */
export function checkMove(s: FreeCellState, from: Loc, to: Loc, count = 1): { ok: true; cards: CardId[] } | { ok: false; code: FreeCellRejectionCode } {
  if (!Number.isInteger(count) || count < 1) return { ok: false, code: 'BAD_SOURCE' };
  let cards: CardId[];
  if (from.kind === 'col') {
    const col = s.cols[from.i];
    if (!col || col.length === 0) return { ok: false, code: 'BAD_SOURCE' };
    if (count > col.length) return { ok: false, code: 'BAD_SOURCE' };
    if (count > runLength(col, s.rules.play.buildBy)) return { ok: false, code: 'NOT_A_SEQUENCE' };
    cards = col.slice(col.length - count);
  } else if (from.kind === 'cell') {
    const c = s.cells[from.i];
    if (c === null || c === undefined || count !== 1) return { ok: false, code: 'BAD_SOURCE' };
    cards = [c];
  } else {
    if (!s.rules.play.fromFoundation || from.suit === undefined || count !== 1) return { ok: false, code: 'BAD_SOURCE' };
    const r = s.home[from.suit];
    if (!r) return { ok: false, code: 'BAD_SOURCE' };
    cards = [from.suit * 13 + (r - 1)];
  }

  if (to.kind === 'home') {
    if (from.kind === 'home') return { ok: false, code: 'BAD_TARGET' };
    if (cards.length !== 1) return { ok: false, code: 'TOO_MANY' };
    return fitsHome(s, cards[0]!) ? { ok: true, cards } : { ok: false, code: 'ILLEGAL' };
  }
  if (to.kind === 'cell') {
    if (to.i < 0 || to.i >= s.cells.length) return { ok: false, code: 'BAD_TARGET' };
    if (from.kind === 'cell' && from.i === to.i) return { ok: false, code: 'BAD_TARGET' };
    if (cards.length !== 1) return { ok: false, code: 'TOO_MANY' };
    if (cellLocked(s, to.i)) return { ok: false, code: 'CELL_LOCKED' };
    return s.cells[to.i] === null ? { ok: true, cards } : { ok: false, code: 'ILLEGAL' };
  }
  const target = s.cols[to.i];
  if (!target) return { ok: false, code: 'BAD_TARGET' };
  if (from.kind === 'col' && from.i === to.i) return { ok: false, code: 'BAD_TARGET' };
  if (target.length === 0) {
    if (s.rules.play.emptyColumn === 'king' && rankOf(cards[0]!) !== 13) return { ok: false, code: 'ILLEGAL' };
    return cards.length <= maxMovable(s, true) ? { ok: true, cards } : { ok: false, code: 'TOO_MANY' };
  }
  if (!stacksOn(cards[0]!, target[target.length - 1]!, s.rules.play.buildBy)) return { ok: false, code: 'ILLEGAL' };
  return cards.length <= maxMovable(s, false) ? { ok: true, cards } : { ok: false, code: 'TOO_MANY' };
}

/** Svi ispravni potezi (za bota, "nema poteza" i testove). Prazna kolona i ćelija: samo prva (isti potez). */
export function legalMoves(s: FreeCellState): Extract<FreeCellAction, { type: 'move' }>[] {
  const at = s.nowMs;
  const out: Extract<FreeCellAction, { type: 'move' }>[] = [];
  const sources: { loc: Loc; max: number }[] = [];
  s.cols.forEach((col, i) => col.length && sources.push({ loc: { kind: 'col', i }, max: runLength(col, s.rules.play.buildBy) }));
  s.cells.forEach((c, i) => c !== null && sources.push({ loc: { kind: 'cell', i }, max: 1 }));
  if (s.rules.play.fromFoundation) s.home.forEach((r, suit) => r > 0 && sources.push({ loc: { kind: 'home', suit }, max: 1 }));
  const firstEmptyCol = s.cols.findIndex((c) => c.length === 0);
  const firstEmptyCell = s.cells.findIndex((c, i) => c === null && !cellLocked(s, i));
  for (const src of sources) {
    if (checkMove(s, src.loc, { kind: 'home' }).ok) out.push({ type: 'move', at, from: src.loc, to: { kind: 'home' } });
    for (let j = 0; j < s.cols.length; j++) {
      if (s.cols[j]!.length === 0 && j !== firstEmptyCol) continue;
      for (let n = 1; n <= src.max; n++) {
        const to: Loc = { kind: 'col', i: j };
        if (checkMove(s, src.loc, to, n).ok) out.push({ type: 'move', at, from: src.loc, to, ...(n > 1 ? { count: n } : {}) });
      }
    }
    if (firstEmptyCell >= 0 && src.loc.kind !== 'cell') out.push({ type: 'move', at, from: src.loc, to: { kind: 'cell', i: firstEmptyCell } });
  }
  return out;
}

/** Kraj bez poteza: nema nijednog poteza ni undo-a. */
const stuck = (s: FreeCellState) => legalMoves(s).length === 0 && (undosLeft(s) === 0 || s.history.length === 0);

function afterMove(s: FreeCellState, events: FreeCellEvent[], before?: FreeCellState) {
  autoHome(s, events);
  const last = s.cells.length - 1;
  if (before && cellLocked(before, last) && !cellLocked(s, last)) events.push({ type: 'cellUnlocked', cell: last });
  if (isSolved(s)) return finish(s, 'solved', events);
  if (stuck(s)) finish(s, 'noMoves', events);
}

export function applyFreeCellAction(state: FreeCellState, action: FreeCellAction): Result {
  const events: FreeCellEvent[] = [];

  if (action.type === 'start') {
    if (state.status !== 'ready') return reject(state, 'ALREADY_STARTED');
    const s = draft(state);
    s.status = 'playing';
    s.nowMs = 0;
    events.push({ type: 'started', timeLimitMs: s.timeLimitMs });
    afterMove(s, events);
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

    case 'undo': {
      if (undosLeft(state) === 0) return reject(state, 'NO_UNDO');
      const snap = s.history.pop();
      if (!snap) return reject(state, 'NOTHING_TO_UNDO');
      Object.assign(s, snap);
      s.undosUsed += 1;
      events.push({ type: 'undone', undosLeft: undosLeft(s) });
      return { ok: true, state: s, events };
    }

    case 'useBooster': {
      const b = action.booster;
      if (!s.rules.boosters.enabled) return reject(state, 'BOOSTER_DISABLED');
      if (b !== 'addTime' && b !== 'undo') return reject(state, 'BOOSTER_DISABLED');
      if (boosterLeft(state, b) === 0) return reject(state, 'BOOSTER_LIMIT');
      if (b === 'undo') {
        const snap = s.history.pop();
        if (!snap) return reject(state, 'NOTHING_TO_UNDO');
        Object.assign(s, snap);
        s.boostersUsed.undo += 1;
        events.push({ type: 'boosterUsed', booster: b }, { type: 'undone', undosLeft: undosLeft(s) });
      } else {
        const addedMs = s.rules.boosters.addTimeSec * 1000;
        s.timeLimitMs += addedMs;
        s.boostersUsed.addTime += 1;
        events.push({ type: 'boosterUsed', booster: b }, { type: 'timeAdded', addedMs, timeLimitMs: s.timeLimitMs });
      }
      return { ok: true, state: s, events };
    }

    case 'move': {
      const count = action.count ?? 1;
      const chk = checkMove(state, action.from, action.to, count);
      if (!chk.ok) return reject(state, chk.code);
      // undo: pamti se onoliko stanja koliko je undo-a (i druge šanse) ostalo
      const keep = historyKeep(state);
      if (keep > 0) {
        s.history.push(snapshot(state));
        if (s.history.length > keep) s.history.shift();
      }
      const { from, to } = action;
      if (from.kind === 'col') s.cols[from.i]!.splice(s.cols[from.i]!.length - count, count);
      else if (from.kind === 'cell') s.cells[from.i] = null;
      else s.home[from.suit!] = s.home[from.suit!]! - 1;
      s.moves += 1;
      if (to.kind === 'home') sendHome(s, chk.cards[0]!, from, false, events);
      else {
        if (to.kind === 'cell') s.cells[to.i] = chk.cards[0]!;
        else s.cols[to.i]!.push(...chk.cards);
        events.push({ type: 'moved', from, to, cards: chk.cards });
      }
      afterMove(s, events, state);
      return { ok: true, state: s, events };
    }
  }
}

export function freeCellLegalActions(state: FreeCellState): FreeCellAction[] {
  if (state.status === 'ready') return [{ type: 'start', at: 0 }];
  if (state.status !== 'playing') return [];
  const actions: FreeCellAction[] = legalMoves(state);
  if (undosLeft(state) > 0 && state.history.length > 0) actions.push({ type: 'undo', at: state.nowMs });
  return actions;
}

