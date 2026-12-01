/**
 * Čiste funkcije pravila FreeCella (PLAN A4). Engine ih samo slaže redom.
 */
import { createRng } from '@peakspin/rng';
import type { FreeCellRules } from '@peakspin/rules-schema';
import type { CardId, FreeCellResult, FreeCellState, Loc } from './types';

export const SUIT_SYMBOLS = ['♠', '♥', '♦', '♣'] as const;
export const rankOf = (c: CardId) => (c % 13) + 1;
export const suitOf = (c: CardId) => Math.floor(c / 13) % 4;
export const isRed = (c: CardId) => suitOf(c) === 1 || suitOf(c) === 2;
export const makeCard = (rank: number, suit: number): CardId => suit * 13 + (rank - 1);
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
export const cardLabel = (c: CardId) => `${RANKS[rankOf(c) - 1]}${SUIT_SYMBOLS[suitOf(c)]}`;

/** Dijeljenje: 52 karte iz seeda, redom po kolonama (prve kolone dobiju kartu više). */
export function dealFreeCell(rules: FreeCellRules, seed: string): FreeCellState {
  const deck = createRng(seed, 'freecell', 'deal').shuffle(Array.from({ length: 52 }, (_, i) => i));
  const cols: CardId[][] = Array.from({ length: rules.deal.columns }, () => []);
  deck.forEach((c, i) => cols[i % rules.deal.columns]!.push(c));
  return {
    rules,
    seed,
    status: 'ready',
    endReason: null,
    nowMs: 0,
    timeLimitMs: rules.time.limitSec * 1000,
    cols,
    cells: Array.from({ length: rules.deal.cells }, () => null),
    home: [0, 0, 0, 0],
    score: 0,
    moves: 0,
    combo: 0,
    maxCombo: 0,
    lastHomeAt: -1,
    undosUsed: 0,
    boostersUsed: { addTime: 0, undo: 0 },
    history: [],
    bonus: { time: 0, moves: 0 },
  };
}

/** `a` ide na `b` u koloni: za jedan manja i suprotne boje. */
/** Može li karta `a` na kartu `b` u koloni (buildBy: naizmjenične boje ili isti znak). */
export const stacksOn = (a: CardId, b: CardId, buildBy: 'alternate' | 'suit' = 'alternate') =>
  rankOf(a) === rankOf(b) - 1 && (buildBy === 'suit' ? suitOf(a) === suitOf(b) : isRed(a) !== isRed(b));

/** Ide li karta u kuću svog znaka. */
export const fitsHome = (s: Pick<FreeCellState, 'home'>, c: CardId) => s.home[suitOf(c)] === rankOf(c) - 1;

/** Koliko karata sa vrha kolone čini ispravan niz (naizmjenične boje, opadajuće). */
export function runLength(col: readonly CardId[], buildBy: 'alternate' | 'suit' = 'alternate'): number {
  if (col.length === 0) return 0;
  let n = 1;
  for (let i = col.length - 1; i > 0; i--) {
    if (stacksOn(col[i]!, col[i - 1]!, buildBy)) n++;
    else break;
  }
  return n;
}

/** Boss (PLAN A11): zadnja ćelija je zaključana dok `boss.lockedCellUntilHome` karata ne ode u kuće. */
export function cellLocked(s: Pick<FreeCellState, 'cells' | 'home'> & { rules?: { boss?: { lockedCellUntilHome: number } } }, i: number): boolean {
  const need = s.rules?.boss?.lockedCellUntilHome ?? 0;
  return need > 0 && i === s.cells.length - 1 && s.home.reduce((a, b) => a + b, 0) < need;
}

/** Najduži niz koji se može prenijeti: (slobodne ćelije + 1) × 2^(prazne kolone), bez prazne kolone-odredišta. */
export function maxMovable(
  s: Pick<FreeCellState, 'cols' | 'cells'> & { home?: number[]; rules?: { play: { emptyColumn?: 'any' | 'king' }; boss?: { lockedCellUntilHome: number } } },
  toEmptyCol: boolean,
): number {
  const freeCells = s.cells.filter((c, i) => c === null && !(s.home && cellLocked({ cells: s.cells, home: s.home, rules: s.rules }, i))).length;
  // emptyColumn = king: prazna kolona prima samo K, pa ne služi kao privremeno mjesto za niz
  const emptyCols = s.rules?.play.emptyColumn === 'king' ? 0 : s.cols.filter((c) => c.length === 0).length - (toEmptyCol ? 1 : 0);
  return (freeCells + 1) * 2 ** Math.max(0, emptyCols);
}

/** Karta na mjestu (vrh kolone ili ćelija); null ako je prazno ili ne postoji. */
export function cardAt(s: FreeCellState, loc: Loc): CardId | null {
  if (loc.kind === 'col') {
    const col = s.cols[loc.i];
    return col && col.length ? col[col.length - 1]! : null;
  }
  if (loc.kind === 'cell') return s.cells[loc.i] ?? null;
  return null;
}

/**
 * Sigurna karta za kuću: ostale karte je više ne trebaju u kolonama
 * (obje kuće suprotne boje su bar do ranga − 1; A i 2 uvijek).
 */
export function isSafeHome(s: Pick<FreeCellState, 'home'> & { rules?: { play: { buildBy?: 'alternate' | 'suit' } } }, c: CardId): boolean {
  if (!fitsHome(s, c)) return false;
  // slaganje po znaku: na kartu može samo ista boja ranga − 1, a ona je već u kući
  if (s.rules?.play.buildBy === 'suit') return true;
  const r = rankOf(c);
  if (r <= 2) return true;
  const opp = isRed(c) ? [0, 3] : [1, 2];
  return opp.every((suit) => s.home[suit]! >= r - 1);
}

export const isSolved = (s: Pick<FreeCellState, 'home'>) => s.home.every((h) => h === 13);
export const homeCards = (s: Pick<FreeCellState, 'home'>) => s.home.reduce((a, b) => a + b, 0);

/** Bonusi kad je riješeno: preostalo vrijeme i potezi ispod para. */
export function computeEndBonus(s: FreeCellState, solved: boolean): { time: number; moves: number } {
  if (!solved) return { time: 0, moves: 0 };
  const sc = s.rules.scoring;
  const secondsLeft = Math.max(0, Math.floor((s.timeLimitMs - s.nowMs) / 1000));
  return { time: secondsLeft * sc.timeBonusPerSecond, moves: Math.max(0, sc.movesPar - s.moves) * sc.moveBonus };
}

export function buildResult(s: FreeCellState): FreeCellResult | null {
  if (s.status !== 'ended' || !s.endReason) return null;
  return {
    score: s.score,
    solved: isSolved(s),
    endReason: s.endReason,
    durationMs: Math.min(s.nowMs, s.timeLimitMs),
    timeLeftMs: Math.max(0, s.timeLimitMs - s.nowMs),
    homeCards: homeCards(s),
    moves: s.moves,
    maxCombo: s.maxCombo,
    undosUsed: s.undosUsed,
    bonus: s.bonus,
  };
}
