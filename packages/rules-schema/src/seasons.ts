import { z } from 'zod';
import { THEME_IDS } from './cosmetics';
import { m } from './meta';

/**
 * Sezone: kalendarski mjesec (UTC). Bodovi sezone po igri = zbir `countBest` najboljih rezultata
 * u mjesecu (samo partije sa serverskim seedom, iste kao rang lista). Tako ne pobjeđuje jedna
 * sretna partija nego stalno dobra igra, a napuštanje loših partija ne pomaže.
 * Nagrade po mjestu dijeli server kad sezona završi (jednom, kroz RewardLedger).
 */
export const SeasonPrizeSchema = z
  .object({
    upToRank: z.number().int().min(1).max(10_000).meta(m('Do mjesta (uključivo)', 'Up to rank (inclusive)', { unit: 'count' })),
    coins: z.number().int().min(0).max(100_000).meta(m('Coinsi', 'Coins', { unit: 'count' })),
    xp: z.number().int().min(0).max(100_000).meta(m('XP', 'XP', { unit: 'count' })),
    /** PLAN A12: tema za mjesto (dodano poslije; prazno = bez teme) */
    theme: z.enum(THEME_IDS).optional().meta(m('Tema (nagrada)', 'Theme (reward)')),
  })
  .meta(m('Nagrada za mjesto', 'Prize for rank'));

export const SeasonRulesSchema = z.object({
  enabled: z.boolean().meta(m('Sezone uključene', 'Seasons enabled')),
  countBest: z
    .number()
    .int()
    .min(1)
    .max(50)
    .meta(
      m('Broj najboljih partija koje se sabiraju', 'Number of best games that count', {
        unit: 'count',
        helpBs: 'Bodovi sezone su zbir ovoliko najboljih rezultata u mjesecu (po igri).',
        helpEn: 'Season points are the sum of this many best results in the month (per game).',
      }),
    ),
  minGames: z
    .number()
    .int()
    .min(1)
    .max(50)
    .meta(m('Najmanje partija za nagradu', 'Minimum games for a prize', { unit: 'count' })),
  prizes: z
    .array(SeasonPrizeSchema)
    .max(20)
    .meta(
      m('Nagrade po mjestu (po igri)', 'Prizes by rank (per game)', {
        helpBs: 'Prvi red čiji je "do mjesta" ≥ mjesto igrača. Isti bodovi = isto mjesto.',
        helpEn: 'The first row whose "up to rank" ≥ the player rank applies. Equal points = equal rank.',
      }),
    ),
});
export type SeasonRules = z.infer<typeof SeasonRulesSchema>;

export const DEFAULT_SEASON_RULES: SeasonRules = {
  enabled: true,
  countBest: 10,
  minGames: 3,
  prizes: [
    { upToRank: 1, coins: 1000, xp: 200 },
    { upToRank: 3, coins: 600, xp: 120 },
    { upToRank: 10, coins: 300, xp: 60 },
    { upToRank: 50, coins: 100, xp: 20 },
  ],
};

export interface Season {
  /** `YYYY-MM` */
  id: string;
  startsAt: Date;
  endsAt: Date;
}

/** Sezona (kalendarski mjesec, UTC) u kojoj je `now`; `offset` = -1 prethodna, +1 sljedeća. */
export function seasonOf(now = new Date(), offset = 0): Season {
  const startsAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
  const endsAt = new Date(Date.UTC(startsAt.getUTCFullYear(), startsAt.getUTCMonth() + 1, 1));
  return { id: startsAt.toISOString().slice(0, 7), startsAt, endsAt };
}

/** Sezona iz id-a `YYYY-MM` (null ako id nije ispravan). */
export function seasonById(id: string): Season | null {
  const r = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(id);
  return r ? seasonOf(new Date(Date.UTC(Number(r[1]), Number(r[2]) - 1, 1))) : null;
}

/** Nagrada za mjesto (prvi red sa upToRank ≥ rank, redovi sortirani po upToRank). */
export function seasonPrize(prizes: SeasonRules['prizes'], rank: number) {
  return [...prizes].sort((a, b) => a.upToRank - b.upToRank).find((p) => rank <= p.upToRank) ?? null;
}
