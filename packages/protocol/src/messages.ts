import { MedalTierSchema, RoomPasswordSchema, RoomSettingsSchema, BlockFitRulesSchema, HexaRulesSchema, FiveRulesSchema, TictacRulesSchema, LudoRulesSchema, BlocksRulesSchema, FreeCellRulesSchema, KockiceRulesSchema, PeaksLayoutSchema, PeaksRulesSchema, SpiderRulesSchema, SpinYambRulesSchema } from '@peakspin/rules-schema';
import { z } from 'zod';
import { VoiceClientMessageSchema, VoiceHostMessageSchema } from './voice';

/** Povećati kad se promijeni oblik poruka (host odbija stariju verziju). */
export const PROTOCOL_VERSION = 20; // 20: Ne ljuti se kartice bomba i krevet (engine v6, akcija power sa field), 19: Ne ljuti se zamke (bomba i krevet, engine v5, settings.traps) i kraj kad ostanu samo botovi (setup.bots), 18: Iks-oks (gameId tictac, soba na poteze, PLAN A18.4), 17: Pet u nizu (gameId five, soba na poteze kao Ne ljuti se, PLAN A18.3), 16: Saće (gameId hexa, PLAN A18.2), 15: Ne ljuti se, soba na poteze (gameId ludo, poruka shared: zajedničko stanje od domaćina), 14: Slagalica (gameId blockfit, PLAN A17), 13: padajući blokovi (gameId blocks, dvoboj: poruka attack, progress.heights), 12: zabavni mod (settings.fun, tease / teased / teaseAck), 11: serija partija (start.series, end.series, next) i tema domaćina (settings.hostTheme), 10: zaključana soba (šifra u join i settings, WRONG_PASSWORD), 9: postavke sobe (settings, seed po igraču) i Igraj opet (rematch), 8: glas na LAN-u (poruka voice), 2: Golf i Piramida (layout.variant, nove Peaks akcije), 3: Mahjong (shuffle), 4: FreeCell, 5: prepreke u rasporedu (A1.11) i nova pravila (A5.8: eliminacija, FreeCell buildBy/emptyColumn, Mahjong pairTimeBonusSec), 6: Kockice, 7: Spider

/**
 * Poruke između igrača i autoriteta meča (LAN host na telefonu ili online server).
 * Isti oblik za oba transporta. Polje `t` je tip poruke.
 *
 * Tok:
 *   klijent: join → (ready) → action* → leave
 *   host:    welcome, room* → start → progress* → [(eliminated) roundStandings → nextRound]* | raceEnd → end
 *   serija (A13.2): start → … → end (sa series, tabela) → [10 s ili next] → start → … → end (series.final)
 *   zabavni mod (A13.5): igrač koji je završio šalje tease → host provjeri i pošalje teased primaocima, teaseAck pošiljaocu
 *
 * Klijent igra lokalno (odmah vidi potez) i šalje svaku akciju hostu. Host je primjenjuje
 * na svoju kopiju stanja (isti engine, deterministički) i šalje ostalima samo napredak.
 */

const Id = z.string().min(1).max(64);

/**
 * Zabavni mod (PLAN A13.5): efekti koje igrač koji je završio šalje onima koji još igraju. Samo crtež i zvuk
 * kod primaoca (kiša smajlija, drmanje stola, zvuk, mrlja u uglu); nikad ne ulazi u stanje enginea ni u replay.
 */
export const TEASE_KINDS = ['emoji', 'shake', 'sound', 'blot'] as const;
export type TeaseKind = (typeof TEASE_KINDS)[number];
/** smajliji za kišu i zvukovi (truba, patka); `pick` je indeks */
export const TEASE_EMOJIS = ['😂', '🔥', '💩', '👻', '🐌'] as const;
export const TEASE_SOUNDS = ['horn', 'duck'] as const;
/** Limiti (host ih provjerava): pošiljalac jedan efekt na 3 s i najviše 15 po partiji, primalac najviše jedan u 2 s. */
export const TEASE_SENDER_GAP_MS = 3000;
export const TEASE_MAX_PER_GAME = 15;
export const TEASE_RECIPIENT_GAP_MS = 2000;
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
  /** `password`: šifra zaključane sobe (PLAN A13.1); vlasnik, pozvani i ko je već u sobi ulaze bez nje */
  z.object({ t: z.literal('join'), protocolVersion: z.number().int(), playerId: Id, name: Name, code: RoomCode, medal: MedalBadgeSchema.optional(), password: z.string().max(32).optional() }),
  z.object({ t: z.literal('ready'), ready: z.boolean() }),
  /** vlasnik sobe pokreće meč (online; na LAN-u domaćin zove RoomHost.start direktno) */
  z.object({ t: z.literal('start') }),
  z.object({ t: z.literal('action'), action: WireActionSchema }),
  z.object({ t: z.literal('ping'), id: z.number().int(), sentAt: z.number() }),
  z.object({ t: z.literal('leave') }),
  /** LAN: glas (WebRTC spajanje preko domaćina); online ide posebnim kanalom VOICE_MESSAGE, pa server ovo ignoriše */
  z.object({ t: z.literal('voice'), m: VoiceClientMessageSchema }),
  /** vlasnik sobe mijenja postavke u lobiju (LAN i privatna online soba) */
  /** `password`: nova šifra kad je `settings.visibility` 'locked' (bez polja = ostaje stara) */
  z.object({ t: z.literal('settings'), settings: RoomSettingsSchema, password: RoomPasswordSchema.optional() }),
  /** vlasnik vraća sobu u lobi poslije kraja meča: isti igrači, nova partija */
  z.object({ t: z.literal('rematch') }),
  /** serija (A13.2): vlasnik ne čeka kraj pauze, sljedeća partija kreće odmah */
  z.object({ t: z.literal('next') }),
  /** zabavni mod: efekt igraču (`to` = playerId) ili svima koji još igraju (`all`) */
  z.object({ t: z.literal('tease'), to: z.union([Id, z.literal('all')]), kind: z.enum(TEASE_KINDS), pick: z.number().int().min(0).max(9).optional() }),
]);
export type ClientMessage = z.infer<typeof ClientMessageSchema>;

// ─────────────────────────── host → klijent ───────────────────────────

export const GameIdSchema = z.enum(['peaks', 'spinyamb', 'freecell', 'kockice', 'spider', 'blocks', 'blockfit', 'ludo', 'hexa', 'five', 'tictac']);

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
  /** Padajući blokovi (PLAN A16): partija je samo seed (niz komada) */
  z.object({ gameId: z.literal('blocks'), rules: BlocksRulesSchema, setup: z.object({}).strict() }),
  /** Slagalica (PLAN A17): partija je samo seed (niz ladica) */
  z.object({ gameId: z.literal('blockfit'), rules: BlockFitRulesSchema, setup: z.object({}).strict() }),
  /** Saće (PLAN A18.2): partija je samo seed (niz ladica) */
  z.object({ gameId: z.literal('hexa'), rules: HexaRulesSchema, setup: z.object({}).strict() }),
  /**
   * Ne ljuti se (PLAN A16.8): igra na poteze sa jednim zajedničkim stanjem kod domaćina. `colors` = boja svakog mjesta,
   * `seats` = ko sjedi na kojem mjestu (postavlja domaćin pri startu; bot ima `bot` = težinu). Seed se ne šalje
   * (kocka ostaje tajna do kraja): telefon crta stanje iz poruka `shared`.
   */
  z.object({
    gameId: z.literal('ludo'),
    rules: LudoRulesSchema,
    setup: z.object({
      colors: z.array(z.number().int().min(0).max(3)).min(2).max(4),
      seats: z.array(z.object({ playerId: Id, name: Name, bot: z.enum(['easy', 'medium', 'hard']).optional() })).max(4).optional(),
      /** mjesta botova (engine v4): kad ljudi završe, partija se završi bez čekanja botova; stariji klijenti ga zanemare */
      bots: z.array(z.number().int().min(0).max(3)).max(4).optional(),
    }),
  }),
  /** Pet u nizu (PLAN A18.3): igra na poteze kao Ne ljuti se (jedno stanje kod domaćina, poruke `shared`). */
  z.object({
    gameId: z.literal('five'),
    rules: FiveRulesSchema,
    setup: z.object({
      colors: z.array(z.number().int().min(0).max(3)).min(2).max(4),
      seats: z.array(z.object({ playerId: Id, name: Name, bot: z.enum(['easy', 'medium', 'hard']).optional() })).max(4).optional(),
    }),
  }),
  /** Iks-oks (PLAN A18.4): igra na poteze za dva igrača (način u `rules.mode`). */
  z.object({
    gameId: z.literal('tictac'),
    rules: TictacRulesSchema,
    setup: z.object({
      colors: z.array(z.number().int().min(0).max(3)).length(2),
      seats: z.array(z.object({ playerId: Id, name: Name, bot: z.enum(['easy', 'medium', 'hard']).optional() })).max(2).optional(),
    }),
  }),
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
  /** Blokovi: visina svake kolone (mala tabla protivnika u dvoboju) */
  heights: z.array(z.number().int().min(0).max(40)).max(16).optional(),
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

/** Serija partija (A13.2): tabela poslije partije `game` (od 1) od `of`. */
export const SeriesRowSchema = z.object({
  playerId: Id,
  name: Name,
  place: z.number().int().min(1),
  /** bodovi ove partije */
  gameScore: z.number(),
  total: z.number(),
  /** pomak u ukupnom poretku od prošle partije (+ = gore); prva partija 0 */
  move: z.number().int(),
});
export type SeriesRow = z.infer<typeof SeriesRowSchema>;
export const SeriesTableSchema = z.object({
  game: z.number().int().min(1),
  of: z.number().int().min(1),
  rows: z.array(SeriesRowSchema),
  /** ms do sljedeće partije (vlasnik može ranije: next); zadnja partija null */
  nextInMs: z.number().nullable(),
  final: z.boolean(),
});
export type SeriesTable = z.infer<typeof SeriesTableSchema>;

export const HostErrorCodeSchema = z.enum(['VERSION', 'BAD_CODE', 'ROOM_FULL', 'ALREADY_STARTED', 'BAD_MESSAGE', 'NOT_JOINED', 'HOST_LEFT', 'WRONG_PASSWORD', 'TOO_MANY_TRIES']);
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
    /** serija (A13.2): koja je ovo partija (od 1) od koliko */
    series: z.object({ game: z.number().int().min(1), of: z.number().int().min(1) }).optional(),
    /** takmičenje na LAN-u i solo: karta sa servera; igrač uz nju šalje svoje partije na rang listu */
    ticket: z.string().max(2000).optional(),
  }),
  z.object({ t: z.literal('progress'), players: z.array(ProgressSchema) }),
  /** akcija koju je host odbio: klijent je van sinhronizacije (ne bi trebalo da se desi) */
  z.object({ t: z.literal('rejected'), code: z.string(), message: z.string(), action: WireActionSchema }),
  z.object({ t: z.literal('roundStandings'), round: z.number().int(), standings: z.array(StandingSchema), nextRoundAt: z.number().nullable() }),
  /** Spin Yamb: sljedeća runda kreće kod svih u isto vrijeme meča */
  z.object({ t: z.literal('nextRound'), at: z.number().int() }),
  /** Peaks firstClear: neko je očistio sto, partija staje kod svih */
  z.object({ t: z.literal('raceEnd'), at: z.number().int(), byPlayerId: Id }),
  /**
   * Dvoboj: protivnik `from` je obrisao redove i šalje ti `lines` sivih redova (Blokovi) ili `lines` kamenja
   * (Slagalica). Host ih ne ubacuje sam: klijent ih upiše kao svoju akciju `garbage` / `stones` (redoslijed sa
   * njegovim potezima ostaje isti kod hosta i kod njega).
   */
  z.object({ t: z.literal('attack'), from: Id, lines: z.number().int().min(1).max(40) }),
  /**
   * Igra na poteze (Ne ljuti se): stanje partije poslije akcije `i` (od 0 = početno stanje) i događaji te akcije
   * za animaciju. Stanje je bez seeda. Klijent šalje samo svoje poteze (`action`), domaćin postavlja mjesto i vrijeme.
   */
  z.object({ t: z.literal('shared'), i: z.number().int().min(0), state: z.looseObject({ status: z.string() }), events: z.array(z.looseObject({ type: z.string() })) }),
  /** Spin Yamb eliminacija (sync.elimination): ovi igrači su ispali poslije runde (akcija eliminate) */
  z.object({ t: z.literal('eliminated'), at: z.number().int(), playerIds: z.array(Id) }),
  /**
   * Kraj meča. U seriji (A13.2) dolazi poslije svake partije: `ranking` je poredak te partije, a `series` tabela
   * sa zbirom; na kraju serije (`series.final`) je `ranking` konačni poredak po zbiru.
   */
  z.object({ t: z.literal('end'), ranking: z.array(RankingRowSchema), series: SeriesTableSchema.optional() }),
  z.object({ t: z.literal('pong'), id: z.number().int(), sentAt: z.number() }),
  /** start nije prošao (nije vlasnik, premalo igrača); veza ostaje */
  z.object({ t: z.literal('startFailed'), reason: z.string() }),
  z.object({ t: z.literal('error'), code: HostErrorCodeSchema, message: z.string() }),
  /** LAN: glas (stanje i signal od domaćina) */
  z.object({ t: z.literal('voice'), m: VoiceHostMessageSchema }),
  /** zabavni mod: neko ti šalje efekt (samo crtež i zvuk) */
  z.object({ t: z.literal('teased'), from: Id, name: Name, kind: z.enum(TEASE_KINDS), pick: z.number().int().min(0).max(9).optional() }),
  /** zabavni mod: odgovor pošiljaocu; `sent` = koliko je primalaca dobilo efekt (0 = odbijeno ili svi na pauzi), `left` = preostalo u partiji */
  z.object({ t: z.literal('teaseAck'), sent: z.number().int().min(0), left: z.number().int().min(0) }),
]);
export type HostMessage = z.infer<typeof HostMessageSchema>;

export type MessageOf<U extends { t: string }, T extends U['t']> = Extract<U, { t: T }>;
