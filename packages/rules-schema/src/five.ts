import { z } from 'zod';
import { RoomRulesSchema, ruleSetSchema } from './common';
import { DEFAULT_ROOM } from './defaults';
import { m } from './meta';

/**
 * Pet u nizu (PLAN A18.3, `gameId` = 'five', en Five in a Row): igra na poteze za 2–4 igrača.
 * Tabla nema ivica za igrača: počinje kao `board.start` × `board.start` u sredini i raste kad se igra uz rub
 * (oko svakog kamenčića ostaje `board.margin` slobodnih polja), najviše `board.max` × `board.max`.
 * Dva igrača slažu pet u nizu, tri ili četiri igrača četiri (`line.length` = 0 = samo bira).
 * Koordinate polja su (x, y) od gornjeg lijevog ugla najveće table, sredina je ((max − 1) / 2, (max − 1) / 2).
 */

/** Polje kampanje relativno na sredinu table (x desno, y dole). */
export const FiveCellSchema = z.object({
  x: z.number().int().min(-12).max(12).meta(m('x od sredine', 'x from centre')),
  y: z.number().int().min(-12).max(12).meta(m('y od sredine', 'y from centre')),
});
export type FiveCell = z.infer<typeof FiveCellSchema>;

export const FiveRulesSchema = z.object({
  board: z.object({
    start: z.number().int().min(7).max(15).meta(m('Početna tabla', 'Starting board', { unit: 'count', helpBs: 'Tabla na početku partije (neparan broj, npr. 9 = 9 × 9).', helpEn: 'Board size at the start (odd, e.g. 9 = 9 × 9).', lockedInRanked: true })),
    max: z.number().int().min(9).max(25).meta(m('Najveća tabla', 'Largest board', { unit: 'count', helpBs: 'Do koliko tabla može narasti (neparan broj).', helpEn: 'How far the board can grow (odd).', lockedInRanked: true })),
    margin: z.number().int().min(1).max(4).meta(m('Slobodno oko kamenčića', 'Free space around stones', { unit: 'count', helpBs: 'Tabla raste tako da oko svakog kamenčića ostane ovoliko polja.', helpEn: 'The board grows so this many fields stay free around every stone.', lockedInRanked: true })),
  }),

  line: z.object({
    length: z.number().int().min(0).max(6).meta(m('Dužina niza', 'Line length', { unit: 'count', helpBs: '0 = sama: dva igrača pet, tri i četiri igrača četiri.', helpEn: '0 = automatic: five for two players, four for three or four.', lockedInRanked: true })),
    overline: z.boolean().meta(m('Duži niz se računa', 'Longer lines count', { helpBs: 'Isključeno: pobjeđuje samo tačno toliko kamenčića.', helpEn: 'Off: only exactly that many stones win.', lockedInRanked: true })),
  }),

  turn: z.object({
    timeSec: z.number().int().min(0).max(120).meta(m('Sat poteza', 'Turn timer', { unit: 's', helpBs: 'Kad istekne, igrač preskače potez. 0 = bez sata.', helpEn: 'When it runs out, the player skips the move. 0 = no timer.' })),
  }),

  end: z.object({
    maxMoves: z.number().int().min(20).max(625).meta(m('Najviše poteza', 'Max moves', { unit: 'count', helpBs: 'Poslije ovoliko kamenčića bez niza partija je neriješena.', helpEn: 'After this many stones without a line the game is a draw.' })),
  }),

  /** Kampanja Turnir kamenčića: prepreke i boss (u brzoj igri i sobi prazno). */
  obstacles: z
    .object({
      stones: z.array(FiveCellSchema).max(60).meta(m('Kamenje (zauzeta polja)', 'Rocks (blocked fields)')),
      stars: z.array(FiveCellSchema).max(12).meta(m('Zvijezde', 'Stars', { helpBs: 'Ko stavi kamenčić na zvijezdu, uzme je.', helpEn: 'Whoever places a stone on a star takes it.' })),
      sand: z
        .array(FiveCellSchema.extend({ until: z.number().int().min(1).max(200).meta(m('Slobodno od poteza', 'Free from move', { unit: 'count' })) }))
        .max(40)
        .meta(m('Pijesak', 'Sand', { helpBs: 'Polje se ne smije zauzeti prije zadanog poteza.', helpEn: 'The field cannot be taken before the given move.' })),
      /** zadana početna pozicija: mjesto (0 = igrač) i polje */
      preset: z.array(FiveCellSchema.extend({ seat: z.number().int().min(0).max(3) })).max(30).meta(m('Početni kamenčići', 'Starting stones')),
    })
    .default({ stones: [], stars: [], sand: [], preset: [] })
    .meta(m('Prepreke', 'Obstacles')),

  /** boss: protivnik (mjesta osim 0) svaki n-ti svoj potez igra dva kamenčića zaredom (0 = bez toga) */
  boss: z
    .object({
      doubleEvery: z.number().int().min(0).max(20).meta(m('Bot igra dvaput svakih', 'Bot plays twice every', { unit: 'count', helpBs: 'Svaki n-ti potez bota je dupli. 0 = bez bossa.', helpEn: 'Every n-th bot move is a double move. 0 = no boss.' })),
    })
    .default({ doubleEvery: 0 })
    .meta(m('Boss', 'Boss')),

  /** protivnici u kampanji i solo partiji (broj botova i težina); soba ih bira sama */
  opponents: z
    .object({
      count: z.number().int().min(1).max(3).meta(m('Broj botova', 'Number of bots', { unit: 'count' })),
      level: z.enum(['easy', 'medium', 'hard']).meta(m('Težina botova', 'Bot difficulty')),
    })
    .default({ count: 1, level: 'medium' })
    .meta(m('Protivnici', 'Opponents')),

  room: RoomRulesSchema,
});

export type FiveRules = z.infer<typeof FiveRulesSchema>;

/** Osnovna pravila: 9 × 9 raste do 19 × 19, pet (dva igrača) ili četiri (tri i četiri), sat 10 s u sobi. */
export const FIVE_DEFAULT_RULES: FiveRules = {
  board: { start: 9, max: 19, margin: 2 },
  line: { length: 0, overline: true },
  turn: { timeSec: 10 },
  end: { maxMoves: 200 },
  obstacles: { stones: [], stars: [], sand: [], preset: [] },
  boss: { doubleEvery: 0 },
  opponents: { count: 1, level: 'medium' },
  room: { ...DEFAULT_ROOM, maxPlayers: 4, reconnectGraceSec: 60 },
};

/** Solo protiv botova: bez sata poteza. */
export const FIVE_SOLO_RULES: FiveRules = { ...FIVE_DEFAULT_RULES, turn: { timeSec: 0 } };

/** Soba (online i LAN): sat poteza 10 s. */
export const FIVE_RACE_RULES: FiveRules = FIVE_DEFAULT_RULES;

export const FiveRuleSetSchema = ruleSetSchema('five', FiveRulesSchema);

/** Dužina pobjedničkog niza za broj igrača. */
export function fiveLineLength(rules: FiveRules, players: number): number {
  return rules.line.length > 0 ? rules.line.length : players <= 2 ? 5 : 4;
}

/**
 * Rang lista Pet u nizu (PLAN A18.1): ZBIR bodova u periodu, kao Ne ljuti se. Za svakog protivnika iza tebe
 * bodovi po težini (lak bot 5, srednji 10, težak ili čovjek 15); neriješeno = pola za svakog protivnika.
 */
export const FIVE_POINTS = { easy: 5, medium: 10, hard: 15, human: 15 } as const;
export type FiveOpponentKind = keyof typeof FIVE_POINTS;

export function fivePoints(places: readonly number[], kinds: readonly FiveOpponentKind[], seat: number, draw: boolean): number {
  const mine = places[seat];
  if (!mine) return 0;
  let sum = 0;
  for (let i = 0; i < places.length; i++) {
    if (i === seat) continue;
    const v = FIVE_POINTS[kinds[i] ?? 'human'];
    if (draw) sum += Math.floor(v / 2);
    else if ((places[i] ?? 0) > mine) sum += v;
  }
  return sum;
}

/**
 * Bodovi nivoa kampanje: pobjeda 500, brža pobjeda više (+10 za svaki potez ispod 40), zvijezda 50,
 * najduži niz 10 po kamenčiću. Isto računa i aplikacija.
 */
export function fiveCampaignScore(r: { places: number[]; draw: boolean; moves: number[]; stars: number[]; longest: number[] }): number {
  const won = r.places[0] === 1 && !r.draw;
  return (won ? 500 + Math.max(0, 40 - (r.moves[0] ?? 0)) * 10 : 0) + (r.stars[0] ?? 0) * 50 + (r.longest[0] ?? 0) * 10;
}
