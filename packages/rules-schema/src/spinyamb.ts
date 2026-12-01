import { z } from 'zod';
import { LocalizedTextSchema, m } from './meta';
import { GameBoostersSchema, RoomRulesSchema, ruleSetSchema } from './common';

export const SymbolIdSchema = z.string().regex(/^[a-z0-9_]+$/);
export type SymbolId = z.infer<typeof SymbolIdSchema>;

/** Rezervisan id za wild simbol (samo eventi). */
export const WILD_SYMBOL_ID = 'wild';

export const ReelSymbolSchema = z.object({
  id: SymbolIdSchema,
  name: LocalizedTextSchema,
  /** ključ asseta u aplikaciji (sprite/skin) */
  asset: z.string().min(1),
  /** relativna težina; jednake težine = uniformno */
  weight: z.number().positive(),
});
export type ReelSymbol = z.infer<typeof ReelSymbolSchema>;

const comboBase = {
  id: z.string().regex(/^[a-z0-9_]+$/),
  name: LocalizedTextSchema,
  points: z.number().int().min(0).max(10_000_000).meta(m('Bodovi', 'Points', { unit: 'pts' })),
  enabled: z.boolean(),
};

/**
 * Kombinacije. Svaka se može upisati jednom po rundi.
 * - ofAKind: najmanje `count` istih simbola; sa symbolId samo za taj simbol (npr. "tri ista 🤑")
 * - fullHouse: 3 ista + 2 ista (za 5 rolni; općenito: grupe 3 i 2)
 * - allDifferent: sve rolne različite (kenta)
 * - chance: uvijek dostupno (džoker/šansa)
 */
export const CombinationSchema = z.discriminatedUnion('type', [
  z.object({ ...comboBase, type: z.literal('ofAKind'), count: z.number().int().min(2).max(7), symbolId: SymbolIdSchema.optional() }),
  z.object({ ...comboBase, type: z.literal('fullHouse') }),
  z.object({ ...comboBase, type: z.literal('allDifferent') }),
  z.object({ ...comboBase, type: z.literal('chance') }),
]);
export type Combination = z.infer<typeof CombinationSchema>;

export const SpinYambRulesSchema = z
  .object({
    reels: z.object({
      count: z.number().int().min(3).max(7).meta(m('Broj rolni', 'Reel count', { unit: 'reels', lockedInRanked: true })),
      symbols: z.array(ReelSymbolSchema).min(2).max(12),
      wild: z.object({
        enabled: z.boolean().meta(m('Wild simbol (eventi)', 'Wild symbol (events)', { lockedInRanked: true })),
        weight: z.number().min(0).meta(m('Težina wild simbola', 'Wild weight')),
        asset: z.string().min(1),
      }),
    }),

    rolls: z.object({
      maxRolls: z.number().int().min(1).max(5).meta(m('Max. vrtnji po potezu', 'Max rolls per turn', { lockedInRanked: true })),
      /** umanjenje u % kad se upiše poslije 1., 2., 3. … vrtnje; dužina = maxRolls */
      penaltyPercentByRoll: z.array(z.number().int().min(0).max(100)).meta(m('Umanjenje po vrtnji', 'Penalty by roll', { unit: '%' })),
    }),

    hold: z.object({
      enabled: z.boolean().meta(m('Zadržavanje dozvoljeno', 'Hold enabled')),
      maxHeldReels: z.number().int().min(1).max(7).meta(m('Max. zadržanih rolni', 'Max held reels', { unit: 'reels' })),
      lockAfterTurns: z
        .number()
        .int()
        .min(0)
        .max(20)
        .meta(
          m('Zaključaj hold poslije N poteza', 'Lock hold after N turns', {
            unit: 'count',
            helpBs: '0 = isključeno. Poslije N poteza zaredom sa holdom, sljedeći potez je bez holda.',
            helpEn: '0 = off. After N consecutive turns using hold, the next turn has no hold.',
          }),
        ),
    }),

    combinations: z.array(CombinationSchema).min(1).max(30),

    rounds: z.object({
      count: z.number().int().min(1).max(20).meta(m('Broj rundi', 'Rounds', { unit: 'count', lockedInRanked: true })),
      goalBase: z.number().int().min(0).meta(m('Osnovni cilj runde', 'Base round goal', { unit: 'pts' })),
      /** povećanje cilja u % po rundi; dužina = count */
      goalIncreasePercent: z.array(z.number().int().min(0).max(10_000)).meta(m('Povećanje cilja po rundi', 'Goal increase per round', { unit: '%' })),
      failEndsGame: z.boolean().meta(m('Propuštena runda završava igru', 'Failed round ends game')),
      goalEndsRound: z.boolean().meta(m('Dostignut cilj završava rundu', 'Reaching goal ends round')),
      noOptionsEndsRound: z.boolean().meta(m('Nema opcija = kraj runde', 'No options ends round')),
      allGoalsBonusEnabled: z.boolean().meta(m('Bonus za sve ciljeve', 'All-goals bonus enabled')),
      allGoalsBonus: z.number().int().min(0).meta(m('Bonus za sve ciljeve', 'All-goals bonus', { unit: 'pts' })),
    }),

    /** Jedan tajmer za cijelu rundu. */
    timer: z.object({
      roundSec: z.number().int().min(5).max(600).meta(m('Trajanje runde', 'Round time', { unit: 's', lockedInRanked: true })),
      startsOn: z.enum(['firstSpin', 'roundStart']).meta(
        m('Tajmer kreće na', 'Timer starts on', {
          lockedInRanked: true,
          helpBs: 'firstSpin: kad igrač prvi put zavrti (solo). roundStart: kad runda počne (obavezno za multiplayer, da svi imaju isto vrijeme).',
          helpEn: 'firstSpin: on the first spin (solo). roundStart: when the round starts (required for multiplayer).',
        }),
      ),
      timeBonusPerSecond: z.number().int().min(0).meta(m('Bonus po preostaloj sekundi', 'Bonus per remaining second', { unit: 'pts' })),
    }),

    /** Multiplayer: svi igraju istovremeno, runde počinju u isto vrijeme, između rundi se čeka. */
    sync: z.object({
      countdownSec: z.number().int().min(0).max(10).meta(m('Odbrojavanje prije runde', 'Countdown before round', { unit: 's' })),
      intermissionSec: z.number().int().min(0).max(120).meta(
        m('Pauza između rundi', 'Intermission', {
          unit: 's',
          helpBs: 'Najduže čekanje sa tabelom poretka prije sljedeće runde.',
          helpEn: 'Maximum wait with standings before the next round.',
        }),
      ),
      startWhenAllReady: z.boolean().meta(m('Kreni ranije kad su svi spremni', 'Start early when all ready')),
      placementPointsEnabled: z.boolean().meta(
        m('Bodovi za plasman u rundi', 'Round placement points', {
          helpBs: 'Uključeno: pobjednik je zbir bodova za plasman po rundama. Isključeno: zbir bodova igre.',
          helpEn: 'On: winner by sum of per-round placement points. Off: by total score.',
        }),
      ),
      /** bodovi za 1., 2., 3. … mjesto u rundi (dužina = room.maxPlayers) */
      placementPoints: z.array(z.number().int().min(0).max(100)).meta(m('Bodovi po mjestu', 'Points per place', { unit: 'pts' })),
      /** dodano poslije (PLAN A5.8): default za stara pravila */
      elimination: z
        .boolean()
        .default(false)
        .meta(
          m('Eliminacija', 'Elimination', {
            helpBs: 'Poslije svake runde ispada igrač sa najmanje bodova (kod istog rezultata svi takvi, osim ako bi ispali svi). Zadnji preostali igra do kraja.',
            helpEn: 'After each round the player with the lowest score is out (all tied lowest, unless that would be everyone). The last one plays to the end.',
          }),
        ),
    }),

    boosters: GameBoostersSchema,

    /** boss nivo (PLAN A11): zadano isključeno, kampanja ga uključi kroz pravila nivoa */
    boss: z
      .object({
        requiredCombo: z
          .string()
          .max(40)
          .meta(
            m('Boss: obavezna kombinacija', 'Boss: required combination', {
              helpBs: 'Id kombinacije koja mora biti upisana u rundi da bi cilj runde važio. Prazno = isključeno.',
              helpEn: 'Id of the combination that must be scored in a round for the round goal to count. Empty = off.',
            }),
          ),
      })
      .default({ requiredCombo: '' })
      .meta(m('Boss', 'Boss')),

    room: RoomRulesSchema,
  })
  .superRefine((r, ctx) => {
    const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
    const symbolIds = new Set(r.reels.symbols.map((s) => s.id));

    if (symbolIds.size !== r.reels.symbols.length) issue(['reels', 'symbols'], 'Id simbola nisu jedinstveni');
    if (symbolIds.has(WILD_SYMBOL_ID)) issue(['reels', 'symbols'], `"${WILD_SYMBOL_ID}" je rezervisan za wild`);
    if (r.rolls.penaltyPercentByRoll.length !== r.rolls.maxRolls) issue(['rolls', 'penaltyPercentByRoll'], 'Dužina mora biti jednaka maxRolls');
    if (r.rounds.goalIncreasePercent.length !== r.rounds.count) issue(['rounds', 'goalIncreasePercent'], 'Dužina mora biti jednaka broju rundi');
    if (r.hold.maxHeldReels > r.reels.count) issue(['hold', 'maxHeldReels'], 'Ne može biti više od broja rolni');
    if (r.room.minPlayers > r.room.maxPlayers) issue(['room', 'minPlayers'], 'minPlayers > maxPlayers');
    if (r.boss.requiredCombo && !r.combinations.some((c) => c.id === r.boss.requiredCombo && c.enabled)) issue(['boss', 'requiredCombo'], 'Nepoznata ili isključena kombinacija');
    if (r.sync.placementPoints.length !== r.room.maxPlayers) issue(['sync', 'placementPoints'], 'Dužina mora biti jednaka room.maxPlayers');

    const comboIds = new Set<string>();
    r.combinations.forEach((c, i) => {
      if (comboIds.has(c.id)) issue(['combinations', i, 'id'], `Duplikat kombinacije ${c.id}`);
      comboIds.add(c.id);
      if (c.type === 'ofAKind') {
        if (c.count > r.reels.count) issue(['combinations', i, 'count'], 'count je veći od broja rolni');
        if (c.symbolId && !symbolIds.has(c.symbolId)) issue(['combinations', i, 'symbolId'], `Nepoznat simbol ${c.symbolId}`);
      }
      if (c.type === 'allDifferent' && r.reels.count > r.reels.symbols.length) {
        issue(['combinations', i], 'Kenta nije moguća: više rolni nego simbola');
      }
      if (c.type === 'fullHouse' && r.reels.count < 5) issue(['combinations', i], 'Ful traži najmanje 5 rolni');
    });
  });

export type SpinYambRules = z.infer<typeof SpinYambRulesSchema>;
export const SpinYambRuleSetSchema = ruleSetSchema('spinyamb', SpinYambRulesSchema);
export type SpinYambRuleSet = z.infer<typeof SpinYambRuleSetSchema>;

/** Cilj runde (1-based): goalBase × (1 + povećanje%). */
export function roundGoal(rules: SpinYambRules, round: number): number {
  const list = rules.rounds.goalIncreasePercent;
  const inc = list[Math.min(Math.max(round, 1), list.length) - 1] ?? 0;
  return Math.round(rules.rounds.goalBase * (1 + inc / 100));
}

// ─────────────────────────── Predefinisane varijante ciljeva ───────────────────────────

export const GOAL_PRESET_KEYS = ['hard', 'medium', 'easy'] as const;
export type GoalPresetKey = (typeof GOAL_PRESET_KEYS)[number];

export interface GoalPreset {
  key: GoalPresetKey;
  name: { bs: string; en: string };
  description: { bs: string; en: string };
  roundSec: number;
  goalIncreasePercent: number[];
}

/**
 * Tri varijante iz simulacije (bot, 1000 partija, dostignut cilj po rundi R1–R5).
 * Admin bira jednu kao polaznu tačku i može je dalje mijenjati u formi.
 */
export const SPINYAMB_GOAL_PRESETS: Record<GoalPresetKey, GoalPreset> = {
  hard: {
    key: 'hard',
    name: { bs: 'Teško', en: 'Hard' },
    description: { bs: 'Prvobitni ciljevi iz prototipa. Bot: 72 / 55 / 16 / 3 / 1 %', en: 'Original prototype goals. Bot: 72 / 55 / 16 / 3 / 1 %' },
    roundSec: 30,
    goalIncreasePercent: [0, 25, 80, 130, 180],
  },
  medium: {
    key: 'medium',
    name: { bs: 'Srednje', en: 'Medium' },
    description: { bs: 'Duže runde, umjeren rast. Bot: 88 / 82 / 62 / 41 / 21 %', en: 'Longer rounds, moderate growth. Bot: 88 / 82 / 62 / 41 / 21 %' },
    roundSec: 40,
    goalIncreasePercent: [0, 20, 45, 75, 110],
  },
  easy: {
    key: 'easy',
    name: { bs: 'Lakše', en: 'Easy' },
    description: { bs: 'Kratke runde, blag rast. Bot: 72 / 60 / 46 / 37 / 27 %', en: 'Short rounds, gentle growth. Bot: 72 / 60 / 46 / 37 / 27 %' },
    roundSec: 30,
    goalIncreasePercent: [0, 15, 30, 45, 60],
  },
};

/** Primijeni varijantu na pravila (vraća nova pravila; ostalo ostaje isto). Radi za 5 rundi. */
export function applyGoalPreset(rules: SpinYambRules, key: GoalPresetKey): SpinYambRules {
  const p = SPINYAMB_GOAL_PRESETS[key];
  return {
    ...rules,
    timer: { ...rules.timer, roundSec: p.roundSec },
    rounds: { ...rules.rounds, count: p.goalIncreasePercent.length, goalIncreasePercent: [...p.goalIncreasePercent] },
  };
}

/** Koja varijanta odgovara pravilima, ili 'custom' ako ih je admin ručno mijenjao. */
export function detectGoalPreset(rules: SpinYambRules): GoalPresetKey | 'custom' {
  for (const p of Object.values(SPINYAMB_GOAL_PRESETS)) {
    if (rules.timer.roundSec === p.roundSec && rules.rounds.goalIncreasePercent.join() === p.goalIncreasePercent.join()) return p.key;
  }
  return 'custom';
}
