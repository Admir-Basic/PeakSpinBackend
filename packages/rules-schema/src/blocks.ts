import { z } from 'zod';
import { RoomRulesSchema, ruleSetSchema } from './common';
import { DEFAULT_ROOM } from './defaults';
import { m } from './meta';

const points = (bs: string, en: string) => z.number().int().min(0).max(1_000_000).meta(m(bs, en, { unit: 'pts' }));
const ms = (bs: string, en: string, min: number, max: number, extra: Parameters<typeof m>[2] = {}) =>
  z.number().int().min(min).max(max).meta(m(bs, en, extra));

/**
 * Padajući blokovi (PLAN A16.3, radni `gameId` = 'blocks'): tabla, komadi iz "vreće" od 7, nivoi i brzina,
 * zaključavanje, bodovi. Partija je samo seed (niz komada).
 */
export const BlocksRulesSchema = z.object({
  board: z.object({
    cols: z.number().int().min(6).max(12).meta(m('Širina table', 'Board width', { unit: 'count', lockedInRanked: true })),
    rows: z.number().int().min(12).max(24).meta(m('Visina table', 'Board height', { unit: 'count', lockedInRanked: true })),
  }),

  pieces: z.object({
    preview: z.number().int().min(0).max(5).meta(m('Komada unaprijed', 'Next pieces shown', { unit: 'count' })),
    hold: z.boolean().meta(m('Čuvaj komad', 'Hold piece', { helpBs: 'Igrač može jedan komad ostaviti sa strane (jednom po komadu).', helpEn: 'The player may set one piece aside (once per piece).' })),
  }),

  speed: z.object({
    startMs: ms('Pad na prvom nivou (ms po polju)', 'Fall at level 1 (ms per cell)', 50, 3000, { lockedInRanked: true }),
    factorPct: z
      .number()
      .int()
      .min(50)
      .max(100)
      .meta(m('Ubrzanje po nivou', 'Speed-up per level', { unit: '%', helpBs: 'Vrijeme pada na sljedećem nivou = ovoliko % prethodnog.', helpEn: 'Fall time on the next level = this % of the previous one.', lockedInRanked: true })),
    minMs: ms('Najbrži pad (ms po polju)', 'Fastest fall (ms per cell)', 16, 1000, { lockedInRanked: true }),
    linesPerLevel: z.number().int().min(1).max(50).meta(m('Redova po nivou', 'Lines per level', { unit: 'count', lockedInRanked: true })),
  }),

  lock: z.object({
    delayMs: ms('Kašnjenje zaključavanja (ms)', 'Lock delay (ms)', 0, 3000, { helpBs: 'Koliko komad može stajati na dnu prije nego se zaključa.', helpEn: 'How long a piece may rest before it locks.' }),
    maxResets: z.number().int().min(0).max(50).meta(m('Najviše odgoda po komadu', 'Max lock resets per piece', { unit: 'count', helpBs: 'Pomjeranje ili okret na dnu ponovo pokreće kašnjenje, najviše ovoliko puta.', helpEn: 'Moving or rotating on the ground restarts the delay, at most this many times.' })),
  }),

  scoring: z.object({
    single: points('Jedan red (× nivo)', 'One line (× level)'),
    double: points('Dva reda (× nivo)', 'Two lines (× level)'),
    triple: points('Tri reda (× nivo)', 'Three lines (× level)'),
    quad: points('Četiri reda (× nivo)', 'Four lines (× level)'),
    softDropPerCell: points('Spuštanje (po polju)', 'Soft drop (per cell)'),
    hardDropPerCell: points('Bacanje dole (po polju)', 'Hard drop (per cell)'),
    comboStep: points('Niz (× niz × nivo)', 'Combo (× combo × level)'),
    perfectClear: points('Prazna tabla (× nivo)', 'Perfect clear (× level)'),
  }),

  target: z.object({
    lines: z.number().int().min(0).max(500).meta(m('Cilj: redova', 'Target: lines', { unit: 'count', helpBs: '0 = bez cilja. Kad igrač obriše ovoliko redova, partija je gotova (Sprint).', helpEn: '0 = no target. Clearing this many lines ends the game (Sprint).' })),
  }),

  time: z.object({
    limitSec: z.number().int().min(0).max(3600).meta(m('Trajanje partije', 'Time limit', { unit: 's', helpBs: '0 = bez vremena (igra traje dok se tabla ne napuni).', helpEn: '0 = no limit (the game lasts until the board fills up).', lockedInRanked: true })),
  }),

  /** dvoboj u sobi (PLAN A16.3): obrisani redovi šalju protivnicima sive redove; uključuje vlasnik sobe */
  versus: z.object({
    enabled: z.boolean().meta(m('Dvoboj (sivi redovi)', 'Versus (garbage lines)', { helpBs: 'Obrisani redovi šalju protivnicima sive redove sa jednom rupom. Svoje brisanje prvo poništi redove koji čekaju.', helpEn: 'Cleared lines send opponents grey lines with one gap. Your own clears first cancel lines waiting for you.' })),
    single: z.number().int().min(0).max(10).meta(m('Napad: jedan red', 'Attack: one line', { unit: 'count' })),
    double: z.number().int().min(0).max(10).meta(m('Napad: dva reda', 'Attack: two lines', { unit: 'count' })),
    triple: z.number().int().min(0).max(10).meta(m('Napad: tri reda', 'Attack: three lines', { unit: 'count' })),
    quad: z.number().int().min(0).max(10).meta(m('Napad: četiri reda', 'Attack: four lines', { unit: 'count' })),
    perfectClear: z.number().int().min(0).max(10).meta(m('Napad: prazna tabla (dodatno)', 'Attack: perfect clear (extra)', { unit: 'count' })),
    comboEvery: z.number().int().min(0).max(10).meta(m('Niz: +1 red na svakih', 'Combo: +1 line every', { unit: 'count', helpBs: '0 = niz ne dodaje redove. 2 = svako drugo brisanje zaredom šalje red više.', helpEn: '0 = combos add nothing. 2 = every second clear in a row sends one more line.' })),
  }),

  race: z.object({
    endMode: z.enum(['timer', 'lastStanding']).meta(
      m('Kraj utrke', 'Race end mode', {
        helpBs: 'timer: svi igraju do kraja vremena (ili dok im se tabla ne napuni). lastStanding: kad ostane samo jedan igrač, partija je gotova.',
        helpEn: 'timer: everyone plays until time runs out (or their board fills up). lastStanding: when only one player is left, the match ends.',
      }),
    ),
  }),

  /**
   * Početna tabla (kampanja, PLAN A16 faza 4): redovi odozgo prema dnu, zadnji je najdonji red. Znakovi:
   * `.` prazno, `#` kamen, `I` led (treba dva brisanja), `B` bomba, `G` zlatna kocka, `K` ključ, `L` lokot.
   */
  start: z
    .object({
      rows: z
        .array(z.string().regex(/^[.#IBGKL]{1,12}$/))
        .max(20)
        .meta(m('Početni redovi', 'Starting rows', { helpBs: 'Odozgo prema dnu. . prazno, # kamen, I led, B bomba, G zlato, K ključ, L lokot.', helpEn: 'Top to bottom. . empty, # stone, I ice, B bomb, G gold, K key, L lock.' })),
      garbageRows: z.number().int().min(0).max(12).meta(m('Kamenih redova ispod', 'Stone rows below', { unit: 'count', helpBs: 'Redovi kamenja sa jednom rupom (iz seeda) ispod početnih redova.', helpEn: 'Rows of stone with one gap (from the seed) below the starting rows.' })),
    })
    .default({ rows: [], garbageRows: 0 }),

  /** prepreke na tabli */
  obstacles: z
    .object({
      bombPieces: z.number().int().min(0).max(99).meta(m('Bomba: komada do eksplozije', 'Bomb: pieces until it explodes', { unit: 'count', helpBs: 'Svaki zaključan komad odbroji jedan; obriši red sa bombom prije nule. 0 = bomba ne odbrojava.', helpEn: 'Every locked piece counts one down; clear the bomb row before zero. 0 = no countdown.' })),
      goldPoints: points('Zlatna kocka (× nivo)', 'Gold block (× level)'),
      clearToWin: z.boolean().meta(m('Kraj kad nestanu prepreke', 'End when obstacles are gone', { helpBs: 'Kampanja: partija je pobijeđena kad nestanu sve prepreke (led, bomba, zlato, ključ, lokot).', helpEn: 'Campaign: the game is won once every obstacle is gone (ice, bomb, gold, key, lock).' })),
    })
    .default({ bombPieces: 12, goldPoints: 500, clearToWin: false }),

  /** boss nivo kampanje (PLAN A11): odozdo izlazi red kamenja svakih `riseSec` sekundi */
  boss: z
    .object({
      riseSec: z.number().int().min(0).max(120).meta(m('Boss: red kamenja svakih', 'Boss: stone row every', { unit: 's', helpBs: '0 = isključeno. Odozdo izađe red kamenja sa jednom rupom i digne sve.', helpEn: '0 = off. A row of stone with one gap rises from below and lifts everything.' })),
    })
    .default({ riseSec: 0 }),

  room: RoomRulesSchema,
});

export type BlocksRules = z.infer<typeof BlocksRulesSchema>;

/** Brza igra: 9 × 18, 3 min, sačuvaj uključeno, tri komada unaprijed. */
export const BLOCKS_DEFAULT_RULES: BlocksRules = {
  board: { cols: 9, rows: 18 },
  pieces: { preview: 3, hold: true },
  speed: { startMs: 800, factorPct: 85, minMs: 50, linesPerLevel: 10 },
  lock: { delayMs: 500, maxResets: 15 },
  scoring: { single: 100, double: 300, triple: 500, quad: 800, softDropPerCell: 1, hardDropPerCell: 2, comboStep: 50, perfectClear: 2000 },
  target: { lines: 0 },
  time: { limitSec: 180 },
  versus: { enabled: false, single: 0, double: 1, triple: 2, quad: 4, perfectClear: 4, comboEvery: 2 },
  race: { endMode: 'timer' },
  start: { rows: [], garbageRows: 0 },
  obstacles: { bombPieces: 12, goldPoints: 500, clearToWin: false },
  boss: { riseSec: 0 },
  room: DEFAULT_ROOM,
};

export const BlocksRuleSetSchema = ruleSetSchema('blocks', BlocksRulesSchema);
export type BlocksRuleSet = z.infer<typeof BlocksRuleSetSchema>;

/** Utrka (online, LAN): 2 min, isti niz komada za sve; dvoboj uključuje vlasnik sobe. */
export const BLOCKS_RACE_RULES: BlocksRules = { ...BLOCKS_DEFAULT_RULES, time: { limitSec: 120 } };

/** Zen: bez sata, partija traje dok se tabla ne napuni. */
export const BLOCKS_ZEN_RULES: BlocksRules = { ...BLOCKS_DEFAULT_RULES, time: { limitSec: 0 } };
