import { z } from 'zod';
import { DEFAULT_ECONOMY_RULES, EconomyRulesSchema } from './economy';
import { m } from './meta';

/**
 * Nagrade (PLAN B4.4, B4.6). Virtualna valuta (coins) se nikad ne mijenja za novac.
 * Nagrade dijeli samo server, i to tek kad sam ponovo odigra replay.
 */
const coins = (bs: string, en: string) => z.number().int().min(0).max(100_000).meta(m(bs, en, { unit: 'count' }));
const xp = (bs: string, en: string) => z.number().int().min(0).max(100_000).meta(m(bs, en, { unit: 'count' }));
const pair = (bs: string, en: string) =>
  z.object({ coins: coins(`${bs}: coinsi`, `${en}: coins`), xp: xp(`${bs}: XP`, `${en}: XP`) }).meta(m(bs, en));

export const RewardRulesSchema = z.object({
  soloFinished: pair('Završena solo partija', 'Finished solo game'),
  peaksCleared: pair('Solitaire: očišćen sto', 'Solitaire: table cleared'),
  spinGoalReached: pair('Pickup: dostignut cilj runde (po rundi)', 'Pickup: round goal reached (per round)'),
  /** dodano poslije: default za stara snimljena pravila */
  freecellSolved: pair('FreeCell: riješena partija', 'FreeCell: game solved').default({ coins: 30, xp: 10 }),
  /** brza igra po težini (difficulty.ts): Lako (5 ćelija) manje, Teško (3 ćelije) više; Srednje = freecellSolved */
  freecellSolvedEasy: pair('FreeCell lako (5 ćelija): riješena partija', 'FreeCell easy (5 cells): game solved').default({ coins: 12, xp: 4 }),
  freecellSolvedHard: pair('FreeCell teško (3 ćelije): riješena partija', 'FreeCell hard (3 cells): game solved').default({ coins: 60, xp: 20 }),
  /** dnevni izazov (PLAN A5.3): odigran izazov dana, uz obične nagrade partije */
  /** Kockice (PLAN A6): dostignut cilj */
  kockiceTarget: pair('Kockice: dostignut cilj', 'Kockice: target reached').default({ coins: 30, xp: 10 }),
  /** Spider (PLAN A7): riješena partija */
  spiderSolved: pair('Spider: riješena partija', 'Spider: game solved').default({ coins: 40, xp: 15 }),
  /** brza igra po težini: Lako (1 boja) manje, Teško (4 boje) više; Srednje (2) = spiderSolved */
  spiderSolvedEasy: pair('Spider lako (1 boja): riješena partija', 'Spider easy (1 suit): game solved').default({ coins: 15, xp: 6 }),
  spiderSolvedHard: pair('Spider teško (4 boje): riješena partija', 'Spider hard (4 suits): game solved').default({ coins: 100, xp: 35 }),
  /** Blokovi (PLAN A16 faza 5): za svakih 10 obrisanih redova u partiji */
  blocksLines10: pair('Blokovi: svakih 10 obrisanih redova', 'Blocks: every 10 lines cleared').default({ coins: 10, xp: 4 }),
  /** Slagalica (PLAN A17 faza 3): za svakih 10 očišćenih linija u partiji */
  blockfitLines10: pair('Slagalica: svakih 10 očišćenih linija', 'Block Fit: every 10 lines cleared').default({ coins: 8, xp: 3 }),
  /** Ne ljuti se (PLAN A16.8 faza 5): pobjeda u solo partiji protiv botova (online pobjedu nagrađuje `raceWin`) */
  /** Saće (PLAN A18.2): za svakih 10 očišćenih redova u partiji */
  hexaLines10: pair('Saće: svakih 10 očišćenih redova', 'Honeycomb: every 10 lines cleared').default({ coins: 8, xp: 3 }),
  ludoWin: pair('Ne ljuti se: pobjeda protiv botova', 'Don\'t Get Mad: win against bots').default({ coins: 25, xp: 10 }),
  /** Pet u nizu (PLAN A18.3): pobjeda u solo partiji protiv botova */
  fiveWin: pair('Pet u nizu: pobjeda protiv botova', 'Five in a Row: win against bots').default({ coins: 20, xp: 8 }),
  tictacWin: pair('Iks-oks: pobjeda protiv bota', 'Tic-Tac-Toe: win against the bot').default({ coins: 15, xp: 6 }),
  dailyPlayed: pair('Dnevni izazov: odigran', 'Daily challenge: played').default({ coins: 40, xp: 20 }),
  raceFinished: pair('Završena online utrka', 'Finished online race'),
  raceWin: z
    .object({
      coinsByPlayers: z
        .array(z.number().int().min(0).max(100_000))
        .length(5)
        .meta(m('Pobjeda u utrci: coinsi za 2, 3, 4, 5, 6 igrača', 'Race win: coins for 2, 3, 4, 5, 6 players', { unit: 'count' })),
      xp: xp('Pobjeda u utrci: XP', 'Race win: XP'),
    })
    .meta(m('Pobjeda u utrci', 'Race win')),
  campaignFirstStar: pair('Kampanja: prva zvjezdica na nivou (jednom)', 'Campaign: first star on a level (once)'),
  /** PLAN A8.6: pomoć "pokaži potez" je potrošna; dobija se ovdje, kroz poglavlja kampanje i misije */
  hintsStart: z
    .number()
    .int()
    .min(0)
    .max(100)
    .default(5)
    .meta(m('Pomoći na početku (novi igrač)', 'Starting hints (new player)', { unit: 'count', helpBs: 'Pomoć "pokaži potez" se troši; ovoliko dobija svaki novi nalog.', helpEn: 'The "show a move" hint is consumable; every new account gets this many.' })),
  /** PLAN A10: boosteri na početku, od svake vrste (⏱, ↶, 🃏) */
  boostersStart: z
    .number()
    .int()
    .min(0)
    .max(20)
    .default(2)
    .meta(m('Boosteri na početku (novi igrač, od svake vrste)', 'Starting boosters (new player, of each kind)', { unit: 'count' })),
  campaignThreeStarsHints: z
    .number()
    .int()
    .min(0)
    .max(100)
    .default(1)
    .meta(m('Kampanja: pomoći za prve 3★ na nivou (jednom)', 'Campaign: hints for first 3★ on a level (once)', { unit: 'count' })),
  offlineDailyCapCoins: z
    .number()
    .int()
    .min(0)
    .max(100_000)
    .meta(
      m('Dnevni limit coinsa za partije bez servera', 'Daily coin cap for offline games', {
        unit: 'count',
        helpBs: 'Partije odigrane bez interneta (seed sa telefona) daju nagrade do ovog limita i ne ulaze u rang liste.',
        helpEn: 'Games played offline (phone seed) give rewards up to this cap and do not enter leaderboards.',
      }),
    ),
  xpPerLevel: z
    .number()
    .int()
    .min(10)
    .max(100_000)
    .meta(m('XP za prvi nivo (svaki sljedeći +50 %)', 'XP for the first level (each next +50 %)', { unit: 'count' })),
  /** PLAN A9: energija i prodavnica za coinse (dodano poslije: default za stara snimljena pravila) */
  economy: EconomyRulesSchema.default(DEFAULT_ECONOMY_RULES),
});
export type RewardRules = z.infer<typeof RewardRulesSchema>;

export const DEFAULT_REWARD_RULES: RewardRules = {
  soloFinished: { coins: 20, xp: 10 },
  peaksCleared: { coins: 30, xp: 10 },
  spinGoalReached: { coins: 10, xp: 5 },
  freecellSolved: { coins: 30, xp: 10 },
  freecellSolvedEasy: { coins: 12, xp: 4 },
  freecellSolvedHard: { coins: 60, xp: 20 },
  kockiceTarget: { coins: 30, xp: 10 },
  spiderSolved: { coins: 40, xp: 15 },
  spiderSolvedEasy: { coins: 15, xp: 6 },
  spiderSolvedHard: { coins: 100, xp: 35 },
  blocksLines10: { coins: 10, xp: 4 },
  blockfitLines10: { coins: 8, xp: 3 },
  hexaLines10: { coins: 8, xp: 3 },
  ludoWin: { coins: 25, xp: 10 },
  fiveWin: { coins: 20, xp: 8 },
  tictacWin: { coins: 15, xp: 6 },
  dailyPlayed: { coins: 40, xp: 20 },
  raceFinished: { coins: 20, xp: 10 },
  raceWin: { coinsByPlayers: [40, 60, 60, 80, 80], xp: 25 },
  campaignFirstStar: { coins: 50, xp: 20 },
  hintsStart: 5,
  boostersStart: 2,
  campaignThreeStarsHints: 1,
  offlineDailyCapCoins: 300,
  xpPerLevel: 100,
  economy: DEFAULT_ECONOMY_RULES,
};

/** Nivo iz ukupnog XP-a: nivo n traži xpPerLevel × 1.5^(n-1) XP-a (zaokruženo). */
export function levelFromXp(totalXp: number, xpPerLevel: number = DEFAULT_REWARD_RULES.xpPerLevel) {
  let level = 1;
  let need = xpPerLevel;
  let rest = Math.max(0, Math.floor(totalXp));
  while (rest >= need && level < 999) {
    rest -= need;
    level += 1;
    need = Math.round(need * 1.5);
  }
  return { level, xpIntoLevel: rest, xpForNext: need };
}
