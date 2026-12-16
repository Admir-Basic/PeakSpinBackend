import { z } from 'zod';
import { m } from './meta';

export const GameIdSchema = z.enum(['peaks', 'spinyamb', 'freecell', 'kockice', 'spider', 'blocks', 'blockfit', 'ludo', 'hexa', 'five', 'tictac']);
export type GameId = z.infer<typeof GameIdSchema>;

/**
 * Modovi igre.
 * - campaign:   kampanja: poglavlja i nivoi (PLAN A8), svaka igra svoja
 * - quick:      solo, nasumičan layout/seed
 * - race:       sync utrka, isti seed za sve
 * - challenge:  async, isti seed, igra se kad ko stigne
 * - tournament: zakazan turnir, fiksni seedovi
 */
export const GameModeSchema = z.enum(['campaign', 'quick', 'race', 'challenge', 'tournament']);
export type GameMode = z.infer<typeof GameModeSchema>;

export const GAME_MODES: Record<GameId, readonly GameMode[]> = {
  peaks: ['campaign', 'quick', 'race', 'challenge', 'tournament'],
  spinyamb: ['campaign', 'quick', 'race', 'challenge', 'tournament'],
  freecell: ['campaign', 'quick', 'race', 'challenge', 'tournament'],
  kockice: ['campaign', 'quick', 'race', 'challenge', 'tournament'],
  spider: ['campaign', 'quick', 'race', 'challenge', 'tournament'],
  /** padajući blokovi (PLAN A16): za sada solo i utrka (kampanja faza 4, rang liste faza 5) */
  blocks: ['quick', 'race'],
  /** Slagalica (PLAN A17): solo sa rang listom i utrka; kampanja faza 5 */
  blockfit: ['quick', 'race'],
  /** Ne ljuti se (PLAN A16.8): solo protiv botova i soba na poteze (online, LAN); rang liste faza 5 */
  ludo: ['quick', 'race'],
  five: ['quick', 'race'],
  tictac: ['quick', 'race'],
  /** Saće (PLAN A18.2): solo sa rang listom, utrka, kampanja */
  hexa: ['quick', 'race'],
};

/** Modovi u kojima se dijele globalne nagrade i rejting: samo uz serversku validaciju. */
export const RANKED_MODES: readonly GameMode[] = ['tournament'];

/**
 * Boosteri (PLAN A10) u igrama osim Peaksa: +vrijeme i druga šansa. Zadano isključeni; uključuje ih
 * `withBoosters` samo za brzu igru i kampanju (utrka, turnir i izazov dana ih nemaju).
 */
export const GameBoostersSchema = z
  .object({
    enabled: z.boolean().meta(
      m('Boosteri dozvoljeni', 'Boosters allowed', {
        lockedInRanked: true,
        helpBs: 'Brza igra i kampanja ih uključuju same; ovdje se mijenja samo koliko ih ide po partiji.',
        helpEn: 'Quick play and campaign turn them on; here you only set how many per game.',
      }),
    ),
    maxPerMatch: z.object({
      addTime: z.number().int().min(0).max(10).meta(m('+ vrijeme po partiji', 'Add-time per game', { unit: 'count' })),
      undo: z.number().int().min(0).max(10).meta(m('Druga šansa po partiji', 'Second chance per game', { unit: 'count' })),
    }),
    addTimeSec: z.number().int().min(1).max(120).meta(m('+ vrijeme (booster)', 'Add-time booster', { unit: 's' })),
  })
  .default({ enabled: false, maxPerMatch: { addTime: 1, undo: 1 }, addTimeSec: 15 })
  .meta(m('Boosteri', 'Boosters'));
export type GameBoosters = z.infer<typeof GameBoostersSchema>;

export const RoomRulesSchema = z.object({
  minPlayers: z.number().int().min(2).max(6).meta(m('Min. igrača u sobi', 'Min players per room', { unit: 'players' })),
  maxPlayers: z.number().int().min(2).max(6).meta(m('Max. igrača u sobi', 'Max players per room', { unit: 'players' })),
  reconnectGraceSec: z
    .number()
    .int()
    .min(0)
    .max(300)
    .meta(
      m('Vrijeme za povratak', 'Reconnect grace', {
        unit: 's',
        helpBs: 'Koliko sekundi igrač ima da se vrati u sync meč prije nego mu se rezultat zamrzne.',
        helpEn: 'Seconds a player has to reconnect before their result is frozen.',
      }),
    ),
  leaveCountsAsLoss: z.boolean().meta(m('Napuštanje = poraz', 'Leaving counts as loss')),
});
export type RoomRules = z.infer<typeof RoomRulesSchema>;

export const RuleSetStatusSchema = z.enum(['draft', 'published', 'archived']);

/**
 * Na šta se RuleSet odnosi. Kod rješavanja pravila za meč pobjeđuje
 * najspecifičniji: event > groupPreset > modes > global.
 */
export const RuleSetTargetSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('global') }),
  z.object({ type: z.literal('modes'), modes: z.array(GameModeSchema).min(1) }),
  z.object({ type: z.literal('event'), eventId: z.string().min(1) }),
  /** Preset koji admin grupe može izabrati za interni turnir (ne može ga mijenjati). */
  z.object({ type: z.literal('groupPreset'), presetKey: z.string().min(1) }),
]);
export type RuleSetTarget = z.infer<typeof RuleSetTargetSchema>;

export const TARGET_PRIORITY: Record<RuleSetTarget['type'], number> = {
  event: 3,
  groupPreset: 2,
  modes: 1,
  global: 0,
};

/** Omotač oko pravila jedne igre. Objavljena verzija je nepromjenjiva. */
export function ruleSetSchema<G extends GameId, R extends z.ZodType>(game: G, rules: R) {
  return z.object({
    id: z.string().min(1),
    game: z.literal(game),
    /** raste za 1 sa svakom objavom; meč pamti verziju s kojom je počeo */
    version: z.number().int().min(1),
    status: RuleSetStatusSchema,
    name: z.string().min(1),
    target: RuleSetTargetSchema,
    validFrom: z.iso.datetime().optional(),
    validTo: z.iso.datetime().optional(),
    /** sha256 kanonskog JSON-a pravila; ide u replay */
    rulesHash: z.string().optional(),
    rules,
  });
}
