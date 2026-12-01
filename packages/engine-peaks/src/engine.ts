import type { ActionResult } from '@peakspin/engine-core';
import type { TileId } from '@peakspin/rules-schema';
import type { CardId } from './cards';
import { isSpecialFace, mahjongMatch, reshuffleMahjong } from './mahjong';
import { isRed } from './cards';
import {
  blockedBy,
  buildResult,
  canRedeal,
  canShuffle,
  mahjongPairs,
  touchedBy,
  computeEndBonus,
  isCleared,
  isTileFree,
  matchingPile,
  noMovesLeft,
  pointsForCard,
  pyramidPair,
  pyramidPairs,
  pyramidPileMove,
  pyramidTileMove,
  playableCards,
  shouldOpenSecondPile,
  tileDef,
  variantOf,
} from './rules';
import type { PeaksAction, PeaksEndReason, PeaksEvent, PeaksRejectionCode, PeaksState, PeaksUndoSnapshot } from './types';

type Result = ActionResult<PeaksState, PeaksEvent>;

const reject = (state: PeaksState, code: PeaksRejectionCode, message: string = code): Result => ({
  ok: false,
  state,
  error: { code, message },
});

/** Kopija stanja koja se smije mijenjati (rules i layout ostaju zajedničke reference). */
function draft(s: PeaksState): PeaksState {
  return {
    ...s,
    tiles: { ...s.tiles },
    deck: [...s.deck],
    piles: { main: [...s.piles.main], second: s.piles.second ? [...s.piles.second] : null },
    boostersUsed: { ...s.boostersUsed },
    bonus: { ...s.bonus },
  };
}

function snapshot(s: PeaksState): PeaksUndoSnapshot {
  return {
    tiles: s.tiles,
    deck: s.deck,
    piles: s.piles,
    secondPileOpenings: s.secondPileOpenings,
    wildTop: s.wildTop,
    redealsUsed: s.redealsUsed,
    shufflesUsed: s.shufflesUsed,
    lastPairAt: s.lastPairAt,
    clockMs: s.clockMs,
    streak: s.streak,
    maxStreak: s.maxStreak,
    score: s.score,
    moves: s.moves,
  };
}

function finish(s: PeaksState, reason: PeaksEndReason, events: PeaksEvent[]) {
  const cleared = reason === 'cleared';
  const bonus = computeEndBonus(s, cleared);
  s.bonus = bonus;
  if (bonus.time || bonus.deck) {
    s.score += bonus.time + bonus.deck;
    events.push({ type: 'bonusApplied', time: bonus.time, deck: bonus.deck });
  }
  s.status = 'ended';
  s.endReason = reason;
  s.undoSnapshot = null;
  events.push({ type: 'ended', reason, result: buildResult(s)! });
}

function breakStreak(s: PeaksState, events: PeaksEvent[]) {
  if (s.streak > 0) events.push({ type: 'streakBroken', streak: s.streak });
  s.streak = 0;
}

/** Ukloni pločicu (zlatna i sat daju bonus) i javi koje su se time oslobodile. */
function removeTile(s: PeaksState, tileId: TileId, events: PeaksEvent[]) {
  s.tiles[tileId] = { ...s.tiles[tileId]!, removed: true };
  const def = tileDef(s, tileId);
  if (def?.gold) {
    const points = s.rules.obstacles.goldPoints;
    s.score += points;
    events.push({ type: 'goldCollected', tileId, points });
  }
  if (def?.clock) {
    const addedMs = s.rules.obstacles.clockSec * 1000;
    s.clockMs += addedMs;
    s.timeLimitMs += addedMs;
    events.push({ type: 'timeAdded', addedMs, timeLimitMs: s.timeLimitMs });
  }
  const revealed = touchedBy(s, tileId).filter((id) => isTileFree(s, id));
  if (revealed.length) events.push({ type: 'tilesRevealed', tileIds: revealed });
}

/**
 * Prepreke poslije poteza (A1.11). `before` = stanje prije poteza (šta je tad bilo slobodno),
 * `table` = karte odigrane sa stola (null = potez nije sa stola: vučenje, ponovno dijeljenje, K sa odlagališta).
 * Led puca i lokoti napreduju samo od poteza sa stola; bombe odbrojavaju svaki potez.
 * Pločica koja se ovim potezom tek oslobodila ne broji (prvo se vidi, pa tek onda broji).
 */
function obstaclesAfterMove(s: PeaksState, before: PeaksState, table: CardId[] | null, events: PeaksEvent[]) {
  const ice: Record<TileId, number> = {};
  const locks: Record<TileId, number> = {};
  const bombs: Record<TileId, number> = {};
  const exploded: TileId[] = [];
  for (const def of s.layout.tiles) {
    const st = s.tiles[def.id]!;
    if (st.removed) continue;
    const wasFree = isTileFree(before, def.id);
    if (table && st.ice > 0 && wasFree) {
      s.tiles[def.id] = { ...s.tiles[def.id]!, ice: st.ice - 1 };
      ice[def.id] = st.ice - 1;
    }
    if (table && st.lockLeft > 0 && def.suitLock) {
      const red = def.suitLock.color === 'red';
      const n = table.filter((c) => isRed(c) === red).length;
      if (n > 0) {
        const left = Math.max(0, st.lockLeft - n);
        s.tiles[def.id] = { ...s.tiles[def.id]!, lockLeft: left };
        locks[def.id] = left;
      }
    }
    if (st.bomb > 0 && wasFree) {
      const left = st.bomb - 1;
      s.tiles[def.id] = { ...s.tiles[def.id]!, bomb: left };
      bombs[def.id] = left;
      if (left === 0) exploded.push(def.id);
    }
  }
  if (Object.keys(ice).length) events.push({ type: 'iceCracked', tiles: ice });
  if (Object.keys(locks).length) events.push({ type: 'locksProgressed', tiles: locks });
  if (Object.keys(bombs).length) events.push({ type: 'bombsTicked', tiles: bombs });
  for (const id of exploded) {
    const o = s.rules.obstacles;
    if (o.bombEndsGame) {
      events.push({ type: 'bombExploded', tileId: id, penalty: 0 });
      return finish(s, 'exploded', events);
    }
    s.score = Math.max(s.rules.play.scoreFloor, s.score - o.bombPenalty);
    events.push({ type: 'bombExploded', tileId: id, penalty: o.bombPenalty });
    breakStreak(s, events);
  }
}

/**
 * Mahjong sa ledom: kad nijedan par nije slobodan, a neke pločice su pod ledom, led popušta sloj po sloj
 * dok se par ne pojavi (ili leda više nema). Led se inače topi samo od parova, pa bi partija sa
 * zaleđenim slobodnim pločicama stala bez ijednog mogućeg poteza.
 */
function thawIfStuck(s: PeaksState, events: PeaksEvent[]) {
  if (variantOf(s) !== 'mahjong') return;
  while (mahjongPairs(s).length === 0) {
    const ice: Record<TileId, number> = {};
    for (const def of s.layout.tiles) {
      const st = s.tiles[def.id]!;
      if (st.removed || st.ice <= 0) continue;
      s.tiles[def.id] = { ...st, ice: st.ice - 1 };
      ice[def.id] = st.ice - 1;
    }
    if (Object.keys(ice).length === 0) return;
    events.push({ type: 'iceCracked', tiles: ice });
  }
}

/** Poslije svakog poteza: prepreke, drugo odlagalište, očišćen sto, nema poteza. */
function afterMove(s: PeaksState, events: PeaksEvent[], before: PeaksState, table: CardId[] | null) {
  if (isCleared(s)) return finish(s, 'cleared', events);
  obstaclesAfterMove(s, before, table, events);
  if (s.status === 'ended') return;
  if (shouldOpenSecondPile(s)) {
    const card = s.deck.pop()!;
    s.piles.second = [card];
    s.secondPileOpenings += 1;
    events.push({ type: 'secondPileOpened', card, deckLeft: s.deck.length });
  }
  thawIfStuck(s, events);
  if (noMovesLeft(s)) finish(s, 'noMoves', events);
}

/** Pogrešan dodir: kazna (ne ispod najmanjeg rezultata), po pravilima i prekid streaka. */
function wrongTap(s: PeaksState, tileId: TileId, events: PeaksEvent[]) {
  const p = s.rules.play;
  s.score = Math.max(p.scoreFloor, s.score - p.wrongTapPenalty);
  s.wrongTaps += 1;
  events.push({ type: 'wrongTap', tileId, penalty: p.wrongTapPenalty });
  if (p.wrongTapBreaksStreak) breakStreak(s, events);
}

/** Piramida: ukloni karte sa stola (i kartu sa odlagališta), bodovi = zbir bodova karata × streak. */
function removePyramid(s: PeaksState, before: PeaksState, tileIds: TileId[], fromPile: boolean, events: PeaksEvent[]) {
  const tableCards: CardId[] | null = tileIds.length ? tileIds.map((id) => s.tiles[id]!.card!) : null;
  const cards: CardId[] = tileIds.map((id) => s.tiles[id]!.card!);
  const pileCard = fromPile ? s.piles.main.pop()! : null;
  if (pileCard !== null) cards.push(pileCard);
  s.streak += 1;
  s.maxStreak = Math.max(s.maxStreak, s.streak);
  s.moves += 1;
  let multiplier = 1;
  let points = 0;
  for (const c of cards) {
    const r = pointsForCard(s.rules, c, s.streak);
    multiplier = r.multiplier;
    points += r.points;
  }
  s.score += points;
  events.push({ type: 'pairRemoved', tileIds, cards, fromPile: pileCard, streak: s.streak, multiplier, points });
  for (const id of tileIds) removeTile(s, id, events);
  afterMove(s, events, before, tableCards);
}

/** Multiplikator streaka po pravilima (isti limit za sve načine). */
function multiplierFor(s: PeaksState): number {
  const sc = s.rules.scoring;
  return sc.streakCapEnabled ? Math.min(s.streak, sc.streakMultiplierCap) : s.streak;
}

/** Mahjong: ukloni par; streak raste ako je par stigao u vremenskom prozoru poslije prethodnog. */
function removeMahjong(s: PeaksState, before: PeaksState, tileIds: [TileId, TileId], events: PeaksEvent[]) {
  const m = s.rules.mahjong;
  const cards: CardId[] = tileIds.map((id) => s.tiles[id]!.card!);
  const inWindow = s.lastPairAt >= 0 && s.nowMs - s.lastPairAt <= m.comboWindowSec * 1000;
  if (!inWindow) breakStreak(s, events);
  s.streak += 1;
  s.maxStreak = Math.max(s.maxStreak, s.streak);
  s.lastPairAt = s.nowMs;
  s.moves += 1;
  const multiplier = multiplierFor(s);
  const points = (isSpecialFace(cards[0]!) ? m.specialPairPoints : m.pairPoints) * multiplier;
  s.score += points;
  events.push({ type: 'pairRemoved', tileIds, cards, fromPile: null, streak: s.streak, multiplier, points });
  if (m.pairTimeBonusSec > 0) {
    // "trka sa satom": vrijeme ide u clockMs, pa ga undo vraća kao i sat
    const addedMs = Math.round(m.pairTimeBonusSec * 1000);
    s.clockMs += addedMs;
    s.timeLimitMs += addedMs;
    events.push({ type: 'timeAdded', addedMs, timeLimitMs: s.timeLimitMs });
  }
  for (const id of tileIds) removeTile(s, id, events);
  afterMove(s, events, before, cards);
}

/**
 * Boss lavina (A11): karte iz špila koje su same otišle prije ove akcije. Računa se samo iz `lastMoveAt` i `at`,
 * pa je isto i kad partija ima tick akcije i kad ih replay nema.
 */
function avalanches(state: PeaksState, upTo: number, events: PeaksEvent[]): PeaksState {
  const t = state.rules.boss.avalancheSec * 1000;
  if (t <= 0 || variantOf(state) === 'mahjong') return state;
  let s: PeaksState | null = null;
  for (;;) {
    const cur = s ?? state;
    const due = cur.lastMoveAt + t;
    if (cur.status !== 'playing' || cur.deck.length === 0 || due > upTo || due >= cur.timeLimitMs) break;
    s ??= draft(state);
    s.nowMs = due;
    s.lastMoveAt = due;
    s.undoSnapshot = null;
    if (s.piles.second) {
      events.push({ type: 'secondPileMerged', cards: s.piles.second });
      s.piles.main.push(...s.piles.second);
      s.piles.second = null;
    }
    const card = s.deck.pop()!;
    s.piles.main.push(card);
    s.wildTop = false;
    events.push({ type: 'avalanche', card, deckLeft: s.deck.length, at: due });
    breakStreak(s, events);
    if (noMovesLeft(s)) finish(s, 'noMoves', events);
  }
  return s ?? state;
}

export function applyPeaksAction(state: PeaksState, action: PeaksAction): Result {
  if (action.type === 'start' || state.status !== 'playing' || action.at < state.nowMs) return applyMove(state, action);
  const pre: PeaksEvent[] = [];
  const cur = avalanches(state, action.at, pre);
  if (cur.status !== 'playing') return { ok: true, state: cur, events: pre };
  const r = applyMove(cur, action);
  if (!r.ok) return cur === state ? r : { ...r, state };
  // svaki potez (i vraćanje) pomjera lavinu
  if (r.state.moves !== cur.moves && r.state.lastMoveAt !== action.at) r.state.lastMoveAt = action.at;
  return pre.length ? { ...r, events: [...pre, ...r.events] } : r;
}

function applyMove(state: PeaksState, action: PeaksAction): Result {
  const events: PeaksEvent[] = [];

  if (action.type === 'start') {
    if (state.status !== 'ready') return reject(state, 'ALREADY_STARTED');
    const s = draft(state);
    s.status = 'playing';
    s.nowMs = 0;
    events.push({ type: 'started', timeLimitMs: s.timeLimitMs });
    // rijedak slučaj: layout bez ijednog poteza i bez špila
    thawIfStuck(s, events);
    if (noMovesLeft(s)) finish(s, 'noMoves', events);
    return { ok: true, state: s, events };
  }

  if (state.status === 'ready') return reject(state, 'NOT_STARTED');
  if (state.status === 'ended') return reject(state, 'ENDED');
  if (action.at < state.nowMs) return reject(state, 'TIME_ORDER', `at ${action.at} < ${state.nowMs}`);

  const s = draft(state);
  s.nowMs = action.at;

  // isteklo vrijeme ima prednost nad akcijom (osim odustajanja)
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

    case 'playTile': {
      const def = tileDef(s, action.tileId);
      const tile = s.tiles[action.tileId];
      if (!def || !tile) return reject(state, 'UNKNOWN_TILE');
      if (tile.removed) return reject(state, 'TILE_REMOVED');
      if (!isTileFree(s, action.tileId)) return reject(state, 'TILE_COVERED');
      const blocked = blockedBy(tile);
      if (blocked) return reject(state, blocked);
      if (variantOf(s) === 'mahjong') return reject(state, 'WRONG_VARIANT', 'Mahjong: potez je par (playPair)');

      if (def.kind === 'wild') {
        // džoker sa stola: TriPeaks/Golf ostavi džoker na odlagalištu, Piramida ga samo ukloni
        s.undoSnapshot = snapshot(state);
        if (variantOf(s) !== 'pyramid') s.wildTop = true;
        s.moves += 1;
        if (s.rules.obstacles.wildCountsForStreak) {
          s.streak += 1;
          s.maxStreak = Math.max(s.maxStreak, s.streak);
        }
        events.push({ type: 'wildPlayed', tileId: def.id, streak: s.streak });
        removeTile(s, def.id, events);
        afterMove(s, events, state, []);
        return { ok: true, state: s, events };
      }

      if (def.kind === 'key') {
        s.undoSnapshot = snapshot(state);
        const unchained = s.layout.tiles.filter((t) => t.lockedByKey === def.id).map((t) => t.id);
        for (const id of unchained) s.tiles[id] = { ...s.tiles[id]!, chained: false };
        s.moves += 1;
        events.push({ type: 'keyUsed', tileId: def.id, unchained });
        removeTile(s, def.id, events);
        if (s.rules.keys.keyCountsForStreak) {
          s.streak += 1;
          s.maxStreak = Math.max(s.maxStreak, s.streak);
        } else if (s.rules.keys.keyBreaksStreak) breakStreak(s, events);
        afterMove(s, events, state, []);
        return { ok: true, state: s, events };
      }

      const card = tile.card!;
      if (variantOf(s) === 'pyramid') {
        const move = pyramidTileMove(s, card);
        if (move === null) {
          wrongTap(s, def.id, events);
          return { ok: true, state: s, events };
        }
        s.undoSnapshot = snapshot(state);
        if (move === 'wild') s.wildTop = false;
        removePyramid(s, state, [def.id], move === 'withPile', events);
        return { ok: true, state: s, events };
      }
      const pile = matchingPile(s, card);
      if (pile === null) {
        wrongTap(s, def.id, events);
        return { ok: true, state: s, events };
      }

      s.undoSnapshot = snapshot(state);
      if (pile === 'main') {
        s.piles.main.push(card);
        s.wildTop = false;
      } else s.piles.second!.push(card);
      s.streak += 1;
      s.maxStreak = Math.max(s.maxStreak, s.streak);
      s.moves += 1;
      const { multiplier, points } = pointsForCard(s.rules, card, s.streak);
      s.score += points;
      events.push({ type: 'tilePlayed', tileId: def.id, card, pile, streak: s.streak, multiplier, points });
      removeTile(s, def.id, events);
      afterMove(s, events, state, [card]);
      return { ok: true, state: s, events };
    }

    case 'playPair': {
      const variant = variantOf(s);
      if (variant !== 'pyramid' && variant !== 'mahjong') return reject(state, 'WRONG_VARIANT');
      const [a, b] = action.tileIds;
      if (a === b) return reject(state, 'SAME_TILE');
      for (const id of [a, b]) {
        const def = tileDef(s, id);
        const tile = s.tiles[id];
        if (!def || !tile) return reject(state, 'UNKNOWN_TILE');
        if (tile.removed) return reject(state, 'TILE_REMOVED');
        if (!isTileFree(s, id)) return reject(state, 'TILE_COVERED');
        const blocked = blockedBy(tile);
        if (blocked) return reject(state, blocked);
        if (def.kind !== 'card') return reject(state, 'NOT_A_CARD');
      }
      if (variant === 'mahjong') {
        if (!mahjongMatch(s.tiles[a]!.card!, s.tiles[b]!.card!)) {
          wrongTap(s, b, events);
          return { ok: true, state: s, events };
        }
        s.undoSnapshot = snapshot(state);
        removeMahjong(s, state, [a, b], events);
        return { ok: true, state: s, events };
      }
      if (!pyramidPair(s.tiles[a]!.card!, s.tiles[b]!.card!)) {
        wrongTap(s, b, events);
        return { ok: true, state: s, events };
      }
      s.undoSnapshot = snapshot(state);
      removePyramid(s, state, [a, b], false, events);
      return { ok: true, state: s, events };
    }

    case 'playPile': {
      if (variantOf(s) !== 'pyramid') return reject(state, 'WRONG_VARIANT');
      if (!pyramidPileMove(s)) return reject(state, 'PILE_NOT_PLAYABLE');
      s.undoSnapshot = snapshot(state);
      removePyramid(s, state, [], true, events);
      return { ok: true, state: s, events };
    }

    case 'redeal': {
      if (variantOf(s) !== 'pyramid') return reject(state, 'WRONG_VARIANT');
      if (!canRedeal(s)) return reject(state, 'NO_REDEAL');
      s.undoSnapshot = snapshot(state);
      // isti redoslijed kao prvi put: prva izvučena karta je opet na vrhu
      s.deck = [...s.piles.main].reverse();
      s.piles.main = [];
      s.wildTop = false;
      s.redealsUsed += 1;
      s.moves += 1;
      events.push({ type: 'deckRedealt', deckLeft: s.deck.length, redealsLeft: s.rules.pyramid.redeals - s.redealsUsed });
      breakStreak(s, events);
      obstaclesAfterMove(s, state, null, events);
      if (s.status !== 'ended' && noMovesLeft(s)) finish(s, 'noMoves', events);
      return { ok: true, state: s, events };
    }

    case 'shuffle': {
      if (variantOf(s) !== 'mahjong') return reject(state, 'WRONG_VARIANT');
      if (!canShuffle(s)) return reject(state, 'NO_SHUFFLE');
      s.undoSnapshot = snapshot(state);
      const remaining: Record<TileId, number> = {};
      for (const [id, t] of Object.entries(s.tiles)) if (!t.removed) remaining[id] = t.card!;
      const faces = reshuffleMahjong(s.layout, s.seed, s.shufflesUsed, remaining);
      for (const [id, face] of Object.entries(faces)) s.tiles[id] = { ...s.tiles[id]!, card: face };
      s.shufflesUsed += 1;
      s.moves += 1;
      const penalty = s.rules.mahjong.shufflePenalty;
      s.score = Math.max(s.rules.play.scoreFloor, s.score - penalty);
      events.push({ type: 'tilesShuffled', faces, shufflesLeft: s.rules.mahjong.shuffles - s.shufflesUsed, penalty });
      breakStreak(s, events);
      s.lastPairAt = -1;
      thawIfStuck(s, events);
      if (noMovesLeft(s)) finish(s, 'noMoves', events);
      return { ok: true, state: s, events };
    }

    case 'draw': {
      if (s.deck.length === 0) return reject(state, 'DECK_EMPTY');
      s.undoSnapshot = snapshot(state);
      if (s.piles.second) {
        events.push({ type: 'secondPileMerged', cards: s.piles.second });
        s.piles.main.push(...s.piles.second);
        s.piles.second = null;
      }
      const card = s.deck.pop()!;
      s.piles.main.push(card);
      s.wildTop = false;
      s.moves += 1;
      events.push({ type: 'cardDrawn', card, deckLeft: s.deck.length });
      breakStreak(s, events);
      obstaclesAfterMove(s, state, null, events);
      if (s.status !== 'ended' && noMovesLeft(s)) finish(s, 'noMoves', events);
      return { ok: true, state: s, events };
    }

    case 'useBooster': {
      const b = s.rules.boosters;
      if (!b.enabled) return reject(state, 'BOOSTER_DISABLED');
      if (s.boostersUsed[action.booster] >= b.maxPerMatch[action.booster]) return reject(state, 'BOOSTER_LIMIT');

      switch (action.booster) {
        case 'undo': {
          const snap = s.undoSnapshot;
          if (!snap) return reject(state, 'NOTHING_TO_UNDO');
          // vrijeme od sata se vraća, a ono od pomagala +vrijeme ostaje
          s.timeLimitMs -= s.clockMs - snap.clockMs;
          Object.assign(s, snap);
          s.undoSnapshot = null;
          events.push({ type: 'undone' });
          break;
        }
        case 'addTime': {
          const addedMs = b.addTimeSec * 1000;
          s.timeLimitMs += addedMs;
          events.push({ type: 'timeAdded', addedMs, timeLimitMs: s.timeLimitMs });
          break;
        }
        case 'wildToPile':
          if (variantOf(s) === 'mahjong') return reject(state, 'WRONG_VARIANT');
          s.wildTop = true;
          break;
        case 'peekDeck':
          if (variantOf(s) === 'mahjong') return reject(state, 'WRONG_VARIANT');
          events.push({ type: 'deckPeeked', cards: s.deck.slice(-b.peekCount).reverse() });
          break;
      }
      s.boostersUsed[action.booster] += 1;
      events.unshift({ type: 'boosterUsed', booster: action.booster });
      return { ok: true, state: s, events };
    }
  }
}

export function peaksLegalActions(state: PeaksState): PeaksAction[] {
  if (state.status === 'ready') return [{ type: 'start', at: 0 }];
  if (state.status !== 'playing') return [];
  const at = state.nowMs;
  const actions: PeaksAction[] = [];
  if (variantOf(state) === 'mahjong') {
    for (const pair of mahjongPairs(state)) actions.push({ type: 'playPair', at, tileIds: pair });
    if (canShuffle(state)) actions.push({ type: 'shuffle', at });
    return actions;
  }
  if (variantOf(state) === 'pyramid') {
    for (const t of state.layout.tiles) {
      const st = state.tiles[t.id]!;
      if ((t.kind === 'key' || t.kind === 'wild') && !st.removed && !blockedBy(st) && isTileFree(state, t.id)) actions.push({ type: 'playTile', at, tileId: t.id });
    }
    for (const c of playableCards(state)) if (pyramidTileMove(state, c.card) !== null) actions.push({ type: 'playTile', at, tileId: c.id });
    for (const pair of pyramidPairs(state)) actions.push({ type: 'playPair', at, tileIds: pair });
    if (pyramidPileMove(state)) actions.push({ type: 'playPile', at });
    if (state.deck.length > 0) actions.push({ type: 'draw', at });
    else if (canRedeal(state)) actions.push({ type: 'redeal', at });
    return actions;
  }
  for (const t of state.layout.tiles) {
    const st = state.tiles[t.id]!;
    if (st.removed || blockedBy(st) || !isTileFree(state, t.id)) continue;
    if (t.kind !== 'card' || matchingPile(state, st.card!) !== null) actions.push({ type: 'playTile', at, tileId: t.id });
  }
  if (state.deck.length > 0) actions.push({ type: 'draw', at });
  return actions;
}
