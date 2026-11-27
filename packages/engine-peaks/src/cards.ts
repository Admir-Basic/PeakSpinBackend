import { RANKS, type Rank } from '@peakspin/rules-schema';

/**
 * Karta je broj: id = deckIndex * 52 + suit * 13 + (rank - 1)
 * rank 1..13 (A..K), suit 0..3 (♠ ♥ ♦ ♣), deckIndex 0..(deckCount-1)
 */
export type CardId = number;

export const SUITS = ['spades', 'hearts', 'diamonds', 'clubs'] as const;
export type Suit = (typeof SUITS)[number];

export const cardRankNum = (id: CardId): number => (id % 13) + 1;
export const cardRank = (id: CardId): Rank => RANKS[id % 13]!;
export const cardSuit = (id: CardId): Suit => SUITS[Math.floor(id / 13) % 4]!;
export const cardDeckIndex = (id: CardId): number => Math.floor(id / 52);
export const isRed = (id: CardId): boolean => cardSuit(id) === 'hearts' || cardSuit(id) === 'diamonds';
export const makeCard = (rank: number, suit: number, deckIndex = 0): CardId => deckIndex * 52 + suit * 13 + (rank - 1);

/** Sve karte za dati broj špilova, nemiješane. */
export function fullDeck(deckCount: number): CardId[] {
  return Array.from({ length: 52 * deckCount }, (_, i) => i);
}

/**
 * Da li se karta `a` može staviti na `b`: rang ±1, boja i znak nebitni.
 * Sa aceWraps: A–K i K–A su susjedi (kao valueSecond = 14 u prototipu).
 */
export function isAdjacent(a: CardId, b: CardId, aceWraps: boolean): boolean {
  const ra = cardRankNum(a);
  const rb = cardRankNum(b);
  const d = Math.abs(ra - rb);
  return d === 1 || (aceWraps && d === 12);
}

export function cardLabel(id: CardId): string {
  const s = { spades: '♠', hearts: '♥', diamonds: '♦', clubs: '♣' }[cardSuit(id)];
  return `${cardRank(id)}${s}`;
}
