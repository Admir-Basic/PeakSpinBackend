import { z } from 'zod';
import { RoomRulesSchema, ruleSetSchema } from './common';
import { DEFAULT_ROOM } from './defaults';
import { m } from './meta';

/**
 * Ne ljuti se čovječe (PLAN A16.4, A16.8): igra na poteze za 2–4 igrača, 4 figure, jedna kocka.
 * Osnovna tabla je plus (krst od 40 polja); drugi oblici (krug, šestougao, planinska staza) dolaze kasnije
 * kroz `board.shape`, a engine radi sa opštim opisom table (`ludoBoard`).
 */
export const LudoRulesSchema = z.object({
  board: z.object({
    shape: z.enum(['plus']).meta(
      m('Oblik table', 'Board shape', {
        helpBs: 'Plus je klasičan krst od 40 polja. Ostali oblici dolaze kao dodaci.',
        helpEn: 'Plus is the classic cross with 40 fields. Other shapes come later as add-ons.',
        lockedInRanked: true,
      }),
    ),
  }),

  pieces: z.object({
    count: z.number().int().min(1).max(4).meta(m('Figura po igraču', 'Pieces per player', { unit: 'count', lockedInRanked: true })),
  }),

  start: z.object({
    exitOn: z.enum(['six', 'oneOrSix']).meta(
      m('Izlazak iz kolibe', 'Leaving the base', {
        helpBs: 'Koji broj izvodi figuru iz kolibe na startno polje.',
        helpEn: 'Which roll brings a piece out of the base onto the start field.',
        lockedInRanked: true,
      }),
    ),
    threeTries: z.boolean().meta(
      m('Tri bacanja kad nema figure na stazi', 'Three tries with no piece out', {
        helpBs: 'Ko nema nijednu figuru koja se može pomjeriti, baca do tri puta da dobije izlazak.',
        helpEn: 'A player with no movable piece rolls up to three times to get out.',
        lockedInRanked: true,
      }),
    ),
    mustExit: z.boolean().meta(
      m('Izlazak je obavezan', 'Must leave the base', {
        helpBs: 'Kad bacanje izvodi figuru, a start je slobodan, igrač mora izvesti figuru.',
        helpEn: 'When the roll can bring a piece out and the start is free, the player must do it.',
      }),
    ),
    mustClearStart: z.boolean().meta(
      m('Start se mora osloboditi', 'Must clear the start', {
        helpBs: 'Dok su figure u kolibi, figura na svom startu mora prva krenuti (ako može).',
        helpEn: 'While pieces wait in the base, a piece on its own start must move first (if it can).',
      }),
    ),
  }),

  dice: z.object({
    sixAgain: z.boolean().meta(m('Šestica baca ponovo', 'Six rolls again', { lockedInRanked: true })),
    sixLimit: z
      .number()
      .int()
      .min(1)
      .max(5)
      .meta(
        m('Najviše šestica zaredom', 'Max sixes in a row', {
          unit: 'count',
          helpBs: 'Poslije ovoliko šestica zaredom igrač odigra zadnju i potez ide dalje.',
          helpEn: 'After this many sixes in a row the player moves once more and the turn passes.',
          lockedInRanked: true,
        }),
      ),
  }),

  capture: z.object({
    mustCapture: z.boolean().meta(
      m('Jedenje je obavezno', 'Capturing is mandatory', {
        helpBs: 'Kad igrač može pojesti tuđu figuru, mora.',
        helpEn: 'When a player can capture, they must.',
      }),
    ),
    safeStart: z.boolean().meta(
      m('Startna polja su sigurna', 'Start fields are safe', {
        helpBs: 'Figura na svom startnom polju ne može biti pojedena.',
        helpEn: 'A piece on its own start field cannot be captured.',
      }),
    ),
  }),

  home: z.object({
    exactRoll: z.boolean().meta(
      m('Tačan broj za kućicu', 'Exact roll into the home', {
        helpBs: 'Isključeno: veći broj staje na zadnje slobodno mjesto u kućici.',
        helpEn: 'Off: a larger roll stops at the last free home spot.',
      }),
    ),
    jumpInHome: z.boolean().meta(
      m('Preskakanje u kućici', 'Jumping inside the home', {
        helpBs: 'Smije li figura u kućici preskočiti svoju figuru.',
        helpEn: 'Whether a piece in the home may jump over its own piece.',
      }),
    ),
  }),

  turn: z.object({
    timeSec: z
      .number()
      .int()
      .min(0)
      .max(120)
      .meta(
        m('Sat poteza', 'Turn timer', {
          unit: 's',
          helpBs: 'Kad istekne, igra se sam zadani potez. 0 = bez sata.',
          helpEn: 'When it runs out, a default move is played. 0 = no timer.',
        }),
      ),
  }),

  end: z.object({
    mode: z.enum(['firstFinish', 'ranking']).meta(
      m('Kraj partije', 'Game end', {
        helpBs: 'firstFinish: prvi koji dovede sve figure pobjeđuje i partija staje. ranking: igra se dok svi osim jednog ne završe.',
        helpEn: 'firstFinish: the first to bring all pieces home wins and the game stops. ranking: play until all but one finish.',
      }),
    ),
  }),

  /** soba na poteze (faza 3): 2–4 mjesta; prazna mjesta mogu popuniti botovi (postavke sobe) */
  room: RoomRulesSchema,
});

export type LudoRules = z.infer<typeof LudoRulesSchema>;
export type LudoBoardShape = LudoRules['board']['shape'];

/** Klasična pravila: plus, 4 figure, izlazak na 6, šestica baca ponovo (najviše 3), tri bacanja, sat 15 s. */
export const LUDO_DEFAULT_RULES: LudoRules = {
  board: { shape: 'plus' },
  pieces: { count: 4 },
  start: { exitOn: 'six', threeTries: true, mustExit: true, mustClearStart: true },
  dice: { sixAgain: true, sixLimit: 3 },
  capture: { mustCapture: false, safeStart: false },
  home: { exactRoll: true, jumpInHome: false },
  turn: { timeSec: 15 },
  end: { mode: 'ranking' },
  room: { ...DEFAULT_ROOM, maxPlayers: 4, reconnectGraceSec: 60 },
};

/** Solo protiv botova i Zen: bez sata poteza. */
export const LUDO_SOLO_RULES: LudoRules = { ...LUDO_DEFAULT_RULES, turn: { timeSec: 0 } };

/** Soba (online i LAN): klasična pravila sa satom poteza 15 s. */
export const LUDO_RACE_RULES: LudoRules = LUDO_DEFAULT_RULES;

export const LudoRuleSetSchema = ruleSetSchema('ludo', LudoRulesSchema);

/** Mjesta za stolom po broju igrača: dva sjede jedan naspram drugog (zelena i žuta). */
export function ludoColors(n: number): number[] {
  return n <= 2 ? [0, 2] : n === 3 ? [0, 1, 2] : [0, 1, 2, 3];
}
