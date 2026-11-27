import { z } from 'zod';
import { LocalizedTextSchema, m } from './meta';

/**
 * Misije (dnevne, sedmične), achievementi (trajni) i grupni izazov sedmice (PLAN B4.2, B4.3).
 * Napredak se broji samo iz partija koje je server provjerio (replay).
 */
export const METRICS = [
  'gamesPlayed', //      završene partije (solo, kampanja, utrka, turnir)
  'peaksCleared', //     Peaks: očišćen sto
  'peaksStreak', //      Peaks: partije sa nizom ≥ param
  'spinGoals', //        Spin Yamb: dostignuti ciljevi rundi
  'spinYamb', //         Spin Yamb: upisan Jamb (5 istih)
  'spinYambFirstRoll', // Spin Yamb: Jamb u prvoj vrtnji
  'raceWins', //         pobjede u online utrci
  'score', //            partije sa bodovima ≥ param (u igri gameId, ako je zadana)
  'campaignStars', //    nove zvjezdice u kampanji
  'campaignChapters', // završena poglavlja kampanje (PLAN A8)
  'campaignPerfect', //  nivoi kampanje sa 3★ (prvi put)
] as const;
export const MetricSchema = z.enum(METRICS);
export type Metric = z.infer<typeof MetricSchema>;

const reward = z
  .object({
    coins: z.number().int().min(0).max(100_000).meta(m('Coinsi', 'Coins', { unit: 'count' })),
    xp: z.number().int().min(0).max(100_000).meta(m('XP', 'XP', { unit: 'count' })),
    /** PLAN A8.6: pomoć "pokaži potez" (potrošna) */
    hints: z.number().int().min(0).max(100).optional().meta(m('Pomoći', 'Hints', { unit: 'count' })),
  })
  .meta(m('Nagrada', 'Reward'));

const goal = {
  id: z.string().regex(/^[a-z0-9_-]{2,40}$/).meta(m('Id (ne mijenjati u toku perioda)', 'Id (do not change mid-period)')),
  name: LocalizedTextSchema,
  metric: MetricSchema.meta(m('Šta se broji', 'Metric')),
  /** prag za peaksStreak i score */
  param: z.number().int().min(0).max(10_000_000).optional().meta(m('Prag (niz / bodovi)', 'Threshold (streak / score)')),
  gameId: z.enum(['peaks', 'spinyamb', 'freecell', 'kockice', 'spider']).optional().meta(m('Samo za igru', 'Game only')),
  target: z.number().int().min(1).max(1_000_000).meta(m('Cilj', 'Target', { unit: 'count' })),
  reward,
  enabled: z.boolean().meta(m('Uključeno', 'Enabled')),
};

export const MissionSchema = z.object({ ...goal, period: z.enum(['daily', 'weekly']).meta(m('Period', 'Period')) });
export type Mission = z.infer<typeof MissionSchema>;
export const AchievementSchema = z.object(goal);
export type Achievement = z.infer<typeof AchievementSchema>;

export const GroupChallengeSchema = z.object({
  enabled: z.boolean().meta(m('Grupni izazov uključen', 'Group challenge enabled')),
  name: LocalizedTextSchema,
  metric: MetricSchema.meta(m('Šta grupa skuplja', 'Metric')),
  param: z.number().int().min(0).max(10_000_000).optional().meta(m('Prag (niz / bodovi)', 'Threshold (streak / score)')),
  gameId: z.enum(['peaks', 'spinyamb', 'freecell', 'kockice', 'spider']).optional().meta(m('Samo za igru', 'Game only')),
  target: z.number().int().min(1).max(10_000_000).meta(m('Cilj grupe', 'Group target', { unit: 'count' })),
  minContribution: z
    .number()
    .int()
    .min(0)
    .max(1_000_000)
    .meta(m('Najmanji doprinos za nagradu', 'Minimum contribution for the chest', { unit: 'count' })),
  reward,
});
export type GroupChallenge = z.infer<typeof GroupChallengeSchema>;

export const MissionRulesSchema = z.object({
  missions: z.array(MissionSchema).max(30).meta(m('Misije', 'Missions')),
  achievements: z.array(AchievementSchema).max(100).meta(m('Dostignuća', 'Achievements')),
  groupChallenge: GroupChallengeSchema.meta(m('Grupni izazov sedmice', 'Weekly group challenge')),
});
export type MissionRules = z.infer<typeof MissionRulesSchema>;

const t = (bs: string, en: string) => ({ bs, en });
export const DEFAULT_MISSION_RULES: MissionRules = {
  missions: [
    { id: 'd-play3', period: 'daily', name: t('Odigraj 3 partije', 'Play 3 games'), metric: 'gamesPlayed', target: 3, reward: { coins: 30, xp: 15, hints: 1 }, enabled: true },
    { id: 'd-clear1', period: 'daily', name: t('Očisti sto u Peaksu', 'Clear the table in Peaks'), metric: 'peaksCleared', target: 1, reward: { coins: 40, xp: 20 }, enabled: true },
    { id: 'd-goals3', period: 'daily', name: t('Dostigni 3 cilja runde u Spin Yambu', 'Reach 3 round goals in Spin Yamb'), metric: 'spinGoals', target: 3, reward: { coins: 40, xp: 20 }, enabled: true },
    { id: 'w-streak8', period: 'weekly', name: t('Niz od 8+ karata, 5 puta', 'Streak of 8+ cards, 5 times'), metric: 'peaksStreak', param: 8, target: 5, reward: { coins: 150, xp: 60 }, enabled: true },
    { id: 'w-yamb3', period: 'weekly', name: t('Upiši Jamb 3 puta', 'Score a Yamb 3 times'), metric: 'spinYamb', target: 3, reward: { coins: 150, xp: 60 }, enabled: true },
    { id: 'w-stars15', period: 'weekly', name: t('Osvoji 15 zvjezdica u kampanjama', 'Earn 15 campaign stars'), metric: 'campaignStars', target: 15, reward: { coins: 150, xp: 60, hints: 1 }, enabled: true },
    { id: 'w-race3', period: 'weekly', name: t('Pobijedi u 3 online utrke', 'Win 3 online races'), metric: 'raceWins', target: 3, reward: { coins: 200, xp: 80 }, enabled: true },
  ],
  achievements: [
    { id: 'a-games10', name: t('Početnik: 10 partija', 'Rookie: 10 games'), metric: 'gamesPlayed', target: 10, reward: { coins: 100, xp: 50, hints: 2 }, enabled: true },
    { id: 'a-games100', name: t('Veteran: 100 partija', 'Veteran: 100 games'), metric: 'gamesPlayed', target: 100, reward: { coins: 500, xp: 200 }, enabled: true },
    { id: 'a-clear25', name: t('Čistač: 25 očišćenih stolova', 'Sweeper: 25 cleared tables'), metric: 'peaksCleared', target: 25, reward: { coins: 300, xp: 120 }, enabled: true },
    { id: 'a-yamb1st', name: t('Jamb u prvoj vrtnji', 'Yamb on the first roll'), metric: 'spinYambFirstRoll', target: 1, reward: { coins: 250, xp: 100 }, enabled: true },
    { id: 'a-race10', name: t('Šampion: 10 pobjeda u utrci', 'Champion: 10 race wins'), metric: 'raceWins', target: 10, reward: { coins: 400, xp: 150 }, enabled: true },
    { id: 'a-stars9', name: t('Zvjezdani: 9 zvjezdica u kampanji', 'Starry: 9 campaign stars'), metric: 'campaignStars', target: 9, reward: { coins: 300, xp: 100, hints: 3 }, enabled: true },
    { id: 'a-chapter1', name: t('Prvo poglavlje', 'First chapter'), metric: 'campaignChapters', target: 1, reward: { coins: 100, xp: 50, hints: 2 }, enabled: true },
    { id: 'a-chapters5', name: t('Putnik: 5 poglavlja', 'Traveller: 5 chapters'), metric: 'campaignChapters', target: 5, reward: { coins: 400, xp: 150, hints: 3 }, enabled: true },
    { id: 'a-perfect10', name: t('Savršenstvo: 10 nivoa sa 3★', 'Perfection: 10 levels with 3★'), metric: 'campaignPerfect', target: 10, reward: { coins: 300, xp: 120, hints: 2 }, enabled: true },
  ],
  groupChallenge: {
    enabled: true,
    name: t('Grupa zajedno: 20 očišćenih stolova', 'Group together: 20 cleared tables'),
    metric: 'peaksCleared',
    target: 20,
    minContribution: 2,
    reward: { coins: 200, xp: 80 },
  },
};

/** Ključ perioda (UTC): dan "2026-11-25", sedmica "2026-W48" (ISO). */
export function periodKey(period: 'daily' | 'weekly' | 'all', now = new Date()): string {
  if (period === 'all') return 'all';
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  if (period === 'daily') return d.toISOString().slice(0, 10);
  const day = (d.getUTCDay() + 6) % 7; // ponedjeljak = 0
  d.setUTCDate(d.getUTCDate() - day + 3); // četvrtak iste sedmice određuje ISO godinu
  const jan1 = Date.UTC(d.getUTCFullYear(), 0, 1);
  const week = 1 + Math.floor((d.getTime() - jan1) / 86_400_000 / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}
