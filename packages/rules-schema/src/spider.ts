import { z } from 'zod';
import { m } from './meta';
import { GameBoostersSchema, RoomRulesSchema, ruleSetSchema } from './common';

const points = (bs: string, en: string) => z.number().int().min(0).max(1_000_000).meta(m(bs, en, { unit: 'pts' }));

/** Spider (PLAN A7): 2 špila, 10 kolona, nizovi K–A iste boje idu u kuću. Partija je samo seed. */
export const SpiderRulesSchema = z
  .object({
    deal: z.object({
      suits: z
        .union([z.literal(1), z.literal(2), z.literal(4)])
        .meta(m('Broj boja (1 lako, 2 srednje, 4 teško)', 'Suits (1 easy, 2 medium, 4 hard)', { lockedInRanked: true })),
      noEmptyToDeal: z.boolean().meta(
        m('Dijeljenje samo bez praznih kolona', 'Deal only without empty columns', {
          helpBs: 'Klasično pravilo: iz špila se dijeli samo kad nijedna kolona nije prazna.',
          helpEn: 'Classic rule: the stock deals only when no column is empty.',
        }),
      ),
    }),

    play: z.object({
      undos: z
        .number()
        .int()
        .min(0)
        .max(20)
        .meta(m('Undo po partiji', 'Undos per game', { unit: 'count', lockedInRanked: true })),
    }),

    scoring: z.object({
      runPoints: points('Završen niz (K–A)', 'Completed run (K–A)'),
      revealPoints: points('Otkrivena karta', 'Card turned up'),
      timeBonusPerSecond: points('Bonus po preostaloj sekundi', 'Bonus per remaining second'),
      movesPar: z.number().int().min(0).max(2000).meta(m('Potezi za bonus (par)', 'Moves par', { unit: 'count' })),
      moveBonus: points('Bonus po potezu ispod para', 'Bonus per move under par'),
    }),

    time: z.object({
      limitSec: z.number().int().min(60).max(3600).meta(m('Trajanje partije', 'Time limit', { unit: 's', lockedInRanked: true })),
    }),

    boosters: GameBoostersSchema,

    /** boss nivo (PLAN A11): zadano isključeno, kampanja ga uključi kroz pravila nivoa */
    boss: z
      .object({
        autoDealMoves: z
          .number()
          .int()
          .min(0)
          .max(200)
          .meta(
            m('Boss: pauk žuri', 'Boss: hasty spider', {
              unit: 'count',
              helpBs: 'Poslije ovoliko poteza bez dijeljenja špil sam podijeli (ako smije). 0 = isključeno.',
              helpEn: 'After this many moves without a deal the stock deals by itself (when allowed). 0 = off.',
            }),
          ),
      })
      .default({ autoDealMoves: 0 })
      .meta(m('Boss', 'Boss')),

    race: z.object({
      endMode: z.enum(['timer', 'firstSolve']).meta(
        m('Kraj utrke', 'Race end mode', {
          helpBs: 'timer: svi igraju do kraja vremena. firstSolve: prvi koji riješi zaustavlja partiju.',
          helpEn: 'timer: everyone plays until time runs out. firstSolve: the first to solve ends the match.',
        }),
      ),
    }),

    room: RoomRulesSchema,
  })
  .superRefine((r, ctx) => {
    if (r.room.minPlayers > r.room.maxPlayers) ctx.addIssue({ code: 'custom', path: ['room', 'minPlayers'], message: 'minPlayers > maxPlayers' });
  });

export type SpiderRules = z.infer<typeof SpiderRulesSchema>;
export const SpiderRuleSetSchema = ruleSetSchema('spider', SpiderRulesSchema);
export type SpiderRuleSet = z.infer<typeof SpiderRuleSetSchema>;
