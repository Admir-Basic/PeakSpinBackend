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
  'solved', //           FreeCell / Spider: riješena partija (sa gameId samo ta igra)
  'kockiceTarget', //    Kockice: dostignut cilj
  'blocksLines', //      Blokovi: obrisani redovi (PLAN A16 faza 5)
  'blockfitLines', //    Slagalica: očišćene linije (PLAN A17 faza 3)
  'blockfitCombo', //    Slagalica: partije sa nizom (combo) ≥ param
  'blockfitPerfect', //  Slagalica: prazne table (sve očišćeno)
  'ludoWins', //         Ne ljuti se: pobjede (solo protiv botova i online; PLAN A16.8 faza 5)
  'ludoCaptures', //     Ne ljuti se: pojedene tuđe figure
  'hexaLines', //        Saće: očišćeni redovi (PLAN A18.2)
  'hexaCombo', //        Saće: partije sa nizom ≥ param
  'hexaPerfect', //      Saće: prazne table
  'fiveWins', //         Pet u nizu: pobjede (solo protiv botova i online; PLAN A18.3)
  'tictacWins', //       Iks-oks: pobjede (solo protiv bota i online; PLAN A18.4)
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
  gameId: z.enum(['peaks', 'spinyamb', 'freecell', 'kockice', 'spider', 'blocks', 'blockfit', 'ludo', 'hexa', 'five', 'tictac']).optional().meta(m('Samo za igru', 'Game only')),
  target: z.number().int().min(1).max(1_000_000).meta(m('Cilj', 'Target', { unit: 'count' })),
  reward,
  enabled: z.boolean().meta(m('Uključeno', 'Enabled')),
};

export const MissionSchema = z.object({ ...goal, period: z.enum(['daily', 'weekly']).meta(m('Period', 'Period')) });
export type Mission = z.infer<typeof MissionSchema>;
/**
 * Medalje (2026-11-30): svako dostignuće je medalja jedne težine (grupe na ekranu medalja) sa ikonom.
 * Igrač bira koju medalju prikazuje (pored imena u sobi i na početnom ekranu); bez izbora ide najbolja.
 */
export const MEDAL_TIERS = ['bronze', 'silver', 'gold', 'platinum'] as const;
export const MedalTierSchema = z.enum(MEDAL_TIERS);
export type MedalTier = z.infer<typeof MedalTierSchema>;
/** veće = teže (redoslijed grupa i "najbolja" medalja) */
export const medalTierRank = (t: MedalTier) => MEDAL_TIERS.indexOf(t);

export const AchievementSchema = z.object({
  ...goal,
  /** dodano poslije (medalje): stara pravila dobiju bronzu i 🏅 */
  tier: MedalTierSchema.default('bronze').meta(m('Težina medalje', 'Medal tier')),
  icon: z.string().min(1).max(8).default('🏅').meta(m('Ikona medalje (emoji)', 'Medal icon (emoji)')),
});
export type Achievement = z.infer<typeof AchievementSchema>;

export const GroupChallengeSchema = z.object({
  enabled: z.boolean().meta(m('Grupni izazov uključen', 'Group challenge enabled')),
  name: LocalizedTextSchema,
  metric: MetricSchema.meta(m('Šta grupa skuplja', 'Metric')),
  param: z.number().int().min(0).max(10_000_000).optional().meta(m('Prag (niz / bodovi)', 'Threshold (streak / score)')),
  gameId: z.enum(['peaks', 'spinyamb', 'freecell', 'kockice', 'spider', 'blocks', 'blockfit', 'ludo', 'hexa', 'five', 'tictac']).optional().meta(m('Samo za igru', 'Game only')),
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
  achievements: z.array(AchievementSchema).max(200).meta(m('Dostignuća', 'Achievements')),
  groupChallenge: GroupChallengeSchema.meta(m('Grupni izazov sedmice', 'Weekly group challenge')),
});
export type MissionRules = z.infer<typeof MissionRulesSchema>;

const t = (bs: string, en: string) => ({ bs, en });
export const DEFAULT_MISSION_RULES: MissionRules = {
  missions: [
    { id: 'd-play3', period: 'daily', name: t('Odigraj 3 partije', 'Play 3 games'), metric: 'gamesPlayed', target: 3, reward: { coins: 30, xp: 15, hints: 1 }, enabled: true },
    { id: 'd-clear1', period: 'daily', name: t('Očisti sto u igri Solitaire', 'Clear the table in Solitaire'), metric: 'peaksCleared', target: 1, reward: { coins: 40, xp: 20 }, enabled: true },
    { id: 'd-goals3', period: 'daily', name: t('Dostigni 3 cilja runde u igri Pickup', 'Reach 3 round goals in Pickup'), metric: 'spinGoals', target: 3, reward: { coins: 40, xp: 20 }, enabled: true },
    { id: 'w-streak8', period: 'weekly', name: t('Niz od 8+ karata, 5 puta', 'Streak of 8+ cards, 5 times'), metric: 'peaksStreak', param: 8, target: 5, reward: { coins: 150, xp: 60 }, enabled: true },
    { id: 'w-yamb3', period: 'weekly', name: t('Upiši Jamb 3 puta', 'Score a Yamb 3 times'), metric: 'spinYamb', target: 3, reward: { coins: 150, xp: 60 }, enabled: true },
    { id: 'w-stars15', period: 'weekly', name: t('Osvoji 15 zvjezdica u kampanjama', 'Earn 15 campaign stars'), metric: 'campaignStars', target: 15, reward: { coins: 150, xp: 60, hints: 1 }, enabled: true },
    { id: 'w-lines40', period: 'weekly', name: t('Obriši 40 redova u Blokovima', 'Clear 40 lines in Blocks'), metric: 'blocksLines', target: 40, reward: { coins: 150, xp: 60 }, enabled: true },
    { id: 'w-bf60', period: 'weekly', name: t('Očisti 60 linija u Slagalici', 'Clear 60 lines in Block Fit'), metric: 'blockfitLines', target: 60, reward: { coins: 150, xp: 60 }, enabled: true },
    { id: 'd-ludo1', period: 'daily', name: t('Pobijedi u igri Ne ljuti se', 'Win a game of Don\'t Get Mad'), metric: 'ludoWins', target: 1, reward: { coins: 40, xp: 20 }, enabled: true },
    { id: 'w-ludocap15', period: 'weekly', name: t('Pojedi 15 figura u igri Ne ljuti se', 'Capture 15 pawns in Don\'t Get Mad'), metric: 'ludoCaptures', target: 15, reward: { coins: 150, xp: 60 }, enabled: true },
    { id: 'd-five1', period: 'daily', name: t('Pobijedi u igri Pet u nizu', 'Win a game of Five in a Row'), metric: 'fiveWins', target: 1, reward: { coins: 40, xp: 20 }, enabled: true },
    { id: 'd-tictac2', period: 'daily', name: t('Pobijedi dvaput u Iks-oksu', 'Win two Tic-Tac-Toe games'), metric: 'tictacWins', target: 2, reward: { coins: 40, xp: 20 }, enabled: true },
    { id: 'w-hx60', period: 'weekly', name: t('Očisti 60 redova u Saću', 'Clear 60 lines in Honeycomb'), metric: 'hexaLines', target: 60, reward: { coins: 150, xp: 60 }, enabled: true },
    { id: 'w-race3', period: 'weekly', name: t('Pobijedi u 3 online utrke', 'Win 3 online races'), metric: 'raceWins', target: 3, reward: { coins: 200, xp: 80 }, enabled: true },
  ],
  achievements: [
    // bronza: prvi koraci
    { id: 'a-games10', tier: 'bronze', icon: '🎮', name: t('Početnik: 10 partija', 'Rookie: 10 games'), metric: 'gamesPlayed', target: 10, reward: { coins: 100, xp: 50, hints: 2 }, enabled: true },
    { id: 'a-clear5', tier: 'bronze', icon: '🧹', name: t('Prvi stolovi: 5 očišćenih', 'First tables: 5 cleared'), metric: 'peaksCleared', target: 5, reward: { coins: 80, xp: 40 }, enabled: true },
    { id: 'a-streak8', tier: 'bronze', icon: '🃏', name: t('Niz od 8+ karata', 'Streak of 8+ cards'), metric: 'peaksStreak', param: 8, target: 1, reward: { coins: 80, xp: 40 }, enabled: true },
    { id: 'a-goals10', tier: 'bronze', icon: '🎯', name: t('Nišandžija: 10 ciljeva runde', 'Marksman: 10 round goals'), metric: 'spinGoals', target: 10, reward: { coins: 80, xp: 40 }, enabled: true },
    { id: 'a-race1', tier: 'bronze', icon: '🏁', name: t('Prva pobjeda u utrci', 'First race win'), metric: 'raceWins', target: 1, reward: { coins: 100, xp: 50 }, enabled: true },
    { id: 'a-chapter1', tier: 'bronze', icon: '📖', name: t('Prvo poglavlje', 'First chapter'), metric: 'campaignChapters', target: 1, reward: { coins: 100, xp: 50, hints: 2 }, enabled: true },
    { id: 'a-stars9', tier: 'bronze', icon: '⭐', name: t('Zvjezdani: 9 zvjezdica u kampanji', 'Starry: 9 campaign stars'), metric: 'campaignStars', target: 9, reward: { coins: 300, xp: 100, hints: 3 }, enabled: true },
    { id: 'a-perfect3', tier: 'bronze', icon: '💫', name: t('Bez greške: 3 nivoa sa 3★', 'Flawless: 3 levels with 3★'), metric: 'campaignPerfect', target: 3, reward: { coins: 120, xp: 60, hints: 1 }, enabled: true },
    { id: 'a-fc1', tier: 'bronze', icon: '🗂️', name: t('Prvi FreeCell riješen', 'First FreeCell solved'), metric: 'solved', gameId: 'freecell', target: 1, reward: { coins: 100, xp: 50 }, enabled: true },
    { id: 'a-sp1', tier: 'bronze', icon: '🕸️', name: t('Prvi Spider riješen', 'First Spider solved'), metric: 'solved', gameId: 'spider', target: 1, reward: { coins: 120, xp: 60 }, enabled: true },
    { id: 'a-bl50', tier: 'bronze', icon: '🧱', name: t('Zidar: 50 redova u Blokovima', 'Bricklayer: 50 lines in Blocks'), metric: 'blocksLines', target: 50, reward: { coins: 100, xp: 50 }, enabled: true },
    { id: 'a-bf100', tier: 'bronze', icon: '🧩', name: t('Slagač: 100 linija u Slagalici', 'Fitter: 100 lines in Block Fit'), metric: 'blockfitLines', target: 100, reward: { coins: 100, xp: 50 }, enabled: true },
    { id: 'a-bfcombo5', tier: 'bronze', icon: '🔗', name: t('Lančanik: niz ×5 u Slagalici', 'Chain maker: ×5 combo in Block Fit'), metric: 'blockfitCombo', param: 5, target: 1, reward: { coins: 100, xp: 50 }, enabled: true },
    { id: 'a-hx100', tier: 'bronze', icon: '🐝', name: t('Vrijedna pčela: 100 redova u Saću', 'Busy bee: 100 lines in Honeycomb'), metric: 'hexaLines', target: 100, reward: { coins: 100, xp: 50 }, enabled: true },
    { id: 'a-tictac1', tier: 'bronze', icon: '❌', name: t('Prvi potez kredom: pobjeda u Iks-oksu', 'First chalk mark: a Tic-Tac-Toe win'), metric: 'tictacWins', target: 1, reward: { coins: 100, xp: 50 }, enabled: true },
    { id: 'a-five1', tier: 'bronze', icon: '🔵', name: t('Prvi niz: pobjeda u igri Pet u nizu', 'First line: a Five in a Row win'), metric: 'fiveWins', target: 1, reward: { coins: 100, xp: 50 }, enabled: true },
    { id: 'a-hxcombo5', tier: 'bronze', icon: '🍯', name: t('Medeni niz: niz ×5 u Saću', 'Honey chain: ×5 combo in Honeycomb'), metric: 'hexaCombo', param: 5, target: 1, reward: { coins: 100, xp: 50 }, enabled: true },
    { id: 'a-ludo1', tier: 'bronze', icon: '♟️', name: t('Prva pobjeda u igri Ne ljuti se', 'First Don\'t Get Mad win'), metric: 'ludoWins', target: 1, reward: { coins: 100, xp: 50 }, enabled: true },
    { id: 'a-ludocap20', tier: 'bronze', icon: '💥', name: t('Lovac: 20 pojedenih figura', 'Hunter: 20 pawns captured'), metric: 'ludoCaptures', target: 20, reward: { coins: 100, xp: 50 }, enabled: true },
    { id: 'a-kk10', tier: 'bronze', icon: '🎲', name: t('Bacač: 10 ciljeva u Kockicama', 'Roller: 10 Kockice targets'), metric: 'kockiceTarget', target: 10, reward: { coins: 100, xp: 50 }, enabled: true },
    // srebro: redovan igrač
    { id: 'a-games100', tier: 'silver', icon: '🎖️', name: t('Veteran: 100 partija', 'Veteran: 100 games'), metric: 'gamesPlayed', target: 100, reward: { coins: 500, xp: 200 }, enabled: true },
    { id: 'a-clear25', tier: 'silver', icon: '🧽', name: t('Čistač: 25 očišćenih stolova', 'Sweeper: 25 cleared tables'), metric: 'peaksCleared', target: 25, reward: { coins: 300, xp: 120 }, enabled: true },
    { id: 'a-streak12', tier: 'silver', icon: '🔥', name: t('Vatreni niz: 12+ karata', 'Hot streak: 12+ cards'), metric: 'peaksStreak', param: 12, target: 1, reward: { coins: 300, xp: 120 }, enabled: true },
    { id: 'a-yamb5', tier: 'silver', icon: '🐉', name: t('Krotitelj zmaja: 5 Jambova', 'Dragon tamer: 5 Yambs'), metric: 'spinYamb', target: 5, reward: { coins: 300, xp: 120 }, enabled: true },
    { id: 'a-goals100', tier: 'silver', icon: '🧭', name: t('Putokaz: 100 ciljeva runde', 'Signpost: 100 round goals'), metric: 'spinGoals', target: 100, reward: { coins: 400, xp: 150 }, enabled: true },
    { id: 'a-race10', tier: 'silver', icon: '🏆', name: t('Šampion: 10 pobjeda u utrci', 'Champion: 10 race wins'), metric: 'raceWins', target: 10, reward: { coins: 400, xp: 150 }, enabled: true },
    { id: 'a-chapters3', tier: 'silver', icon: '📚', name: t('Čitač mapa: 3 poglavlja', 'Map reader: 3 chapters'), metric: 'campaignChapters', target: 3, reward: { coins: 250, xp: 100, hints: 2 }, enabled: true },
    { id: 'a-stars40', tier: 'silver', icon: '🌠', name: t('Zvjezdana staza: 40 zvjezdica', 'Star trail: 40 stars'), metric: 'campaignStars', target: 40, reward: { coins: 400, xp: 150, hints: 3 }, enabled: true },
    { id: 'a-fc25', tier: 'silver', icon: '🗃️', name: t('Mornar: 25 riješenih FreeCella', 'Sailor: 25 FreeCells solved'), metric: 'solved', gameId: 'freecell', target: 25, reward: { coins: 500, xp: 200 }, enabled: true },
    { id: 'a-bl500', tier: 'silver', icon: '🏗️', name: t('Graditelj: 500 redova', 'Builder: 500 lines'), metric: 'blocksLines', target: 500, reward: { coins: 400, xp: 150 }, enabled: true },
    { id: 'a-bf1000', tier: 'silver', icon: '🟧', name: t('Majstor slaganja: 1.000 linija', 'Fit master: 1,000 lines'), metric: 'blockfitLines', target: 1000, reward: { coins: 400, xp: 150 }, enabled: true },
    { id: 'a-bfclean1', tier: 'silver', icon: '🫧', name: t('Čista tabla: sve očišćeno u Slagalici', 'Clean board: everything cleared in Block Fit'), metric: 'blockfitPerfect', target: 1, reward: { coins: 300, xp: 120 }, enabled: true },
    { id: 'a-hx1000', tier: 'silver', icon: '🌼', name: t('Graditeljka saća: 1.000 redova', 'Comb builder: 1,000 lines'), metric: 'hexaLines', target: 1000, reward: { coins: 400, xp: 150 }, enabled: true },
    { id: 'a-tictac25', tier: 'silver', icon: '⭕', name: t('Školski prvak: 25 pobjeda u Iks-oksu', 'School champion: 25 Tic-Tac-Toe wins'), metric: 'tictacWins', target: 25, reward: { coins: 400, xp: 150 }, enabled: true },
    { id: 'a-tictacult', tier: 'silver', icon: '🧩', name: t('Tabla u tabli: pobjeda protiv teškog bota', 'Board in Board: beat the hard bot'), metric: 'score', gameId: 'tictac', param: 30, target: 1, reward: { coins: 300, xp: 120 }, enabled: true },
    { id: 'a-five25', tier: 'silver', icon: '🪨', name: t('Majstor kamenčića: 25 pobjeda u igri Pet u nizu', 'Pebble master: 25 Five in a Row wins'), metric: 'fiveWins', target: 25, reward: { coins: 400, xp: 150 }, enabled: true },
    { id: 'a-fivehard', tier: 'silver', icon: '🧠', name: t('Pametniji od bota: pobjeda protiv teškog bota u igri Pet u nizu', 'Smarter than the bot: beat the hard bot in Five in a Row'), metric: 'score', gameId: 'five', param: 15, target: 1, reward: { coins: 300, xp: 120 }, enabled: true },
    { id: 'a-hxclean1', tier: 'silver', icon: '🫙', name: t('Prazno saće: sve očišćeno u Saću', 'Empty comb: everything cleared in Honeycomb'), metric: 'hexaPerfect', target: 1, reward: { coins: 300, xp: 120 }, enabled: true },
    { id: 'a-ludo25', tier: 'silver', icon: '🏠', name: t('Uvijek kući: 25 pobjeda u igri Ne ljuti se', 'Always home: 25 Don\'t Get Mad wins'), metric: 'ludoWins', target: 25, reward: { coins: 400, xp: 150 }, enabled: true },
    { id: 'a-ludo45', tier: 'silver', icon: '😤', name: t('Bez milosti: pobjeda protiv tri teška protivnika', 'No mercy: beat three hard opponents'), metric: 'score', gameId: 'ludo', param: 45, target: 1, reward: { coins: 400, xp: 150 }, enabled: true },
    { id: 'a-kk50', tier: 'silver', icon: '🎳', name: t('Majstor kocki: 50 ciljeva', 'Dice master: 50 targets'), metric: 'kockiceTarget', target: 50, reward: { coins: 400, xp: 150 }, enabled: true },
    // zlato: posvećen igrač
    { id: 'a-yamb1st', tier: 'gold', icon: '✨', name: t('Jamb u prvoj vrtnji', 'Yamb on the first roll'), metric: 'spinYambFirstRoll', target: 1, reward: { coins: 250, xp: 100 }, enabled: true },
    { id: 'a-chapters5', tier: 'gold', icon: '🗺️', name: t('Putnik: 5 poglavlja', 'Traveller: 5 chapters'), metric: 'campaignChapters', target: 5, reward: { coins: 400, xp: 150, hints: 3 }, enabled: true },
    { id: 'a-perfect10', tier: 'gold', icon: '💎', name: t('Savršenstvo: 10 nivoa sa 3★', 'Perfection: 10 levels with 3★'), metric: 'campaignPerfect', target: 10, reward: { coins: 300, xp: 120, hints: 2 }, enabled: true },
    { id: 'a-stars120', tier: 'gold', icon: '🌌', name: t('Sazviježđe: 120 zvjezdica', 'Constellation: 120 stars'), metric: 'campaignStars', target: 120, reward: { coins: 1200, xp: 400, hints: 5 }, enabled: true },
    { id: 'a-clear100', tier: 'gold', icon: '🏔️', name: t('Gorski vodič: 100 stolova', 'Mountain guide: 100 tables'), metric: 'peaksCleared', target: 100, reward: { coins: 1200, xp: 400 }, enabled: true },
    { id: 'a-streak18', tier: 'gold', icon: '☄️', name: t('Kometa: niz od 18+ karata', 'Comet: 18+ card streak'), metric: 'peaksStreak', param: 18, target: 1, reward: { coins: 800, xp: 300 }, enabled: true },
    { id: 'a-goals500', tier: 'gold', icon: '🎈', name: t('Balonom do neba: 500 ciljeva', 'Balloon to the sky: 500 goals'), metric: 'spinGoals', target: 500, reward: { coins: 1500, xp: 500 }, enabled: true },
    { id: 'a-yamb25', tier: 'gold', icon: '🐲', name: t('Zmajski jahač: 25 Jambova', 'Dragon rider: 25 Yambs'), metric: 'spinYamb', target: 25, reward: { coins: 1200, xp: 400 }, enabled: true },
    { id: 'a-bl2000', tier: 'gold', icon: '🗼', name: t('Toranj do oblaka: 2.000 redova', 'Tower to the clouds: 2,000 lines'), metric: 'blocksLines', target: 2000, reward: { coins: 1500, xp: 500 }, enabled: true },
    { id: 'a-bf4000', tier: 'gold', icon: '🏆', name: t('Tabla bez mrlje: 4.000 linija', 'Spotless board: 4,000 lines'), metric: 'blockfitLines', target: 4000, reward: { coins: 1500, xp: 500 }, enabled: true },
    { id: 'a-bfcombo10', tier: 'gold', icon: '⛓️', name: t('Neprekinut lanac: niz ×10', 'Unbroken chain: ×10 combo'), metric: 'blockfitCombo', param: 10, target: 1, reward: { coins: 800, xp: 300 }, enabled: true },
    { id: 'a-bfclean10', tier: 'gold', icon: '✨', name: t('Uredna radionica: 10 čistih tabli', 'Tidy workshop: 10 clean boards'), metric: 'blockfitPerfect', target: 10, reward: { coins: 1200, xp: 400 }, enabled: true },
    { id: 'a-tictac100', tier: 'gold', icon: '🎓', name: t('Profesor krede: 100 pobjeda u Iks-oksu', 'Professor of chalk: 100 Tic-Tac-Toe wins'), metric: 'tictacWins', target: 100, reward: { coins: 1500, xp: 500 }, enabled: true },
    { id: 'a-five100', tier: 'gold', icon: '🏆', name: t('Velemajstor: 100 pobjeda u igri Pet u nizu', 'Grandmaster: 100 Five in a Row wins'), metric: 'fiveWins', target: 100, reward: { coins: 1500, xp: 500 }, enabled: true },
    { id: 'a-hx4000', tier: 'gold', icon: '👑', name: t('Matica: 4.000 redova u Saću', 'Queen bee: 4,000 lines in Honeycomb'), metric: 'hexaLines', target: 4000, reward: { coins: 1500, xp: 500 }, enabled: true },
    { id: 'a-ludo100', tier: 'gold', icon: '🎩', name: t('Kralj table: 100 pobjeda u igri Ne ljuti se', 'King of the board: 100 Don\'t Get Mad wins'), metric: 'ludoWins', target: 100, reward: { coins: 1500, xp: 500 }, enabled: true },
    { id: 'a-ludocap250', tier: 'gold', icon: '🦖', name: t('Proždrljivac: 250 pojedenih figura', 'Devourer: 250 pawns captured'), metric: 'ludoCaptures', target: 250, reward: { coins: 1200, xp: 400 }, enabled: true },
    { id: 'a-sp25', tier: 'gold', icon: '🕷️', name: t('Paukova mreža: 25 Spidera', 'Spider\'s web: 25 Spiders'), metric: 'solved', gameId: 'spider', target: 25, reward: { coins: 1500, xp: 500 }, enabled: true },
    { id: 'a-games500', tier: 'gold', icon: '⛰️', name: t('Planinar: 500 partija', 'Mountaineer: 500 games'), metric: 'gamesPlayed', target: 500, reward: { coins: 1500, xp: 500, hints: 5 }, enabled: true },
    { id: 'a-race50', tier: 'gold', icon: '🥇', name: t('Neuhvatljivi: 50 pobjeda u utrci', 'Untouchable: 50 race wins'), metric: 'raceWins', target: 50, reward: { coins: 1500, xp: 500 }, enabled: true },
    // platina: legenda
    { id: 'a-games1000', tier: 'platinum', icon: '👑', name: t('Legenda: 1.000 partija', 'Legend: 1,000 games'), metric: 'gamesPlayed', target: 1000, reward: { coins: 3000, xp: 1000, hints: 10 }, enabled: true },
    { id: 'a-perfect50', tier: 'platinum', icon: '💠', name: t('Majstor: 50 nivoa sa 3★', 'Master: 50 levels with 3★'), metric: 'campaignPerfect', target: 50, reward: { coins: 3000, xp: 1000, hints: 10 }, enabled: true },
    { id: 'a-stars300', tier: 'platinum', icon: '🌞', name: t('Sunce kampanje: 300 zvjezdica', 'Campaign sun: 300 stars'), metric: 'campaignStars', target: 300, reward: { coins: 3000, xp: 1000, hints: 10 }, enabled: true },
    { id: 'a-chapters12', tier: 'platinum', icon: '🏛️', name: t('Istraživač: 12 poglavlja', 'Explorer: 12 chapters'), metric: 'campaignChapters', target: 12, reward: { coins: 2500, xp: 900, hints: 8 }, enabled: true },
    { id: 'a-clear300', tier: 'platinum', icon: '🗻', name: t('Krov svijeta: 300 stolova', 'Roof of the world: 300 tables'), metric: 'peaksCleared', target: 300, reward: { coins: 3000, xp: 1000 }, enabled: true },
    { id: 'a-race100', tier: 'platinum', icon: '🌟', name: t('Kralj utrke: 100 pobjeda', 'Race king: 100 wins'), metric: 'raceWins', target: 100, reward: { coins: 3000, xp: 1000 }, enabled: true },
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
