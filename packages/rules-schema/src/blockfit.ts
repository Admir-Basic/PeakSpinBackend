import { z } from 'zod';
import { RoomRulesSchema, ruleSetSchema } from './common';
import { DEFAULT_ROOM } from './defaults';
import { m } from './meta';

const points = (bs: string, en: string) => z.number().int().min(0).max(1_000_000).meta(m(bs, en, { unit: 'pts' }));

/**
 * Slaganje blokova na tablu (PLAN A17, radni `gameId` = 'blockfit', radno ime Slagalica): komadi se prevlače
 * na kvadratnu tablu, pun red ili kolona nestaje, dole su uvijek tri komada. Partija je samo seed (niz komada).
 */
export const BlockFitRulesSchema = z.object({
  board: z.object({
    size: z.number().int().min(6).max(10).meta(m('Veličina table', 'Board size', { unit: 'count', helpBs: 'Tabla je kvadrat: 8 = 8 × 8.', helpEn: 'The board is square: 8 = 8 × 8.', lockedInRanked: true })),
  }),

  pieces: z.object({
    tray: z.number().int().min(1).max(4).meta(m('Komada dole', 'Pieces in the tray', { unit: 'count', helpBs: 'Kad se svi postave, dolaze novi.', helpEn: 'When all are placed, new ones arrive.', lockedInRanked: true })),
    maxCells: z.number().int().min(1).max(9).meta(m('Najveći komad (kocki)', 'Largest piece (cells)', { unit: 'count', helpBs: '9 = i kvadrat 3 × 3.', helpEn: '9 = includes the 3 × 3 square.', lockedInRanked: true })),
    assist: z.boolean().meta(
      m('Bar jedan komad staje', 'At least one piece fits', {
        helpBs: 'Nova tri komada se biraju tako da bar jedan stane na tablu (ako ikako može). Komadi tada zavise od table, pa utrka ovo isključuje.',
        helpEn: 'New pieces are picked so at least one fits the board (if possible). Pieces then depend on the board, so races turn this off.',
        lockedInRanked: true,
      }),
    ),
  }),

  scoring: z.object({
    perCell: points('Postavljena kocka', 'Placed cell'),
    perLine: points('Očišćen red ili kolona', 'Cleared row or column'),
    multiBonus: points('Više linija odjednom (po liniji preko prve)', 'Several lines at once (per line after the first)'),
    comboStep: points('Niz (× niz)', 'Combo (× combo)'),
    perfectClear: points('Prazna tabla', 'Perfect clear'),
  }),

  time: z.object({
    limitSec: z.number().int().min(0).max(3600).meta(m('Trajanje partije', 'Time limit', { unit: 's', helpBs: '0 = bez vremena (igra traje dok ima mjesta).', helpEn: '0 = no limit (the game lasts while pieces fit).', lockedInRanked: true })),
  }),

  /** Zen: kad nijedan komad ne staje, dođu nova tri (bez kraja partije) */
  zen: z.object({
    refillWhenStuck: z.boolean().meta(m('Novi komadi kad nijedan ne staje', 'New pieces when none fits', { helpBs: 'Zen: partija nema kraja, umjesto kraja dođu tri nova komada.', helpEn: 'Zen: the game never ends; three new pieces arrive instead.' })),
  }),

  /**
   * Početna tabla (kampanja, PLAN A17 faza 5): redovi odozgo, svaki tačno `board.size` znakova. `.` prazno,
   * `1`–`7` obična kocka te boje, `#` kamen, `I` led (dva čišćenja), `G` zlato, `B` bomba, `K` ključ, `L` lokot.
   */
  start: z
    .object({
      rows: z
        .array(z.string().regex(/^[.1-7#IGBKL]{6,10}$/))
        .max(10)
        .meta(m('Početna tabla', 'Starting board', { helpBs: 'Odozgo, red po red. . prazno, 1–7 kocka, # kamen, I led, G zlato, B bomba, K ključ, L lokot.', helpEn: 'Top down, row by row. . empty, 1–7 block, # stone, I ice, G gold, B bomb, K key, L lock.' })),
    })
    .default({ rows: [] }),

  /** prepreke na tabli (kampanja) */
  obstacles: z
    .object({
      bombMoves: z.number().int().min(0).max(99).meta(m('Bomba: komada do eksplozije', 'Bomb: pieces until it explodes', { unit: 'count', helpBs: 'Svaki postavljen komad odbroji jedan; očisti liniju sa bombom prije nule. 0 = bomba ne odbrojava.', helpEn: 'Every placed piece counts one down; clear a line with the bomb before zero. 0 = no countdown.' })),
      goldPoints: points('Zlatna kocka', 'Gold block'),
    })
    .default({ bombMoves: 10, goldPoints: 50 }),

  /** cilj partije (kampanja): partija je pobijeđena i gotova čim su ispunjeni svi zadani dijelovi */
  target: z
    .object({
      score: z.number().int().min(0).max(1_000_000).meta(m('Cilj: bodovi', 'Target: points', { unit: 'pts', helpBs: '0 = bez cilja bodova.', helpEn: '0 = no points target.' })),
      lines: z.number().int().min(0).max(500).meta(m('Cilj: linije', 'Target: lines', { unit: 'count', helpBs: '0 = bez cilja linija.', helpEn: '0 = no lines target.' })),
      obstacles: z.boolean().meta(m('Cilj: ukloni sve prepreke', 'Target: remove every obstacle', { helpBs: 'Led, zlato, bomba, ključ i lokot (kamen nije prepreka).', helpEn: 'Ice, gold, bomb, key and lock (stone is not an obstacle).' })),
    })
    .default({ score: 0, lines: 0, obstacles: false }),

  /** najviše komada u partiji (kampanja): kad se potroše, a cilj nije ispunjen, partija je izgubljena */
  limits: z
    .object({
      pieces: z.number().int().min(0).max(999).meta(m('Najviše komada', 'Piece limit', { unit: 'count', helpBs: '0 = bez ograničenja.', helpEn: '0 = no limit.' })),
    })
    .default({ pieces: 0 }),

  /** boss nivo (PLAN A11): svakih `stoneEvery` komada na prazna polja padne `stones` kamenja */
  boss: z
    .object({
      stoneEvery: z.number().int().min(0).max(50).meta(m('Boss: kamenje svakih', 'Boss: stones every', { unit: 'count', helpBs: 'Broj postavljenih komada. 0 = isključeno.', helpEn: 'Placed pieces. 0 = off.' })),
      stones: z.number().int().min(1).max(8).meta(m('Boss: kamenja odjednom', 'Boss: stones at once', { unit: 'count' })),
    })
    .default({ stoneEvery: 0, stones: 2 }),

  /** boosteri (PLAN A10, A17 faza 5): uključuje ih `withBoosters` samo za brzu igru i kampanju */
  boosters: z
    .object({
      enabled: z.boolean().meta(m('Boosteri dozvoljeni', 'Boosters allowed', { lockedInRanked: true, helpBs: 'Brza igra i kampanja ih uključuju same; ovdje se mijenja samo koliko ih ide po partiji.', helpEn: 'Quick play and campaign turn them on; here you only set how many per game.' })),
      maxPerMatch: z.object({
        undo: z.number().int().min(0).max(10).meta(m('↶ Vrati potez po partiji', 'Undo per game', { unit: 'count' })),
        hammer: z.number().int().min(0).max(10).meta(m('🔨 Čekić po partiji', 'Hammer per game', { unit: 'count' })),
        shuffle: z.number().int().min(0).max(10).meta(m('🔄 Nova tri po partiji', 'New three per game', { unit: 'count' })),
      }),
    })
    .default({ enabled: false, maxPerMatch: { undo: 3, hammer: 3, shuffle: 3 } })
    .meta(m('Boosteri', 'Boosters')),

  /**
   * Dvoboj u sobi (PLAN A17): čišćenje više linija odjednom šalje protivnicima kamenje na nasumična prazna
   * polja (kamen puni liniju, a ne nestaje sam). Uključuje vlasnik sobe.
   */
  versus: z
    .object({
      enabled: z.boolean().meta(m('Dvoboj (kamenje protivnicima)', 'Versus (stones to opponents)', { helpBs: 'Više linija odjednom šalje protivnicima kamene kocke na prazna polja.', helpEn: 'Several lines at once send stone blocks to the opponents’ empty cells.' })),
      double: z.number().int().min(0).max(10).meta(m('Napad: dvije linije', 'Attack: two lines', { unit: 'count', helpBs: 'Kamenja za dvije linije odjednom (jedna linija ne šalje ništa).', helpEn: 'Stones for two lines at once (one line sends nothing).' })),
      triple: z.number().int().min(0).max(10).meta(m('Napad: tri linije', 'Attack: three lines', { unit: 'count' })),
      quad: z.number().int().min(0).max(12).meta(m('Napad: četiri i više', 'Attack: four or more', { unit: 'count' })),
      perfectClear: z.number().int().min(0).max(12).meta(m('Napad: prazna tabla (dodatno)', 'Attack: perfect clear (extra)', { unit: 'count' })),
      comboEvery: z.number().int().min(0).max(10).meta(m('Niz: +1 kamen na svakih', 'Combo: +1 stone every', { unit: 'count', helpBs: '0 = niz ne dodaje kamenje. 3 = svako treće čišćenje zaredom šalje kamen više.', helpEn: '0 = combos add nothing. 3 = every third clear in a row sends one more stone.' })),
    })
    .default({ enabled: false, double: 1, triple: 2, quad: 4, perfectClear: 4, comboEvery: 3 })
    .meta(m('Dvoboj', 'Versus')),

  room: RoomRulesSchema,
});

export type BlockFitRules = z.infer<typeof BlockFitRulesSchema>;

/** Brza igra: 8 × 8, tri komada, bez sata (dok ima mjesta), bar jedan komad staje. */
export const BLOCKFIT_DEFAULT_RULES: BlockFitRules = {
  board: { size: 8 },
  pieces: { tray: 3, maxCells: 9, assist: true },
  scoring: { perCell: 1, perLine: 10, multiBonus: 10, comboStep: 10, perfectClear: 300 },
  time: { limitSec: 0 },
  zen: { refillWhenStuck: false },
  start: { rows: [] },
  obstacles: { bombMoves: 10, goldPoints: 50 },
  target: { score: 0, lines: 0, obstacles: false },
  limits: { pieces: 0 },
  boss: { stoneEvery: 0, stones: 2 },
  boosters: { enabled: false, maxPerMatch: { undo: 3, hammer: 3, shuffle: 3 } },
  versus: { enabled: false, double: 1, triple: 2, quad: 4, perfectClear: 4, comboEvery: 3 },
  room: DEFAULT_ROOM,
};

/** Zen: bez kraja, kad nijedan komad ne staje dođu nova tri. */
export const BLOCKFIT_ZEN_RULES: BlockFitRules = { ...BLOCKFIT_DEFAULT_RULES, zen: { refillWhenStuck: true } };

export const BlockFitRuleSetSchema = ruleSetSchema('blockfit', BlockFitRulesSchema);
export type BlockFitRuleSet = z.infer<typeof BlockFitRuleSetSchema>;

/** Utrka (online, LAN, PLAN A17 faza 4): 3 min, isti komadi za sve (bez pomoći table). */
export const BLOCKFIT_RACE_RULES: BlockFitRules = { ...BLOCKFIT_DEFAULT_RULES, pieces: { tray: 3, maxCells: 9, assist: false }, time: { limitSec: 180 } };
