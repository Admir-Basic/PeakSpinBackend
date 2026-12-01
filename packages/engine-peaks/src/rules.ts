/**
 * Čiste funkcije pravila Peaksa. Engine (applyAction) ih samo slaže redom.
 */
import { createRng } from '@peakspin/rng';
import { BOOSTERS, validateLayoutForRules, type PeaksLayout, type PeaksRules, type PeaksVariant, type TileId } from '@peakspin/rules-schema';
import { cardRank, cardRankNum, fullDeck, isAdjacent, type CardId } from './cards';
import { dealMahjong, mahjongFreeIn, mahjongIndex, mahjongMatch } from './mahjong';
import type { PeaksResult, PeaksState, PeaksTileState } from './types';

/** Podijeli karte: miješanje iz seeda → pločice (redom iz layouta) → 1 na odlagalište → ostatak u špil. */
export function deal(rules: PeaksRules, seed: string, layout: PeaksLayout): PeaksState {
  const errors = validateLayoutForRules(layout, rules.deck.deckCount);
  if (errors.length) throw new Error(`Layout ${layout.id} nije ispravan: ${errors.join('; ')}`);

  const mahjong = layout.variant === 'mahjong';
  const tiles: Record<TileId, PeaksTileState> = {};
  let deck: CardId[] = [];
  let main: CardId[] = [];
  if (mahjong) {
    // Mahjong: pločice iz rješivog dijeljenja, nema špila ni odlagališta
    const faces = dealMahjong(layout, seed);
    // led i bomba rade i na pločicama (2026-11-30); ključ, lanac i lokot boje Mahjong nema (validacija)
    for (const t of layout.tiles) tiles[t.id] = { card: faces[t.id]!, removed: false, chained: false, ice: t.ice ?? 0, bomb: t.bomb ?? 0, lockLeft: 0 };
  } else {
    const cards = createRng(seed, 'peaks', 'deal').shuffle(fullDeck(rules.deck.deckCount));
    let i = 0;
    for (const t of layout.tiles) {
      tiles[t.id] = {
        card: t.kind === 'card' ? cards[i++]! : null,
        removed: false,
        chained: Boolean(t.lockedByKey),
        ice: t.ice ?? 0,
        bomb: t.bomb ?? 0,
        lockLeft: t.suitLock?.count ?? 0,
      };
    }
    main = [cards[i++]!];
    deck = cards.slice(i);
  }

  return {
    rules,
    layout,
    seed,
    status: 'ready',
    endReason: null,
    nowMs: 0,
    timeLimitMs: (mahjong ? rules.mahjong.limitSec : rules.time.limitSec) * 1000,
    tiles,
    deck,
    piles: { main, second: null },
    secondPileOpenings: 0,
    wildTop: false,
    redealsUsed: 0,
    shufflesUsed: 0,
    lastPairAt: -1,
    clockMs: 0,
    lastMoveAt: 0,
    streak: 0,
    maxStreak: 0,
    score: 0,
    wrongTaps: 0,
    moves: 0,
    boostersUsed: Object.fromEntries(BOOSTERS.map((b) => [b, 0])) as PeaksState['boostersUsed'],
    undoSnapshot: null,
    bonus: { time: 0, deck: 0 },
  };
}

export function tileDef(state: PeaksState, tileId: TileId) {
  return state.layout.tiles.find((t) => t.id === tileId);
}

/** Slobodna = nije uklonjena i sve pločice preko nje su uklonjene (Mahjong: i slobodna lijeva ili desna strana). */
export function isTileFree(state: PeaksState, tileId: TileId): boolean {
  const st = state.tiles[tileId];
  if (!st || st.removed) return false;
  if (state.layout.variant === 'mahjong') return mahjongFreeIn(mahjongIndex(state.layout), tileId, (id) => !state.tiles[id]!.removed);
  const def = tileDef(state, tileId);
  if (!def) return false;
  return def.coveredBy.every((c) => state.tiles[c]?.removed);
}

/** Pločice čija se slobodnost može promijeniti kad se `tileId` ukloni. */
export function touchedBy(state: PeaksState, tileId: TileId): TileId[] {
  if (state.layout.variant === 'mahjong') return mahjongIndex(state.layout).touches.get(tileId) ?? [];
  return state.layout.tiles.filter((t) => t.coveredBy.includes(tileId)).map((t) => t.id);
}

/** Mahjong: svi parovi slobodnih pločica koje se slažu. */
export function mahjongPairs(state: PeaksState): [TileId, TileId][] {
  const free = playableCards(state);
  const pairs: [TileId, TileId][] = [];
  for (let i = 0; i < free.length; i++)
    for (let j = i + 1; j < free.length; j++) if (mahjongMatch(free[i]!.card, free[j]!.card)) pairs.push([free[i]!.id, free[j]!.id]);
  return pairs;
}

/** Mahjong: može li se još miješati. */
export function canShuffle(state: PeaksState): boolean {
  if (variantOf(state) !== 'mahjong' || state.shufflesUsed >= state.rules.mahjong.shuffles) return false;
  return Object.values(state.tiles).filter((t) => !t.removed).length >= 2;
}

/** Prepreka koja trenutno sprečava dodir: lanac, led ili lokot boje (bomba ne sprečava). */
export function blockedBy(st: PeaksTileState): 'TILE_CHAINED' | 'TILE_FROZEN' | 'TILE_LOCKED' | null {
  if (st.chained) return 'TILE_CHAINED';
  if (st.ice > 0) return 'TILE_FROZEN';
  if (st.lockLeft > 0) return 'TILE_LOCKED';
  return null;
}

/** Slobodna pločica bez prepreke: ključ ili džoker koji se može dodirnuti. */
function freeSpecial(state: PeaksState, kind: 'key' | 'wild'): boolean {
  return state.layout.tiles.some((t) => t.kind === kind && !state.tiles[t.id]!.removed && !blockedBy(state.tiles[t.id]!) && isTileFree(state, t.id));
}

/** Način igre (stari rasporedi bez polja su TriPeaks). */
export const variantOf = (state: Pick<PeaksState, 'layout'>): PeaksVariant => state.layout.variant ?? 'tripeaks';

/** Piramida: A = 1 … K = 13; par je ispravan kad je zbir 13. */
export const PYRAMID_SUM = 13;
export const isKing = (card: CardId) => cardRankNum(card) === 13;
export const pyramidPair = (a: CardId, b: CardId) => cardRankNum(a) + cardRankNum(b) === PYRAMID_SUM;

export function pileTop(state: PeaksState): CardId | null {
  const p = state.piles.main;
  return p.length ? p[p.length - 1]! : null;
}

/** Na koje odlagalište karta odgovara (poštuje pilePriority), ili null. TriPeaks i Golf. */
export function matchingPile(state: PeaksState, card: CardId): 'main' | 'second' | null {
  if (state.wildTop) return 'main';
  const wrap = variantOf(state) === 'golf' ? state.rules.golf.aceWraps : state.rules.deck.aceWraps;
  const top = (p: CardId[] | null) => (p && p.length ? p[p.length - 1]! : null);
  const mainTop = top(state.piles.main);
  const secondTop = top(state.piles.second);
  const fitsMain = mainTop !== null && isAdjacent(card, mainTop, wrap);
  const fitsSecond = secondTop !== null && isAdjacent(card, secondTop, wrap);
  if (fitsMain && fitsSecond) return state.rules.play.pilePriority === 1 ? 'main' : 'second';
  return fitsMain ? 'main' : fitsSecond ? 'second' : null;
}

/** Piramida: šta dodir slobodne karte radi (K sam, džoker, par sa odlagalištem) ili null = pogrešan dodir. */
export function pyramidTileMove(state: PeaksState, card: CardId): 'king' | 'wild' | 'withPile' | null {
  const r = state.rules.pyramid;
  if (r.kingAlone && isKing(card)) return 'king';
  if (state.wildTop) return 'wild';
  const top = pileTop(state);
  if (r.pairWithPile && top !== null && pyramidPair(card, top)) return 'withPile';
  return null;
}

/** Piramida: može li se K sa vrha odlagališta ukloniti sam. */
export function pyramidPileMove(state: PeaksState): boolean {
  const top = pileTop(state);
  return state.rules.pyramid.kingAlone && top !== null && isKing(top);
}

/** Piramida: može li se odlagalište okrenuti nazad u špil. */
export function canRedeal(state: PeaksState): boolean {
  return variantOf(state) === 'pyramid' && state.deck.length === 0 && state.piles.main.length > 0 && state.redealsUsed < state.rules.pyramid.redeals;
}

/** Slobodne karte (ne ključevi) koje se mogu dodirnuti: slobodne i bez lanca. */
export function playableCards(state: PeaksState): { id: TileId; card: CardId }[] {
  const out: { id: TileId; card: CardId }[] = [];
  for (const t of state.layout.tiles) {
    const st = state.tiles[t.id]!;
    if (t.kind !== 'card' || st.removed || blockedBy(st) || !isTileFree(state, t.id)) continue;
    out.push({ id: t.id, card: st.card! });
  }
  return out;
}

/** Piramida: svi parovi slobodnih karata sa stola čiji je zbir 13. */
export function pyramidPairs(state: PeaksState): [TileId, TileId][] {
  const free = playableCards(state);
  const pairs: [TileId, TileId][] = [];
  for (let i = 0; i < free.length; i++)
    for (let j = i + 1; j < free.length; j++) if (pyramidPair(free[i]!.card, free[j]!.card)) pairs.push([free[i]!.id, free[j]!.id]);
  return pairs;
}

/** Bodovi za kartu uzetu sa stola kao `streak`-ta u nizu (streak već uvećan). */
export function pointsForCard(rules: PeaksRules, card: CardId, streak: number): { multiplier: number; points: number } {
  const s = rules.scoring;
  const multiplier = s.streakCapEnabled ? Math.min(streak, s.streakMultiplierCap) : streak;
  return { multiplier, points: s.cardPoints[cardRank(card)] * multiplier };
}

/** Da li drugo odlagalište treba otvoriti poslije ovog poteza. */
export function shouldOpenSecondPile(state: PeaksState): boolean {
  const sp = state.rules.secondPile;
  const v = variantOf(state);
  if (v === 'pyramid' || (v === 'golf' && !state.rules.golf.secondPile)) return false;
  if (!sp.enabled || state.piles.second !== null || state.deck.length === 0) return false;
  if (!sp.repeat && state.secondPileOpenings > 0) return false;
  // streak se resetuje samo vučenjem, a vučenje zatvara drugo odlagalište,
  // pa je "svaki put kad se napravi streak" isto što i streak === trigger
  return state.streak === sp.streakTrigger;
}

/** Postoji li ijedan ispravan potez sa stola (karta koja odgovara, slobodan ključ ili džoker; Piramida: i par, K na odlagalištu). */
export function hasTableMove(state: PeaksState): boolean {
  if (variantOf(state) === 'mahjong') return mahjongPairs(state).length > 0;
  if (variantOf(state) === 'pyramid') {
    if (freeSpecial(state, 'key') || freeSpecial(state, 'wild') || pyramidPileMove(state)) return true;
    if (playableCards(state).some((c) => pyramidTileMove(state, c.card) !== null)) return true;
    return pyramidPairs(state).length > 0;
  }
  return state.layout.tiles.some((t) => {
    const st = state.tiles[t.id]!;
    if (st.removed || blockedBy(st) || !isTileFree(state, t.id)) return false;
    if (t.kind === 'key' || t.kind === 'wild') return true;
    return matchingPile(state, st.card!) !== null;
  });
}

/** Kraj bez poteza: špil prazan, nema ponovnog dijeljenja (ni miješanja) i nema poteza sa stola. */
export function noMovesLeft(state: PeaksState): boolean {
  return state.deck.length === 0 && !canRedeal(state) && !canShuffle(state) && !hasTableMove(state);
}

export function isCleared(state: PeaksState): boolean {
  return Object.values(state.tiles).every((t) => t.removed);
}

/** Bonusi na kraju partije. */
export function computeEndBonus(state: PeaksState, cleared: boolean): { time: number; deck: number } {
  const b = state.rules.endBonus;
  if (b.onlyWhenCleared && !cleared) return { time: 0, deck: 0 };
  const secondsLeft = Math.max(0, Math.floor((state.timeLimitMs - state.nowMs) / 1000));
  return {
    time: b.timeBonusEnabled ? secondsLeft * b.timeBonusPerSecond : 0,
    deck: b.deckBonusEnabled ? state.deck.length * b.deckCardBonus : 0,
  };
}

export function starsFor(layout: PeaksLayout, score: number): PeaksResult['stars'] {
  if (!layout.stars) return null;
  return layout.stars.filter((t) => score >= t).length as 0 | 1 | 2 | 3;
}

export function buildResult(state: PeaksState): PeaksResult | null {
  if (state.status !== 'ended' || !state.endReason) return null;
  const tilesTotal = state.layout.tiles.length;
  const tilesCleared = Object.values(state.tiles).filter((t) => t.removed).length;
  return {
    score: state.score,
    cleared: tilesCleared === tilesTotal,
    endReason: state.endReason,
    durationMs: Math.min(state.nowMs, state.timeLimitMs),
    timeLeftMs: Math.max(0, state.timeLimitMs - state.nowMs),
    tilesTotal,
    tilesCleared,
    deckLeft: state.deck.length,
    maxStreak: state.maxStreak,
    wrongTaps: state.wrongTaps,
    moves: state.moves,
    bonus: state.bonus,
    stars: starsFor(state.layout, state.score),
  };
}
