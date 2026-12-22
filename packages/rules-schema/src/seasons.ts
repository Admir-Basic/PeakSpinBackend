import { z } from 'zod';
import { themeKeySchema } from './cosmetics';
import { m } from './meta';

/**
 * Sezone (ciklus rang liste): od 1. 1. 2027. dva puta mjesečno, od 1. i od 16. (UTC, Admir 2026-12-21); do tada
 * kalendarski mjesec. Bodovi sezone po igri = zbir `countBest` najboljih rezultata u ciklusu (samo partije sa serverskim seedom, iste kao rang lista). Tako ne pobjeđuje jedna
 * sretna partija nego stalno dobra igra, a napuštanje loših partija ne pomaže.
 * Nagrade po mjestu dijeli server kad sezona završi (jednom, kroz RewardLedger).
 */
export const SeasonPrizeSchema = z
  .object({
    upToRank: z.number().int().min(1).max(10_000).meta(m('Do mjesta (uključivo)', 'Up to rank (inclusive)', { unit: 'count' })),
    coins: z.number().int().min(0).max(100_000).meta(m('Coinsi', 'Coins', { unit: 'count' })),
    xp: z.number().int().min(0).max(100_000).meta(m('XP', 'XP', { unit: 'count' })),
    /** PLAN A12: tema za mjesto (dodano poslije; prazno = bez teme) */
    theme: themeKeySchema('Tema (nagrada)', 'Theme (reward)').optional(),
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
        helpBs: 'Bodovi sezone su zbir ovoliko najboljih rezultata u ciklusu od 15 dana (po igri). Igre koje sabiraju bodove (Ne ljuti se, Pet u nizu, Iks-oks) broje sve partije.',
        helpEn: 'Season points are the sum of this many best results in the 15-day cycle (per game). Games that add up points (Don’t Get Mad, Five in a Row, Tic-Tac-Toe) count every game.',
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
        helpBs: 'Prvi red čiji je "do mjesta" ≥ mjesto igrača. Isti bodovi: bolje mjesto ima ko ih je prije skupio.',
        helpEn: 'The first row whose "up to rank" ≥ the player rank applies. Equal points: whoever got them first ranks higher.',
      }),
    ),
});
export type SeasonRules = z.infer<typeof SeasonRulesSchema>;

/** Koliko mjesta pokazuje rang lista (i dokle idu nagrade). */
export const RANK_LIST_SIZE = 100;

/** Nagrade (Admir 2026-12-21): prva tri mjesta različite, pa 4–10, 11–25, 26–50 i 51–100 po istu; temu dobije samo prvi. */
export const DEFAULT_SEASON_RULES: SeasonRules = {
  enabled: true,
  countBest: 5,
  minGames: 1,
  prizes: [
    { upToRank: 1, coins: 2000, xp: 300, theme: 'gold' },
    { upToRank: 2, coins: 1200, xp: 200 },
    { upToRank: 3, coins: 800, xp: 150 },
    { upToRank: 10, coins: 400, xp: 80 },
    { upToRank: 25, coins: 200, xp: 40 },
    { upToRank: 50, coins: 100, xp: 20 },
    { upToRank: 100, coins: 50, xp: 10 },
  ],
};

export interface Season {
  /** `YYYY-MM` (mjesec, do kraja 2026.) ili `YYYY-MM-1` / `YYYY-MM-2` (od 1. i od 16. u mjesecu) */
  id: string;
  startsAt: Date;
  endsAt: Date;
}

/** Od ovog trenutka ciklus traje pola mjeseca (decembarska sezona 2026. završi kao mjesec). */
const HALF_FROM = Date.UTC(2027, 0, 1);

function seasonAt(t: Date): Season {
  const y = t.getUTCFullYear();
  const mo = t.getUTCMonth();
  const month = new Date(Date.UTC(y, mo, 1));
  const next = new Date(Date.UTC(y, mo + 1, 1));
  const id = month.toISOString().slice(0, 7);
  if (t.getTime() < HALF_FROM) return { id, startsAt: month, endsAt: next };
  const mid = new Date(Date.UTC(y, mo, 16));
  return t < mid ? { id: `${id}-1`, startsAt: month, endsAt: mid } : { id: `${id}-2`, startsAt: mid, endsAt: next };
}

/** Ciklus u kojem je `now`; `offset` = -1 prethodni, +1 sljedeći. */
export function seasonOf(now = new Date(), offset = 0): Season {
  let s = seasonAt(now);
  for (let i = 0; i < Math.abs(offset); i++) s = seasonAt(offset < 0 ? new Date(s.startsAt.getTime() - 1) : s.endsAt);
  return s;
}

/** Ciklus iz id-a (null ako id nije ispravan ili ne postoji za taj datum). */
export function seasonById(id: string): Season | null {
  const r = /^(\d{4})-(0[1-9]|1[0-2])(?:-([12]))?$/.exec(id);
  if (!r) return null;
  const s = seasonAt(new Date(Date.UTC(Number(r[1]), Number(r[2]) - 1, r[3] === '2' ? 16 : 1)));
  return s.id === id ? s : null;
}

/** Nagrada za mjesto (prvi red sa upToRank ≥ rank, redovi sortirani po upToRank). */
export function seasonPrize(prizes: SeasonRules['prizes'], rank: number) {
  return [...prizes].sort((a, b) => a.upToRank - b.upToRank).find((p) => rank <= p.upToRank) ?? null;
}
