import type { GameMode } from './common';

/**
 * Boosteri (PLAN A10): tri vrste u novčaniku, iste za sve igre; šta rade zavisi od igre.
 * - addTime: +N s na satu (Spin Yamb: na satu runde)
 * - undo: druga šansa (vrati potez; Kockice: poništi pad; Spin Yamb: +1 vrtnja u potezu)
 * - wildToPile: džoker na odlagalište (samo TriPeaks, Golf i Piramida)
 */
export const WALLET_BOOSTERS = ['addTime', 'undo', 'wildToPile'] as const;
export type WalletBooster = (typeof WALLET_BOOSTERS)[number];

/** Modovi u kojima boosteri rade: brza igra i kampanja (utrka, izazov i turnir su fer igra bez pomagala). */
export const BOOSTER_MODES: readonly GameMode[] = ['quick', 'campaign'];

/** Pravila sa uključenim boosterima; app i server zovu isto za brzu igru i kampanju, pa replay prolazi. */
export function withBoosters<R extends { boosters: { enabled: boolean; maxPerMatch: Record<string, number> } }>(rules: R, mode: GameMode = 'quick'): R {
  if (!BOOSTER_MODES.includes(mode)) return rules;
  const max = rules.boosters.maxPerMatch;
  // Peaks "otkrij karte" (peekDeck) postoji u engineu, ali se ne prodaje, pa ga brza igra i kampanja nemaju
  return { ...rules, boosters: { ...rules.boosters, enabled: true, maxPerMatch: 'peekDeck' in max ? { ...max, peekDeck: 0 } : max } };
}

/** Potrošeni boosteri iz replaya (server ne vjeruje broju sa telefona). */
export function countBoosters(actions: readonly { type: string; booster?: unknown }[]): Record<WalletBooster, number> {
  const out: Record<WalletBooster, number> = { addTime: 0, undo: 0, wildToPile: 0 };
  for (const a of actions) if (a.type === 'useBooster' && typeof a.booster === 'string' && a.booster in out) out[a.booster as WalletBooster] += 1;
  return out;
}

export const boostersTotal = (b: Partial<Record<WalletBooster, number>>) => WALLET_BOOSTERS.reduce((n, k) => n + (b[k] ?? 0), 0);

/** Koje boostere igra nudi (džoker samo Peaks bez Mahjonga). */
export function boostersFor(game: 'peaks' | 'mahjong' | 'freecell' | 'spider' | 'kockice' | 'spinyamb'): readonly WalletBooster[] {
  return game === 'peaks' ? WALLET_BOOSTERS : ['addTime', 'undo'];
}
