import { z } from 'zod';
import { m } from './meta';
import { GameBoostersSchema, RoomRulesSchema, ruleSetSchema } from './common';

const points = (bs: string, en: string) => z.number().int().min(0).max(1_000_000).meta(m(bs, en, { unit: 'pts' }));
const mult = (bs: string, en: string) => z.number().int().min(1).max(100).meta(m(bs, en, { unit: 'x' }));

/** Kockice (PLAN A6): 6 kocki, "rizikuj ili stani", 10 poteza, cilj 10.000. Partija je samo seed. */
export const KockiceRulesSchema = z
  .object({
    dice: z.object({
      count: z.number().int().min(5).max(6).meta(m('Broj kocki', 'Number of dice', { lockedInRanked: true })),
    }),

    scoring: z.object({
      single1: points('Jedinica', 'Single 1'),
      single5: points('Petica', 'Single 5'),
      triple1: points('Tri jedinice', 'Three 1s'),
      tripleFace: points('Tri iste (po broju na kocki)', 'Three of a kind (per face)'),
      four: mult('Četiri iste (× tri iste)', 'Four of a kind (× three)'),
      five: mult('Pet istih (× tri iste)', 'Five of a kind (× three)'),
      six: mult('Šest istih (× tri iste)', 'Six of a kind (× three)'),
      straight: points('Skala 1–6', 'Straight 1–6'),
      threePairs: points('Tri para', 'Three pairs'),
      /** boss nivo (PLAN A11): zabranjena trojka */
      noTriples: z
        .boolean()
        .default(false)
        .meta(
          m('Boss: zabranjena trojka', 'Boss: no three of a kind', {
            helpBs: 'Tri i više istih ne boduju kao kombinacija (jedinice i petice i dalje boduju same).',
            helpEn: 'Three or more of a kind score nothing as a combination (ones and fives still score alone).',
          }),
        ),
    }),

    turns: z.object({
      count: z.number().int().min(3).max(30).meta(m('Broj poteza', 'Turns', { unit: 'count', lockedInRanked: true })),
      openingMin: z
        .number()
        .int()
        .min(0)
        .max(2000)
        .meta(
          m('Najmanji prvi upis', 'Opening minimum', {
            unit: 'pts',
            helpBs: 'Dok igrač nema bodova, upis mora biti bar ovoliki. 0 = bez uslova.',
            helpEn: 'Until a player has points, a bank must be at least this much. 0 = no condition.',
          }),
        ),
    }),

    target: z.object({
      points: z.number().int().min(1000).max(100_000).meta(m('Cilj', 'Target', { unit: 'pts' })),
      bonusPerTurnLeft: points('Bonus po preostalom potezu (cilj dostignut)', 'Bonus per turn left (target reached)'),
    }),

    time: z.object({
      limitSec: z.number().int().min(30).max(3600).meta(m('Trajanje partije', 'Time limit', { unit: 's', lockedInRanked: true })),
    }),

    boosters: GameBoostersSchema,

    race: z.object({
      endMode: z.enum(['timer', 'firstTarget']).meta(
        m('Kraj utrke', 'Race end mode', {
          helpBs: 'timer: svi igraju svoje poteze (ili do kraja vremena). firstTarget: prvi koji dostigne cilj zaustavlja partiju.',
          helpEn: 'timer: everyone plays their turns (or until time runs out). firstTarget: the first to reach the target ends the match.',
        }),
      ),
    }),

    room: RoomRulesSchema,
  })
  .superRefine((r, ctx) => {
    if (r.room.minPlayers > r.room.maxPlayers) ctx.addIssue({ code: 'custom', path: ['room', 'minPlayers'], message: 'minPlayers > maxPlayers' });
  });

export type KockiceRules = z.infer<typeof KockiceRulesSchema>;
export const KockiceRuleSetSchema = ruleSetSchema('kockice', KockiceRulesSchema);
export type KockiceRuleSet = z.infer<typeof KockiceRuleSetSchema>;
