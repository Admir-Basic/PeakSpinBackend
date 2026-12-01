import type { ActionResult } from '@peakspin/engine-core';
import { createRng } from '@peakspin/rng';
import type { SpiderRules } from '@peakspin/rules-schema';
import type { CardId, SpiderAction, SpiderBooster, SpiderEndReason, SpiderEvent, SpiderRejectionCode, SpiderResult, SpiderSnapshot, SpiderState } from './types';

type Result = ActionResult<SpiderState, SpiderEvent>;

const reject = (state: SpiderState, code: SpiderRejectionCode, message: string = code): Result => ({ ok: false, state, error: { code, message } });

export const rankOf = (c: CardId) => (c % 13) + 1;
/** Boja kopije (8 × 13 karata): 1 boja = sve ♠, 2 = ♠ i ♥ naizmjenično, 4 = ♠ ♥ ♦ ♣. */
const suitOfCopy = (copy: number, suits: 1 | 2 | 4) => (suits === 1 ? 0 : suits === 2 ? copy % 2 : copy % 4);

/** Može li karta `a` na kartu `b` (bilo koja boja, za jedan manja). */
export const fitsOn = (a: CardId, b: CardId) => rankOf(a) === rankOf(b) - 1;

/** Koliko karata sa vrha kolone čini niz iste boje u opadajućem redu (samo otvorene karte). */
export function runLength(s: Pick<SpiderState, 'suit'>, col: readonly CardId[], hidden: number): number {
  if (col.length === 0) return 0;
  let n = 1;
  for (let i = col.length - 1; i > hidden; i--) {
    const a = col[i]!;
    const b = col[i - 1]!;
    if (fitsOn(a, b) && s.suit[a] === s.suit[b]) n++;
    else break;
  }
  return n;
}

export function dealSpider(rules: SpiderRules, seed: string): SpiderState {
  const suit: number[] = [];
  for (let copy = 0; copy < 8; copy++) for (let r = 0; r < 13; r++) suit.push(suitOfCopy(copy, rules.deal.suits));
  const deck = createRng(seed, 'spider', 'deal').shuffle(Array.from({ length: 104 }, (_, i) => i));
  const cols: CardId[][] = Array.from({ length: 10 }, () => []);
  // 54 karte na sto: prve 4 kolone po 6, ostale po 5
  let k = 0;
  for (let row = 0; row < 6; row++)
    for (let c = 0; c < 10; c++) {
      if (row === 5 && c >= 4) continue;
      cols[c]!.push(deck[k++]!);
    }
  return {
    rules,
    seed,
    suit,
    status: 'ready',
    endReason: null,
    nowMs: 0,
    timeLimitMs: rules.time.limitSec * 1000,
    cols,
    hidden: cols.map((c) => c.length - 1),
    stock: deck.slice(k),
    runs: 0,
    runSuits: [],
    score: 0,
    moves: 0,
    undosUsed: 0,
    boostersUsed: { addTime: 0, undo: 0 },
    movesSinceDeal: 0,
    history: [],
    bonus: { time: 0, moves: 0 },
  };
}

const draft = (s: SpiderState): SpiderState => ({
  ...s,
  cols: s.cols.map((c) => [...c]),
  hidden: [...s.hidden],
  stock: [...s.stock],
  runSuits: [...s.runSuits],
  history: [...s.history],
  boostersUsed: { ...s.boostersUsed },
});
const snap = (s: SpiderState): SpiderSnapshot => ({ cols: s.cols, hidden: s.hidden, stock: s.stock, runs: s.runs, runSuits: s.runSuits, score: s.score, moves: s.moves, movesSinceDeal: s.movesSinceDeal });
const undosLeft = (s: SpiderState) => s.rules.play.undos - s.undosUsed;
/** boosteri iste vrste koji se još smiju potrošiti u partiji */
const boosterLeft = (s: SpiderState, b: SpiderBooster) => (s.rules.boosters.enabled ? Math.max(0, s.rules.boosters.maxPerMatch[b] - s.boostersUsed[b]) : 0);
/** koliko stanja se pamti za vraćanje: obični undo-i + druga šansa */
const historyKeep = (s: SpiderState) => Math.max(0, undosLeft(s)) + boosterLeft(s, 'undo');

export function buildSpiderResult(s: SpiderState): SpiderResult | null {
  if (s.status !== 'ended' || !s.endReason) return null;
  return {
    score: s.score,
    solved: s.runs === 8,
    endReason: s.endReason,
    durationMs: Math.min(s.nowMs, s.timeLimitMs),
    timeLeftMs: Math.max(0, s.timeLimitMs - s.nowMs),
    runs: s.runs,
    moves: s.moves,
    undosUsed: s.undosUsed,
    bonus: s.bonus,
  };
}

function finish(s: SpiderState, reason: SpiderEndReason, events: SpiderEvent[]) {
  if (reason === 'solved') {
    const sc = s.rules.scoring;
    const time = Math.floor(Math.max(0, s.timeLimitMs - s.nowMs) / 1000) * sc.timeBonusPerSecond;
    const moves = Math.max(0, sc.movesPar - s.moves) * sc.moveBonus;
    s.bonus = { time, moves };
    s.score += time + moves;
    if (time || moves) events.push({ type: 'bonusApplied', time, moves });
  }
  s.status = 'ended';
  s.endReason = reason;
  s.history = [];
  events.push({ type: 'ended', reason, result: buildSpiderResult(s)! });
}

/** Otkrij gornju kartu licem dolje i skini završene nizove K–A (za kolone koje su se promijenile). */
function settle(s: SpiderState, cols: number[], events: SpiderEvent[]) {
  for (const i of cols) {
    const col = s.cols[i]!;
    // završen niz: 13 karata iste boje od K do A na vrhu kolone
    if (col.length >= 13 && runLength(s, col, s.hidden[i]!) >= 13 && rankOf(col[col.length - 13]!) === 13) {
      const suit = s.suit[col[col.length - 1]!]!;
      col.splice(col.length - 13, 13);
      s.runs += 1;
      s.runSuits.push(suit);
      s.score += s.rules.scoring.runPoints;
      events.push({ type: 'runCompleted', col: i, suit, runs: s.runs, points: s.rules.scoring.runPoints });
    }
    if (col.length > 0 && s.hidden[i]! >= col.length) {
      s.hidden[i] = col.length - 1;
      s.score += s.rules.scoring.revealPoints;
      events.push({ type: 'revealed', col: i, card: col[col.length - 1]!, points: s.rules.scoring.revealPoints });
    }
    if (col.length === 0) s.hidden[i] = 0;
  }
}

/** Provjera poteza (i za UI): niz od `count` karata sa `from` na `to`. */
export function checkMove(s: SpiderState, from: number, to: number, count = 1): { ok: true } | { ok: false; code: SpiderRejectionCode } {
  const src = s.cols[from];
  const dst = s.cols[to];
  if (!src || src.length === 0 || !Number.isInteger(count) || count < 1 || count > src.length) return { ok: false, code: 'BAD_SOURCE' };
  if (!dst || from === to) return { ok: false, code: 'BAD_TARGET' };
  if (count > runLength(s, src, s.hidden[from]!)) return { ok: false, code: 'NOT_A_SEQUENCE' };
  if (dst.length === 0) return { ok: true };
  return fitsOn(src[src.length - count]!, dst[dst.length - 1]!) ? { ok: true } : { ok: false, code: 'ILLEGAL' };
}

export function canDeal(s: SpiderState): SpiderRejectionCode | null {
  if (s.stock.length === 0) return 'STOCK_EMPTY';
  if (s.rules.deal.noEmptyToDeal && s.cols.some((c) => c.length === 0)) return 'EMPTY_COLUMN';
  return null;
}

/** Svi ispravni potezi (bot, pomoć, "nema poteza"). U praznu kolonu samo prva prazna (isti potez). */
export function legalMoves(s: SpiderState): Extract<SpiderAction, { type: 'move' }>[] {
  const at = s.nowMs;
  const out: Extract<SpiderAction, { type: 'move' }>[] = [];
  const firstEmpty = s.cols.findIndex((c) => c.length === 0);
  s.cols.forEach((src, from) => {
    const max = runLength(s, src, s.hidden[from]!);
    for (let to = 0; to < 10; to++) {
      if (to === from || (s.cols[to]!.length === 0 && to !== firstEmpty)) continue;
      for (let n = 1; n <= max; n++) if (checkMove(s, from, to, n).ok) out.push({ type: 'move', at, from, to, ...(n > 1 ? { count: n } : {}) });
    }
  });
  return out;
}

const stuck = (s: SpiderState) => legalMoves(s).length === 0 && canDeal(s) !== null && (undosLeft(s) <= 0 || s.history.length === 0);

function afterMove(s: SpiderState, events: SpiderEvent[]) {
  if (s.runs === 8) return finish(s, 'solved', events);
  if (stuck(s)) finish(s, 'noMoves', events);
}

/** Snimak za undo pravi se od stanja PRIJE poteza (njegovi nizovi se ne mijenjaju; nacrt `s` ima svoje kopije). */
function remember(s: SpiderState, before: SpiderState) {
  const keep = historyKeep(s);
  if (keep <= 0) return;
  s.history.push(snap(before));
  if (s.history.length > keep) s.history.shift();
}

/** Po jedna karta iz špila na svaku kolonu (ručno ili boss "pauk žuri"). */
function dealRow(s: SpiderState, events: SpiderEvent[], auto: boolean) {
  const cards: CardId[] = [];
  for (let i = 0; i < 10; i++) {
    const card = s.stock.pop()!;
    s.cols[i]!.push(card);
    cards.push(card);
  }
  s.movesSinceDeal = 0;
  events.push({ type: 'dealt', cards, stockLeft: s.stock.length, ...(auto ? { auto: true } : {}) });
  settle(s, Array.from({ length: 10 }, (_, i) => i), events);
}

export function applySpiderAction(state: SpiderState, action: SpiderAction): Result {
  const events: SpiderEvent[] = [];
  if (action.type === 'start') {
    if (state.status !== 'ready') return reject(state, 'ALREADY_STARTED');
    const s = draft(state);
    s.status = 'playing';
    events.push({ type: 'started', timeLimitMs: s.timeLimitMs });
    if (stuck(s)) finish(s, 'noMoves', events);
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

    case 'move': {
      const count = action.count ?? 1;
      const c = checkMove(s, action.from, action.to, count);
      if (!c.ok) return reject(state, c.code);
      remember(s, state);
      const src = s.cols[action.from]!;
      const cards = src.splice(src.length - count, count);
      s.cols[action.to]!.push(...cards);
      s.moves += 1;
      events.push({ type: 'moved', from: action.from, to: action.to, cards });
      settle(s, [action.from, action.to], events);
      s.movesSinceDeal += 1;
      const n = s.rules.boss.autoDealMoves;
      if (n > 0 && s.movesSinceDeal >= n && s.runs < 8 && canDeal(s) === null) dealRow(s, events, true);
      afterMove(s, events);
      return { ok: true, state: s, events };
    }

    case 'deal': {
      const why = canDeal(s);
      if (why) return reject(state, why);
      remember(s, state);
      s.moves += 1;
      dealRow(s, events, false);
      afterMove(s, events);
      return { ok: true, state: s, events };
    }

    case 'useBooster': {
      const b = action.booster;
      if (!s.rules.boosters.enabled || (b !== 'addTime' && b !== 'undo')) return reject(state, 'BOOSTER_DISABLED');
      if (boosterLeft(state, b) === 0) return reject(state, 'BOOSTER_LIMIT');
      if (b === 'undo') {
        const last = s.history.pop();
        if (!last) return reject(state, 'NOTHING_TO_UNDO');
        Object.assign(s, { ...last, cols: last.cols.map((c) => [...c]), hidden: [...last.hidden], stock: [...last.stock], runSuits: [...last.runSuits], movesSinceDeal: last.movesSinceDeal ?? 0 });
        s.boostersUsed.undo += 1;
        events.push({ type: 'boosterUsed', booster: b }, { type: 'undone', undosLeft: Math.max(0, undosLeft(s)) });
      } else {
        const addedMs = s.rules.boosters.addTimeSec * 1000;
        s.timeLimitMs += addedMs;
        s.boostersUsed.addTime += 1;
        events.push({ type: 'boosterUsed', booster: b }, { type: 'timeAdded', addedMs, timeLimitMs: s.timeLimitMs });
      }
      return { ok: true, state: s, events };
    }

    case 'undo': {
      const last = s.history.pop();
      if (!last || undosLeft(s) <= 0) return reject(state, 'NO_UNDO');
      Object.assign(s, { ...last, cols: last.cols.map((c) => [...c]), hidden: [...last.hidden], stock: [...last.stock], runSuits: [...last.runSuits], movesSinceDeal: last.movesSinceDeal ?? 0 });
      s.undosUsed += 1;
      events.push({ type: 'undone', undosLeft: undosLeft(s) });
      return { ok: true, state: s, events };
    }
  }
}

export function spiderLegalActions(s: SpiderState): SpiderAction[] {
  if (s.status === 'ready') return [{ type: 'start', at: 0 }];
  if (s.status !== 'playing') return [];
  const out: SpiderAction[] = legalMoves(s);
  if (!canDeal(s)) out.push({ type: 'deal', at: s.nowMs });
  return out;
}
