import { z } from 'zod';
import { RoomRulesSchema, ruleSetSchema } from './common';
import { DEFAULT_ROOM } from './defaults';
import { m } from './meta';

/**
 * Iks-oks (PLAN A18.4, `gameId` = 'tictac', en Tic-Tac-Toe): igra na poteze za dva igrača, tri načina.
 * - Klasik: 3 × 3, tri u nizu. Uz `fade` svaki igrač drži najviše toliko znakova (najstariji se obriše).
 * - Babuške: figure tri veličine (`nesting.perSize` od svake); veća pokrije manju (i tuđu), svoju vidljivu figuru
 *   smiješ premjestiti; broji se gornja figura. Ako premještanjem otkriješ tuđi niz, a sam nemaš niz, pobjeđuje protivnik.
 * - Tabla u tabli: 9 malih tabli; polje u kojem odigraš šalje protivnika u tu malu tablu (završena = bira slobodno),
 *   tri osvojene male table u nizu pobjeđuju; bez niza (uz `ultimate.boardsDecide`) pobjeđuje ko ima više tabli.
 * Polja: Klasik i Babuške 0–8 (red po red), Tabla u tabli 0–80 = mala tabla × 9 + polje u njoj.
 * Mjesto 0 je X (u aplikaciji narandžast), mjesto 1 je O (tirkizan).
 */

export const TictacModeSchema = z.enum(['classic', 'nesting', 'ultimate']);
export type TictacMode = z.infer<typeof TictacModeSchema>;
export const TICTAC_MODES: readonly TictacMode[] = TictacModeSchema.options;

/** Početna figura (kampanja: zagonetka iz zadane pozicije). */
export const TictacPresetSchema = z.object({
  cell: z.number().int().min(0).max(80).meta(m('Polje', 'Field')),
  seat: z.number().int().min(0).max(1).meta(m('Igrač (0 = ti)', 'Player (0 = you)')),
  /** Babuške: veličina 0 mala, 1 srednja, 2 velika (figura se uzima iz zalihe) */
  size: z.number().int().min(0).max(2).optional().meta(m('Veličina', 'Size')),
});
export type TictacPreset = z.infer<typeof TictacPresetSchema>;

export const TictacRulesSchema = z.object({
  mode: TictacModeSchema.meta(m('Način', 'Mode', { helpBs: 'Klasik, Babuške ili Tabla u tabli.', helpEn: 'Classic, Nesting or Board in Board.', lockedInRanked: true })),

  nesting: z
    .object({
      perSize: z.number().int().min(1).max(3).meta(m('Figura po veličini', 'Pieces per size', { unit: 'count', helpBs: 'Koliko figura svake veličine ima svaki igrač.', helpEn: 'How many pieces of each size each player has.', lockedInRanked: true })),
    })
    .default({ perSize: 2 })
    .meta(m('Babuške', 'Nesting')),

  ultimate: z
    .object({
      boardsDecide: z.boolean().meta(m('Više tabli pobjeđuje', 'More boards wins', { helpBs: 'Kad niko nema niz tabli, pobjeđuje ko je osvojio više malih tabli.', helpEn: 'When nobody has a line of boards, whoever won more small boards wins.', lockedInRanked: true })),
    })
    .default({ boardsDecide: true })
    .meta(m('Tabla u tabli', 'Board in Board')),

  /** ko igra prvi: 0 = X (ti u solo partiji), 1 = O */
  first: z.number().int().min(0).max(1).meta(m('Prvi igra', 'First to play', { helpBs: '0 = X, 1 = O.', helpEn: '0 = X, 1 = O.' })),

  /** Klasik: svaki igrač drži najviše toliko znakova, najstariji se obriše (0 = bez toga) */
  fade: z.number().int().min(0).max(4).meta(m('Spužva briše', 'Sponge wipes', { unit: 'count', helpBs: 'Klasik: svaki igrač drži najviše toliko znakova; sljedeći obriše najstariji. 0 = isključeno.', helpEn: 'Classic: each player keeps at most this many marks; the next one wipes the oldest. 0 = off.', lockedInRanked: true })),

  turn: z.object({
    timeSec: z.number().int().min(0).max(120).meta(m('Sat poteza', 'Turn timer', { unit: 's', helpBs: 'Kad istekne, igrač preskače potez. 0 = bez sata.', helpEn: 'When it runs out, the player skips the move. 0 = no timer.' })),
  }),

  end: z.object({
    maxMoves: z.number().int().min(9).max(200).meta(m('Najviše poteza', 'Max moves', { unit: 'count', helpBs: 'Poslije ovoliko poteza bez pobjednika partija je neriješena (Babuške i Spužva).', helpEn: 'After this many moves without a winner the game is a draw (Nesting and Sponge).' })),
  }),

  /** zadana početna pozicija (kampanja) */
  preset: z.array(TictacPresetSchema).max(40).default([]).meta(m('Početne figure', 'Starting pieces')),

  /** protivnik u solo partiji i kampanji */
  opponents: z
    .object({
      level: z.enum(['easy', 'medium', 'hard']).meta(m('Težina bota', 'Bot difficulty')),
    })
    .default({ level: 'medium' })
    .meta(m('Protivnik', 'Opponent')),

  room: RoomRulesSchema,
});

export type TictacRules = z.infer<typeof TictacRulesSchema>;

/** Osnovna pravila: Klasik, X prvi, sat 15 s u sobi. */
export const TICTAC_DEFAULT_RULES: TictacRules = {
  mode: 'classic',
  nesting: { perSize: 2 },
  ultimate: { boardsDecide: true },
  first: 0,
  fade: 0,
  turn: { timeSec: 15 },
  end: { maxMoves: 60 },
  preset: [],
  opponents: { level: 'medium' },
  room: { ...DEFAULT_ROOM, maxPlayers: 2, reconnectGraceSec: 60 },
};

/** Pravila načina (soba i solo uzimaju osnovna pravila i biraju način). */
export function withTictacMode(rules: TictacRules, mode: TictacMode): TictacRules {
  return { ...rules, mode, fade: mode === 'classic' ? rules.fade : 0 };
}

/** Solo protiv bota: bez sata poteza. */
export const TICTAC_SOLO_RULES: TictacRules = { ...TICTAC_DEFAULT_RULES, turn: { timeSec: 0 } };

export const TictacRuleSetSchema = ruleSetSchema('tictac', TictacRulesSchema);

/**
 * Rang lista Iks-oksa (PLAN A18.1): ZBIR bodova u periodu, kao Ne ljuti se i Pet u nizu.
 * Pobjeda: lak bot 5, srednji 10, težak ili čovjek 15; Tabla u tabli duplo (duža partija).
 * Neriješeno: pola, osim u Klasiku (savršen bot uvijek igra neriješeno, pa bi se bodovi skupljali bez igre).
 */
export const TICTAC_POINTS = { easy: 5, medium: 10, hard: 15, human: 15 } as const;
export type TictacOpponentKind = keyof typeof TICTAC_POINTS;

export function tictacPoints(r: { places: readonly number[]; draw: boolean }, opponent: TictacOpponentKind, seat: number, mode: TictacMode): number {
  const mine = r.places[seat];
  if (!mine) return 0;
  const k = mode === 'ultimate' ? 2 : 1;
  const v = TICTAC_POINTS[opponent] * k;
  if (r.draw) return mode === 'classic' ? 0 : Math.floor(v / 2);
  return mine === 1 ? v : 0;
}

/**
 * Bodovi nivoa kampanje: pobjeda 500 + 25 za svaki potez manje od 12, neriješeno 150,
 * osvojena mala tabla 40, pokrivena figura 20. Isto računa i aplikacija.
 */
export function tictacCampaignScore(r: { places: number[]; draw: boolean; moves: number[]; boards: number[]; covers: number[] }): number {
  const won = r.places[0] === 1 && !r.draw;
  return (won ? 500 + Math.max(0, 12 - (r.moves[0] ?? 0)) * 25 : r.draw ? 150 : 0) + (r.boards[0] ?? 0) * 40 + (r.covers[0] ?? 0) * 20;
}
