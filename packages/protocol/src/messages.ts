import { MedalTierSchema, RoomSettingsSchema, FreeCellRulesSchema, KockiceRulesSchema, PeaksLayoutSchema, PeaksRulesSchema, SpiderRulesSchema, SpinYambRulesSchema } from '@peakspin/rules-schema';
import { z } from 'zod';
import { VoiceClientMessageSchema, VoiceHostMessageSchema } from './voice';

/** Povećati kad se promijeni oblik poruka (host odbija stariju verziju). */
export const PROTOCOL_VERSION = 9; // 9: postavke sobe (settings, seed po igraču) i Igraj opet (rematch), 8: glas na LAN-u (poruka voice), 2: Golf i Piramida (layout.variant, nove Peaks akcije), 3: Mahjong (shuffle), 4: FreeCell, 5: prepreke u rasporedu (A1.11) i nova pravila (A5.8: eliminacija, FreeCell buildBy/emptyColumn, Mahjong pairTimeBonusSec), 6: Kockice, 7: Spider

/**
 * Poruke između igrača i autoriteta meča (LAN host na telefonu ili online server).
 * Isti oblik za oba transporta. Polje `t` je tip poruke.
 *
 * Tok:
 *   klijent: join → (ready) → action* → leave
 *   host:    welcome, room* → start → progress* → [(eliminated) roundStandings → nextRound]* | raceEnd → end
 *
 * Klijent igra lokalno (odmah vidi potez) i šalje svaku akciju hostu. Host je primjenjuje
 * na svoju kopiju stanja (isti engine, deterministički) i šalje ostalima samo napredak.
 */

const Id = z.string().min(1).max(64);
const Name = z.string().trim().min(1).max(24);
const RoomCode = z.string().regex(/^[A-Z0-9]{4,8}$/);

/** medalja pored imena u sobi (izabrana ili najbolja); online je postavlja server, na LAN-u je javlja telefon */
export const MedalBadgeSchema = z.object({ id: z.string().min(1).max(40), icon: z.string().min(1).max(8), tier: MedalTierSchema });
export type MedalBadge = z.infer<typeof MedalBadgeSchema>;

/** Akcija iz enginea (`type` + `at` + polja); detalje provjerava engine na hostu. */
export const WireActionSchema = z.looseObject({ type: z.string().min(1).max(32), at: z.number().int().min(0) });
export type WireAction = z.infer<typeof WireActionSchema>;

// ─────────────────────────── klijent → host ───────────────────────────

export const ClientMessageSchema = z.discriminatedUnion('t', [
  z.object({ t: z.literal('join'), protocolVersion: z.number().int(), playerId: Id, name: Name, code: RoomCode, medal: MedalBadgeSchema.optional() }),
  z.object({ t: z.literal('ready'), ready: z.boolean() }),
  /** vlasnik sobe pokreće meč (online; na LAN-u domaćin zove RoomHost.start direktno) */
  z.object({ t: z.literal('start') }),
  z.object({ t: z.literal('action'), action: WireActionSchema }),
  z.object({ t: z.literal('ping'), id: z.number().int(), sentAt: z.number() }),
  z.object({ t: z.literal('leave') }),
  /** LAN: glas (WebRTC spajanje preko domaćina); online ide posebnim kanalom VOICE_MESSAGE, pa server ovo ignoriše */
  z.object({ t: z.literal('voice'), m: VoiceClientMessageSchema }),
  /** vlasnik sobe mijenja postavke u lobiju (LAN i privatna online soba) */
  z.object({ t: z.literal('settings'), settings: RoomSettingsSchema }),
  /** vlasnik vraća sobu u lobi poslije kraja meča: isti igrači, nova partija */
  z.object({ t: z.literal('rematch') }),
]);
export type ClientMessage = z.infer<typeof ClientMessageSchema>;

// ─────────────────────────── host → klijent ───────────────────────────

export const GameIdSchema = z.enum(['peaks', 'spinyamb', 'freecell', 'kockice', 'spider']);

export const PlayerInfoSchema = z.object({
  playerId: Id,
  name: Name,
  isHost: z.boolean(),
  ready: z.boolean(),
  connected: z.boolean(),
  /** izašao iz meča (dugme Nazad, ili online istekao rok za povratak); bez polja = nije. Prekid veze bez izlaska je samo `connected: false`. */
  left: z.boolean().optional(),
  /** medalja pored imena (opciono) */
  medal: MedalBadgeSchema.optional(),
});
export type PlayerInfo = z.infer<typeof PlayerInfoSchema>;

export const RoomInfoSchema = z.object({
  code: RoomCode,
  gameId: GameIdSchema,
  status: z.enum(['lobby', 'playing', 'ended']),
  minPlayers: z.number().int(),
  maxPlayers: z.number().int(),
  players: z.array(PlayerInfoSchema),
  /** postavke sobe (svi ih vide u lobiju) */
  settings: RoomSettingsSchema.optional(),
  /** vlasnik smije mijenjati postavke i pokrenuti Igraj opet (LAN, privatna online soba) */
  editable: z.boolean().optional(),
});
export type RoomInfo = z.infer<typeof RoomInfoSchema>;

/** Pravila i setup idu u start poruci: host je autoritet, klijent ne mora imati istu verziju pravila. */
export const MatchSetupSchema = z.discriminatedUnion('gameId', [
  z.object({ gameId: z.literal('peaks'), rules: PeaksRulesSchema, setup: z.object({ layout: PeaksLayoutSchema }) }),
  z.object({ gameId: z.literal('spinyamb'), rules: SpinYambRulesSchema, setup: z.object({ streamKey: z.string().min(1) }) }),
  /** FreeCell: partija je samo seed (prazan setup) */
  z.object({ gameId: z.literal('freecell'), rules: FreeCellRulesSchema, setup: z.object({}).strict() }),
  /** Kockice (PLAN A6): partija je samo seed (prazan setup) */
  z.object({ gameId: z.literal('kockice'), rules: KockiceRulesSchema, setup: z.object({}).strict() }),
  /** Spider (PLAN A7): partija je samo seed (prazan setup) */
  z.object({ gameId: z.literal('spider'), rules: SpiderRulesSchema, setup: z.object({}).strict() }),
]);
export type MatchSetup = z.infer<typeof MatchSetupSchema>;

/** Napredak igrača kako ga vide ostali (tuđe karte i rolne se ne šalju). */
export const ProgressSchema = z.object({
  playerId: Id,
  score: z.number(),
  /** 0..1: Peaks = očišćeni dio stola, Spin Yamb = dio cilja runde, FreeCell = karte u kućama / 52, Kockice = bodovi / cilj, Spider = nizovi / 8 */
  progress: z.number().min(0).max(1),
  ended: z.boolean(),
  /** Spin Yamb: runda u kojoj je igrač i da li ju je završio */
  round: z.number().int().optional(),
  roundFinished: z.boolean().optional(),
  roundScore: z.number().optional(),
});
export type Progress = z.infer<typeof ProgressSchema>;

export const StandingSchema = z.object({
  playerId: Id,
  place: z.number().int().min(1),
  roundScore: z.number(),
  goalReached: z.boolean(),
  placementPoints: z.number(),
  totalScore: z.number(),
  totalPlacementPoints: z.number(),
});

export const RankingRowSchema = z.object({
  playerId: Id,
  name: Name,
  place: z.number().int().min(1),
  score: z.number(),
  /** Peaks: očišćeno karata; Spin Yamb: dostignuti ciljevi */
  detail: z.number().optional(),
});
export type RankingRow = z.infer<typeof RankingRowSchema>;

export const HostErrorCodeSchema = z.enum(['VERSION', 'BAD_CODE', 'ROOM_FULL', 'ALREADY_STARTED', 'BAD_MESSAGE', 'NOT_JOINED', 'HOST_LEFT']);
export type HostErrorCode = z.infer<typeof HostErrorCodeSchema>;

export const HostMessageSchema = z.discriminatedUnion('t', [
  z.object({ t: z.literal('welcome'), playerId: Id, room: RoomInfoSchema }),
  z.object({ t: z.literal('room'), room: RoomInfoSchema }),
  z.object({
    t: z.literal('start'),
    matchId: Id,
    seed: z.string().min(1),
    rulesVersion: z.number().int(),
    match: MatchSetupSchema,
    /** ms do početka meča (at = 0); negativno kad se igrač vraća u meč koji traje */
    startsInMs: z.number(),
    /**
     * Pri povratku u meč: sve akcije primijenjene na stanje ovog igrača (njegove, plus
     * nextRound/raceEnd/tick od hosta), po redu. Klijent ih ponovo odigra i ima isto stanje.
     */
    actions: z.array(WireActionSchema).optional(),
  }),
  z.object({ t: z.literal('progress'), players: z.array(ProgressSchema) }),
  /** akcija koju je host odbio: klijent je van sinhronizacije (ne bi trebalo da se desi) */
  z.object({ t: z.literal('rejected'), code: z.string(), message: z.string(), action: WireActionSchema }),
  z.object({ t: z.literal('roundStandings'), round: z.number().int(), standings: z.array(StandingSchema), nextRoundAt: z.number().nullable() }),
  /** Spin Yamb: sljedeća runda kreće kod svih u isto vrijeme meča */
  z.object({ t: z.literal('nextRound'), at: z.number().int() }),
  /** Peaks firstClear: neko je očistio sto, partija staje kod svih */
  z.object({ t: z.literal('raceEnd'), at: z.number().int(), byPlayerId: Id }),
  /** Spin Yamb eliminacija (sync.elimination): ovi igrači su ispali poslije runde (akcija eliminate) */
  z.object({ t: z.literal('eliminated'), at: z.number().int(), playerIds: z.array(Id) }),
  z.object({ t: z.literal('end'), ranking: z.array(RankingRowSchema) }),
  z.object({ t: z.literal('pong'), id: z.number().int(), sentAt: z.number() }),
  /** start nije prošao (nije vlasnik, premalo igrača); veza ostaje */
  z.object({ t: z.literal('startFailed'), reason: z.string() }),
  z.object({ t: z.literal('error'), code: HostErrorCodeSchema, message: z.string() }),
  /** LAN: glas (stanje i signal od domaćina) */
  z.object({ t: z.literal('voice'), m: VoiceHostMessageSchema }),
]);
export type HostMessage = z.infer<typeof HostMessageSchema>;

export type MessageOf<U extends { t: string }, T extends U['t']> = Extract<U, { t: T }>;
