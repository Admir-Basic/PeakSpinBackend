import { z } from 'zod';
import { RoomRulesSchema, ruleSetSchema } from './common';
import { DEFAULT_ROOM } from './defaults';
import { m } from './meta';

const points = (bs: string, en: string) => z.number().int().min(0).max(1_000_000).meta(m(bs, en, { unit: 'pts' }));

/**
 * Saće (PLAN A18.2, `gameId` = 'hexa', en Honeycomb): tabla od šestouglova u obliku velikog šestougla,
 * komadi od 1–4 šestougla se prevlače na tablu, pun red u bilo kojem od tri smjera nestaje.
 * Partija je samo seed (niz komada).
 */
export const HexaRulesSchema = z.object({
  board: z.object({
    radius: z.number().int().min(2).max(5).meta(m('Veličina table (poluprečnik)', 'Board size (radius)', { unit: 'count', helpBs: '4 = 61 polje (9 u najdužem redu), 3 = 37, 5 = 91.', helpEn: '4 = 61 cells (9 in the longest row), 3 = 37, 5 = 91.', lockedInRanked: true })),
  }),

  pieces: z.object({
    tray: z.number().int().min(1).max(4).meta(m('Komada dole', 'Pieces in the tray', { unit: 'count', helpBs: 'Kad se svi postave, dolaze novi.', helpEn: 'When all are placed, new ones arrive.', lockedInRanked: true })),
    maxCells: z.number().int().min(1).max(4).meta(m('Najveći komad (šestouglova)', 'Largest piece (cells)', { unit: 'count', lockedInRanked: true })),
    assist: z.boolean().meta(
      m('Bar jedan komad staje', 'At least one piece fits', {
        helpBs: 'Nova tri komada se biraju tako da bar jedan stane (ako ikako može). Utrka ovo isključuje.',
        helpEn: 'New pieces are picked so at least one fits (if possible). Races turn this off.',
        lockedInRanked: true,
      }),
    ),
  }),

  scoring: z.object({
    perCell: points('Postavljen šestougao', 'Placed cell'),
    perLineCell: points('Polje u očišćenom redu', 'Cell in a cleared line'),
    multiBonus: points('Više redova odjednom (po redu preko prvog)', 'Several lines at once (per line after the first)'),
    comboStep: points('Niz (× niz)', 'Combo (× combo)'),
    perfectClear: points('Prazna tabla', 'Perfect clear'),
  }),

  time: z.object({
    limitSec: z.number().int().min(0).max(3600).meta(m('Trajanje partije', 'Time limit', { unit: 's', helpBs: '0 = bez vremena.', helpEn: '0 = no limit.', lockedInRanked: true })),
  }),

  zen: z.object({
    refillWhenStuck: z.boolean().meta(m('Novi komadi kad nijedan ne staje', 'New pieces when none fits', { helpBs: 'Zen: partija nema kraja.', helpEn: 'Zen: the game never ends.' })),
  }),

  /**
   * Početna tabla (kampanja): red po red odozgo (`2 × radius + 1` redova, red ima onoliko znakova koliko
   * polja). `.` prazno, `1`–`7` šestougao te boje, `#` kamen, `I` led, `H` med, `F` cvijet (prazno polje),
   * `x` rupa (nije dio table).
   */
  start: z
    .object({
      rows: z
        .array(z.string().regex(/^[.1-7#IHFx]{1,11}$/))
        .max(11)
        .meta(m('Početna tabla', 'Starting board', { helpBs: 'Odozgo, red po red. . prazno, 1–7 polje, # kamen, I led, H med, F cvijet, x rupa.', helpEn: 'Top down, row by row. . empty, 1–7 cell, # stone, I ice, H honey, F flower, x hole.' })),
    })
    .default({ rows: [] }),

  obstacles: z
    .object({
      honeyPoints: points('Med (sakupljen)', 'Honey (collected)'),
      flowerPoints: points('Cvijet (pokriven)', 'Flower (covered)'),
    })
    .default({ honeyPoints: 40, flowerPoints: 30 }),

  /** cilj partije (kampanja): pobjeda čim su ispunjeni svi zadani dijelovi */
  target: z
    .object({
      score: z.number().int().min(0).max(1_000_000).meta(m('Cilj: bodovi', 'Target: points', { unit: 'pts', helpBs: '0 = bez cilja bodova.', helpEn: '0 = no points target.' })),
      lines: z.number().int().min(0).max(500).meta(m('Cilj: redovi', 'Target: lines', { unit: 'count', helpBs: '0 = bez cilja redova.', helpEn: '0 = no lines target.' })),
      honey: z.number().int().min(0).max(200).meta(m('Cilj: med', 'Target: honey', { unit: 'count', helpBs: 'Koliko meda sakupiti (med se skuplja kad se očisti red kroz njega). 0 = bez cilja.', helpEn: 'Honey to collect (collected when a line through it clears). 0 = none.' })),
      flowers: z.boolean().meta(m('Cilj: pokrij sve cvijeće', 'Target: cover every flower')),
      obstacles: z.boolean().meta(m('Cilj: ukloni led i med', 'Target: remove all ice and honey')),
    })
    .default({ score: 0, lines: 0, honey: 0, flowers: false, obstacles: false }),

  limits: z
    .object({
      pieces: z.number().int().min(0).max(999).meta(m('Najviše komada', 'Piece limit', { unit: 'count', helpBs: '0 = bez ograničenja.', helpEn: '0 = no limit.' })),
    })
    .default({ pieces: 0 }),

  /** boss (osa): svakih `stoneEvery` komada na prazna polja padne `stones` kamenja */
  boss: z
    .object({
      stoneEvery: z.number().int().min(0).max(50).meta(m('Boss osa: kamen svakih', 'Boss wasp: stone every', { unit: 'count', helpBs: 'Broj postavljenih komada. 0 = isključeno.', helpEn: 'Placed pieces. 0 = off.' })),
      stones: z.number().int().min(1).max(6).meta(m('Boss osa: kamenja odjednom', 'Boss wasp: stones at once', { unit: 'count' })),
    })
    .default({ stoneEvery: 0, stones: 1 }),

  boosters: z
    .object({
      enabled: z.boolean().meta(m('Boosteri dozvoljeni', 'Boosters allowed', { lockedInRanked: true })),
      maxPerMatch: z.object({
        undo: z.number().int().min(0).max(10).meta(m('↶ Vrati potez po partiji', 'Undo per game', { unit: 'count' })),
        hammer: z.number().int().min(0).max(10).meta(m('🔨 Čekić po partiji', 'Hammer per game', { unit: 'count' })),
        shuffle: z.number().int().min(0).max(10).meta(m('🔄 Nova tri po partiji', 'New three per game', { unit: 'count' })),
      }),
    })
    .default({ enabled: false, maxPerMatch: { undo: 3, hammer: 3, shuffle: 3 } })
    .meta(m('Boosteri', 'Boosters')),

  /** Dvoboj u sobi: više redova odjednom šalje protivnicima kamenje */
  versus: z
    .object({
      enabled: z.boolean().meta(m('Dvoboj (kamenje protivnicima)', 'Versus (stones to opponents)')),
      double: z.number().int().min(0).max(10).meta(m('Napad: dva reda', 'Attack: two lines', { unit: 'count' })),
      triple: z.number().int().min(0).max(10).meta(m('Napad: tri i više', 'Attack: three or more', { unit: 'count' })),
      perfectClear: z.number().int().min(0).max(12).meta(m('Napad: prazna tabla (dodatno)', 'Attack: perfect clear (extra)', { unit: 'count' })),
    })
    .default({ enabled: false, double: 1, triple: 3, perfectClear: 4 })
    .meta(m('Dvoboj', 'Versus')),

  room: RoomRulesSchema,
});

export type HexaRules = z.infer<typeof HexaRulesSchema>;

/** Brza igra: poluprečnik 4 (61 polje), tri komada do 4 šestougla, bez sata, bar jedan komad staje. */
export const HEXA_DEFAULT_RULES: HexaRules = {
  board: { radius: 4 },
  pieces: { tray: 3, maxCells: 4, assist: true },
  scoring: { perCell: 1, perLineCell: 2, multiBonus: 20, comboStep: 10, perfectClear: 300 },
  time: { limitSec: 0 },
  zen: { refillWhenStuck: false },
  start: { rows: [] },
  obstacles: { honeyPoints: 40, flowerPoints: 30 },
  target: { score: 0, lines: 0, honey: 0, flowers: false, obstacles: false },
  limits: { pieces: 0 },
  boss: { stoneEvery: 0, stones: 1 },
  boosters: { enabled: false, maxPerMatch: { undo: 3, hammer: 3, shuffle: 3 } },
  versus: { enabled: false, double: 1, triple: 3, perfectClear: 4 },
  room: DEFAULT_ROOM,
};

export const HEXA_ZEN_RULES: HexaRules = { ...HEXA_DEFAULT_RULES, zen: { refillWhenStuck: true } };

/** Utrka (online, LAN): 3 min, isti komadi za sve (bez pomoći table). */
export const HEXA_RACE_RULES: HexaRules = { ...HEXA_DEFAULT_RULES, pieces: { tray: 3, maxCells: 4, assist: false }, time: { limitSec: 180 } };

export const HexaRuleSetSchema = ruleSetSchema('hexa', HexaRulesSchema);
export type HexaRuleSet = z.infer<typeof HexaRuleSetSchema>;
