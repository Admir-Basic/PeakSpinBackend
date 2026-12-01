import { z } from 'zod';
import { m } from './meta';
import { GameBoostersSchema, RoomRulesSchema, ruleSetSchema } from './common';

const points = (bs: string, en: string) => z.number().int().min(0).max(1_000_000).meta(m(bs, en, { unit: 'pts' }));

/** FreeCell (PLAN A4): kolone, slobodne ćelije, kuće po znaku. Partija je samo seed (nema rasporeda). */
export const FreeCellRulesSchema = z
  .object({
    deal: z.object({
      columns: z.number().int().min(4).max(10).meta(m('Broj kolona', 'Columns', { lockedInRanked: true })),
      cells: z.number().int().min(1).max(6).meta(m('Slobodne ćelije', 'Free cells', { lockedInRanked: true })),
    }),

    play: z.object({
      autoFoundation: z.boolean().meta(
        m('Sigurne karte same u kuću', 'Safe cards go home automatically', {
          helpBs: 'Karta ide sama u kuću kad su obje kuće suprotne boje bar do ranga − 1 (A i 2 uvijek).',
          helpEn: 'A card goes home by itself when both opposite-color foundations reach rank − 1 (aces and twos always).',
        }),
      ),
      fromFoundation: z.boolean().meta(m('Karta iz kuće se može vratiti', 'Cards can leave the foundation')),
      /** dodano poslije (PLAN A5.8): default za stara pravila */
      buildBy: z
        .enum(['alternate', 'suit'])
        .default('alternate')
        .meta(
          m('Slaganje u kolonama', 'Building in columns', {
            helpBs: 'alternate: naizmjenično crveno-crno (klasično). suit: samo isti znak (teže).',
            helpEn: 'alternate: alternating red and black (classic). suit: same suit only (harder).',
          }),
        ),
      emptyColumn: z
        .enum(['any', 'king'])
        .default('any')
        .meta(
          m('Prazna kolona', 'Empty column', {
            helpBs: 'any: bilo koja karta ili niz. king: samo K (ili niz koji počinje sa K); prazne kolone tada ne povećavaju niz koji se može pomjeriti.',
            helpEn: 'any: any card or run. king: only a K (or a run starting with K); empty columns then do not enlarge movable runs.',
          }),
        ),
      undos: z
        .number()
        .int()
        .min(0)
        .max(20)
        .meta(m('Undo po partiji', 'Undos per game', { unit: 'count', lockedInRanked: true })),
    }),

    scoring: z.object({
      foundationPoints: points('Karta u kuću', 'Card to foundation'),
      comboWindowSec: z
        .number()
        .min(1)
        .max(30)
        .meta(
          m('Vrijeme za niz', 'Combo window', {
            unit: 's',
            helpBs: 'Karta u kuću u ovom roku poslije prethodne povećava množilac.',
            helpEn: 'A card sent home within this time after the previous one raises the multiplier.',
          }),
        ),
      comboCap: z.number().int().min(1).max(20).meta(m('Max. množilac niza', 'Max combo multiplier', { unit: 'x' })),
      timeBonusPerSecond: points('Bonus po preostaloj sekundi', 'Bonus per remaining second'),
      movesPar: z.number().int().min(0).max(1000).meta(m('Potezi za bonus (par)', 'Moves par', { unit: 'count' })),
      moveBonus: points('Bonus po potezu ispod para', 'Bonus per move under par'),
    }),

    time: z.object({
      limitSec: z.number().int().min(30).max(3600).meta(m('Trajanje partije', 'Time limit', { unit: 's', lockedInRanked: true })),
    }),

    boosters: GameBoostersSchema,

    /** boss nivo (PLAN A11): zadano isključeno, kampanja ga uključi kroz pravila nivoa */
    boss: z
      .object({
        lockedCellUntilHome: z
          .number()
          .int()
          .min(0)
          .max(52)
          .meta(
            m('Boss: zaključana ćelija', 'Boss: locked cell', {
              unit: 'cards',
              helpBs: 'Zadnja slobodna ćelija je zaključana dok ovoliko karata ne ode u kuće. 0 = isključeno.',
              helpEn: 'The last free cell stays locked until this many cards are home. 0 = off.',
            }),
          ),
      })
      .default({ lockedCellUntilHome: 0 })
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

export type FreeCellRules = z.infer<typeof FreeCellRulesSchema>;
export const FreeCellRuleSetSchema = ruleSetSchema('freecell', FreeCellRulesSchema);
export type FreeCellRuleSet = z.infer<typeof FreeCellRuleSetSchema>;
