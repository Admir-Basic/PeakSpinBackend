import type { KockiceRules } from '@peakspin/rules-schema';

type Scoring = KockiceRules['scoring'];

const counts = (dice: readonly number[]) => {
  const c = [0, 0, 0, 0, 0, 0, 0];
  for (const d of dice) c[d]! += 1;
  return c;
};

/**
 * Bodovi izdvojenih kocki, ili null ako bar jedna kocka ne boduje (sve izdvojene moraju bodovati).
 * Skala i tri para važe samo za 6 kocki odjednom. Tri+ iste: tri × (2, 4, 8 za 4, 5, 6 istih).
 */
export function scoreKeep(dice: readonly number[], s: Scoring): number | null {
  if (dice.length === 0) return null;
  const c = counts(dice);
  if (dice.length === 6) {
    if ([1, 2, 3, 4, 5, 6].every((f) => c[f] === 1)) return s.straight;
    if (c.filter((n) => n === 2).length === 3) return s.threePairs;
  }
  let points = 0;
  for (let f = 1; f <= 6; f++) {
    const n = c[f]!;
    if (n >= 3 && s.noTriples) {
      // boss: tri iste ne boduju kao kombinacija; jedinice i petice i dalje boduju same
      if (f === 1) points += n * s.single1;
      else if (f === 5) points += n * s.single5;
      else return null;
    } else if (n >= 3) {
      const base = f === 1 ? s.triple1 : f * s.tripleFace;
      points += base * (n === 3 ? 1 : n === 4 ? s.four : n === 5 ? s.five : s.six);
    } else if (f === 1) points += n * s.single1;
    else if (f === 5) points += n * s.single5;
    else if (n > 0) return null;
  }
  return points;
}

/** Najbolji izbor kocki iz bacanja: indeksi i bodovi (za pad, bota i pomoć). null = nijedna kocka ne boduje. */
export function bestKeep(dice: readonly number[], s: Scoring): { keep: number[]; points: number } | null {
  let best: { keep: number[]; points: number } | null = null;
  const n = dice.length;
  for (let mask = 1; mask < 1 << n; mask++) {
    const keep: number[] = [];
    for (let i = 0; i < n; i++) if (mask & (1 << i)) keep.push(i);
    const p = scoreKeep(
      keep.map((i) => dice[i]!),
      s,
    );
    // više bodova; kod istih bodova manje kocki (ostaje više za bacanje)
    if (p !== null && (!best || p > best.points || (p === best.points && keep.length < best.keep.length))) best = { keep, points: p };
  }
  return best;
}

/** Ima li bacanje bar jednu kocku koja boduje (inače je pad). */
export const hasScoring = (dice: readonly number[], s: Scoring) => bestKeep(dice, s) !== null;
