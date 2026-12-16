import { ludoBotAction, type LudoBotLevel } from '@peakspin/bots';
import { LudoEngine, boardOf, type LudoAction, type LudoEvent, type LudoState } from '@peakspin/engine-ludo';
import { BlockFitEngine, type BlockFitAction, type BlockFitEvent, type BlockFitState } from '@peakspin/engine-blockfit';
import { HexaEngine, type HexaAction, type HexaEvent, type HexaState } from '@peakspin/engine-hexa';
import { BlocksEngine, columnHeights, type BlocksAction, type BlocksEvent, type BlocksState } from '@peakspin/engine-blocks';
import { FreeCellEngine, homeCards, type FreeCellAction, type FreeCellState } from '@peakspin/engine-freecell';
import { KockiceEngine, type KockiceAction, type KockiceState } from '@peakspin/engine-kockice';
import { SpiderEngine, type SpiderAction, type SpiderState } from '@peakspin/engine-spider';
import { PeaksEngine, type PeaksAction, type PeaksState } from '@peakspin/engine-peaks';
import {
  SpinYambEngine,
  hasFinishedRound,
  isRoundFinishedForAll,
  nextRoundStartAt,
  raceRanking,
  roundStandings,
  timerDeadline,
  type RacePlayer,
  type SpinYambAction,
  type SpinYambState,
} from '@peakspin/engine-spinyamb';
import {
  PROTOCOL_VERSION,
  TEASE_MAX_PER_GAME,
  TEASE_RECIPIENT_GAP_MS,
  TEASE_SENDER_GAP_MS,
  type ClientMessage,
  type HostErrorCode,
  type HostMessage,
  type IceServer,
  type MedalBadge,
  type MatchSetup,
  type PlayerInfo,
  type Progress,
  type RankingRow,
  type RoomInfo,
  type SeriesRow,
  type SeriesTable,
  type WireAction,
} from '@peakspin/protocol';
import { LUDO_POWERS, ludoColors, playerSeed, type LudoOpponentKind, type LudoPower, seriesGameSettings, seriesGames, type RoomSettings } from '@peakspin/rules-schema';
import type { Clock } from './clock';

/** Veza prema jednom klijentu (TCP socket, loopback, kasnije Colyseus klijent). */
export interface PeerLink {
  send(msg: HostMessage): void;
  close(): void;
}

/** Ono što transport javlja sobi za jednu vezu. */
export interface PeerHandle {
  receive(msg: ClientMessage): void;
  closed(): void;
}

type GameState = PeaksState | SpinYambState | FreeCellState | KockiceState | SpiderState | BlocksState | BlockFitState | HexaState;

interface Slot {
  playerId: string;
  name: string;
  isHost: boolean;
  ready: boolean;
  peer: Peer | null;
  state: GameState | null;
  /** sve akcije primijenjene na stanje ovog igrača (bez start), za povratak u meč */
  log: WireAction[];
  /** izašao iz meča (ostali dobiju obavijest) */
  left?: boolean;
  medal?: MedalBadge;
}

interface Peer {
  link: PeerLink;
  slot: Slot | null;
}

export interface RoomHostOptions {
  code: string;
  matchId: string;
  seed: string;
  rulesVersion: number;
  match: MatchSetup;
  /** vlasnik sobe; ako nije zadan (online), vlasnik postaje prvi igrač koji uđe */
  hostPlayerId?: string;
  clock: Clock;
  /** odbrojavanje prije starta (ms); default: Spin Yamb sync.countdownSec, Peaks 3 s */
  countdownMs?: number;
  /** koliko host čeka iza roka prije nego sam pošalje tick igraču (ms) */
  tickGraceMs?: number;
  /** koliko akcija smije biti "ispred" sata hosta (razlika satova, kašnjenje) */
  aheadToleranceMs?: number;
  /** javlja UI-ju hosta promjene sobe */
  onChange?: (room: RoomInfo) => void;
  /**
   * Glas na LAN-u: domaćin prenosi WebRTC spajanje (offer / answer / ICE) između svih u sobi.
   * Online soba ga nema (server ima svoj kanal sa provjerom grupe), pa se poruke `voice` tamo ignorišu.
   */
  voice?: { iceServers: IceServer[] };
  /** postavke sobe (lobi ih pokazuje svima); `sameDeal: false` = svaki igrač ima svoj seed */
  settings?: RoomSettings;
  /** vlasnik smije mijenjati postavke i pokrenuti Igraj opet (LAN, privatna online soba) */
  editable?: boolean;
  /**
   * nove postavke → nova partija (pravila, raspored); null = ne prihvata.
   * `game`: partija serije (A13.2) sa seedom te partije (raspored iz `seriesLayout`); bez njega = lobi / obična utrka.
   */
  configure?: (settings: RoomSettings, game?: { index: number; of: number; seed: string }) => MatchSetup | null;
  /** Igraj opet: novi seed i id meča (isti igrači, nova partija) */
  onRematch?: () => { seed: string; matchId: string };
  /** kraj meča: poredak i replay svakog igrača (server ih verifikuje i čuva) */
  onEnd?: (ranking: RankingRow[], replays: MatchReplay[]) => void;
}

/** Replay jednog igrača iz meča (akcije koje je host primijenio, uključujući start). */
export interface MatchReplay {
  playerId: string;
  name: string;
  actions: WireAction[];
  claimedResult: unknown;
  /** seed ovog igrača kad nije isti za sve (postavka "svako svoje dijeljenje") */
  seed?: string;
}

const HOST_ONLY = new Set(['start', 'nextRound', 'raceEnd', 'eliminate']);

/** Ne ljuti se: koliko bot čeka prije bacanja / poteza (poslije animacije prethodnog poteza na telefonima). */
export const LUDO_BOT_ROLL_MS = 900;
export const LUDO_BOT_MOVE_MS = 700;

/**
 * Koliko telefoni animiraju događaje jednog poteza (kocka, figura polje po polje, jedenje); domaćin toliko čeka
 * prije poteza bota ili isteka sata, da igrač vidi šta se desilo. Isti brojevi kao u `LudoScreen`.
 */
export function ludoAnimMs(events: readonly { type: string; path?: readonly number[] }[]): number {
  let ms = 0;
  for (const e of events) {
    if (e.type === 'rolled') ms += 650;
    if (e.type === 'moved') ms += Math.max(1, e.path?.length ?? 1) * 150 + 120;
    if (e.type === 'captured') ms += 560;
    // Zabava: uzeto pojačanje, iskorišteno pojačanje, preskočen potez
    if (e.type === 'powerPicked') ms += 500;
    if (e.type === 'powerUsed') ms += 600;
    if (e.type === 'skipped') ms += 700;
  }
  return ms;
}

type LudoSeat = { playerId: string; name: string; bot?: LudoBotLevel };

/** Serija (A13.2): pauza sa tabelom između partija (vlasnik može ranije, poruka next). */
export const SERIES_PAUSE_MS = 10_000;

/** Zaključana soba: pogrešne šifre po igraču i ukupno u minuti, poslije toga TOO_MANY_TRIES. */
const PASSWORD_TRIES_PER_PLAYER = 5;
const PASSWORD_TRIES_PER_ROOM = 30;
const PASSWORD_WINDOW_MS = 60_000;

/**
 * Autoritet jednog meča: LAN host na telefonu (kasnije i Colyseus soba na serveru).
 * Čist TS bez I/O: poruke ulaze kroz PeerHandle, izlaze kroz PeerLink, vrijeme kroz Clock.
 *
 * Svaki igrač ima svoje engine stanje na hostu. Klijent igra lokalno i šalje akcije,
 * host ih primijeni (isti engine, isti rezultat) i šalje svima napredak.
 * Spin Yamb: sinhronizovane runde (sync.ts). Peaks: utrka (timer ili firstClear).
 */
export class RoomHost {
  readonly code: string;
  private _match: MatchSetup;
  private _seed: string;
  private _matchId: string;
  private _settings: RoomSettings | undefined;
  private readonly o: RoomHostOptions;
  private readonly clock: Clock;
  private readonly slots = new Map<string, Slot>();
  private readonly peers = new Set<Peer>();
  private _status: RoomInfo['status'] = 'lobby';
  private matchStartWall = 0;
  private readonly countdownMs: number;
  private readonly graceMs: number;
  private timers = new Set<unknown>();
  private ranking: RankingRow[] | null = null;

  // Spin Yamb sinhronizovane runde
  private round = 1;
  private roundHandled = false;
  private pendingNextAt: number | null = null;
  private commitTimer: unknown = null;
  /** zadnja tabela poretka dok traje pauza (za igrača koji se vrati usred pauze) */
  private lastStandings: HostMessage | null = null;
  // Peaks firstClear
  private raceEnded = false;
  /** glas (LAN): ko je uključio glas i da li je utišan */
  private readonly voiceOn = new Map<string, { muted: boolean }>();
  /** šifra zaključane sobe (PLAN A13.1): samo u memoriji hosta, ne ide u RoomInfo ni na listu */
  private password: string | null = null;
  /** ko smije ući bez šifre: već bio u sobi, pozvan (online), ili je šifru jednom upisao tačno */
  private readonly admitted = new Set<string>();
  /** vremena pogrešnih pokušaja (po igraču i za cijelu sobu) */
  private readonly wrongTries = new Map<string, number[]>();
  private roomWrongTries: number[] = [];
  // serija partija (A13.2)
  private seriesIndex = 0;
  /** zbir po igraču (ostaje i kad igrač izađe) */
  private readonly seriesTotals = new Map<string, { name: string; total: number; detail: number }>();
  private seriesPrev = new Map<string, number>();
  /** pauza između partija: tabela je poslana, čeka se sljedeća partija */
  private between = false;
  /** zadnja poruka end (sa tabelom serije) za igrača koji se vrati */
  private lastEnd: HostMessage | null = null;
  /** zabavni mod (A13.5): po pošiljaocu zadnji efekt i broj u partiji, po primaocu zadnji primljeni (sat hosta) */
  private teaseSent = new Map<string, { at: number; count: number }>();
  private teasedAt = new Map<string, number>();
  // Ne ljuti se (PLAN A16.8): jedno zajedničko stanje za sve, mjesta (ljudi i botovi), sat poteza / bot
  private ludo: LudoState | null = null;
  private ludoLog: WireAction[] = [];
  private ludoSeats: LudoSeat[] = [];
  private ludoTimer: unknown = null;

  constructor(o: RoomHostOptions) {
    this.o = o;
    this.code = o.code;
    this.clock = o.clock;
    this._match = RoomHost.normalize(o.match);
    this._seed = o.seed;
    this._matchId = o.matchId;
    this._settings = o.settings;
    this.countdownMs = o.countdownMs ?? (this._match.gameId === 'spinyamb' ? this._match.rules.sync.countdownSec * 1000 : 3000);
    this.graceMs = o.tickGraceMs ?? 1500;
  }

  /** u multiplayeru tajmer runde kreće sa početkom runde, da svi imaju isto vrijeme */
  private static normalize(m: MatchSetup): MatchSetup {
    return m.gameId === 'spinyamb' ? { ...m, rules: { ...m.rules, timer: { ...m.rules.timer, startsOn: 'roundStart' } } } : m;
  }

  get match(): MatchSetup {
    return this._match;
  }

  get settings(): RoomSettings | undefined {
    return this._settings;
  }

  /** zaključana soba: novi igrači ulaze samo sa šifrom */
  get locked(): boolean {
    return this._settings?.visibility === 'locked' && this.password !== null;
  }

  /** Igrač ulazi bez šifre (online: pozivnica od nekog iz sobe, ili je server već provjerio šifru). */
  admit(playerId: string) {
    this.admitted.add(playerId);
  }

  /**
   * Provjera šifre za novog igrača. Tačna šifra ga upiše (ponovni ulaz bez šifre); pogrešna se broji,
   * pa poslije 5 pogrešnih u minuti (ili 30 za cijelu sobu) slijedi TOO_MANY_TRIES dok minuta ne prođe.
   */
  checkPassword(playerId: string, password: string | undefined): 'WRONG_PASSWORD' | 'TOO_MANY_TRIES' | null {
    if (!this.locked || this.admitted.has(playerId)) return null;
    const now = this.clock.now();
    const recent = (this.wrongTries.get(playerId) ?? []).filter((t) => now - t < PASSWORD_WINDOW_MS);
    this.roomWrongTries = this.roomWrongTries.filter((t) => now - t < PASSWORD_WINDOW_MS);
    if (recent.length >= PASSWORD_TRIES_PER_PLAYER || this.roomWrongTries.length >= PASSWORD_TRIES_PER_ROOM) return 'TOO_MANY_TRIES';
    if (password !== undefined && password.trim() === this.password) {
      this.wrongTries.delete(playerId);
      this.admitted.add(playerId);
      return null;
    }
    recent.push(now);
    this.roomWrongTries.push(now);
    this.wrongTries.set(playerId, recent);
    return 'WRONG_PASSWORD';
  }

  /** seed igrača: isti za sve ili svoj (postavka sobe) */
  seedFor(playerId: string): string {
    return playerSeed(this._seed, playerId, this._settings?.sameDeal);
  }

  // ─────────────────────────── veze ───────────────────────────

  attach(link: PeerLink): PeerHandle {
    const peer: Peer = { link, slot: null };
    this.peers.add(peer);
    return {
      receive: (msg) => this.receive(peer, msg),
      closed: () => this.peerClosed(peer),
    };
  }

  /**
   * Najmanje ljudi za start. Ne ljuti se sa botovima u privatnoj / LAN sobi: dovoljan je i jedan (prazna mjesta
   * popune botovi); javni meč i dalje čeka drugog čovjeka.
   */
  private get minPlayers(): number {
    return this.match.gameId === 'ludo' && this._settings?.bots && this.o.editable ? 1 : this.match.rules.room.minPlayers;
  }

  /** Ne ljuti se: soba prima najviše onoliko ljudi koliko je mjesta za stolom (`settings.seats`). */
  private get maxPlayers(): number {
    const max = this.match.rules.room.maxPlayers;
    return this.match.gameId === 'ludo' && this._settings?.seats ? Math.min(max, this._settings.seats) : max;
  }

  get info(): RoomInfo {
    return {
      code: this.code,
      gameId: this.match.gameId,
      status: this._status,
      minPlayers: this.minPlayers,
      maxPlayers: this.maxPlayers,
      players: [...this.slots.values()].map(
        (s): PlayerInfo => ({ playerId: s.playerId, name: s.name, isHost: s.isHost, ready: s.ready, connected: s.peer !== null, ...(s.left ? { left: true } : {}), ...(s.medal ? { medal: s.medal } : {}) }),
      ),
      ...(this._settings ? { settings: this._settings } : {}),
      ...(this.o.editable ? { editable: true } : {}),
    };
  }

  /** ms meča po satu hosta (0 = start, negativno tokom odbrojavanja) */
  elapsed(): number {
    return this.clock.now() - this.matchStartWall;
  }

  private receive(peer: Peer, msg: ClientMessage) {
    if (msg.t === 'ping') return peer.link.send({ t: 'pong', id: msg.id, sentAt: msg.sentAt });
    if (msg.t === 'join') return this.join(peer, msg);
    const slot = peer.slot;
    if (!slot) return this.fail(peer, 'NOT_JOINED', 'Prvo join');
    if (msg.t === 'ready') return this.setReady(slot, msg.ready);
    if (msg.t === 'start') {
      const err = slot.isHost ? this.start() : 'NOT_HOST';
      if (err) peer.link.send({ t: 'startFailed', reason: err });
      return;
    }
    if (msg.t === 'action') return this.onAction(slot, msg.action);
    if (msg.t === 'leave') return this.leave(slot);
    if (msg.t === 'voice') return this.onVoice(slot, msg.m);
    if (msg.t === 'tease') return this.onTease(slot, msg);
    if (msg.t === 'settings') {
      const err = slot.isHost ? this.changeSettings(msg.settings, msg.password) : 'NOT_HOST';
      if (err) peer.link.send({ t: 'startFailed', reason: err });
      return;
    }
    if (msg.t === 'next') {
      const err = slot.isHost ? this.nextGame() : 'NOT_HOST';
      if (err) peer.link.send({ t: 'startFailed', reason: err });
      return;
    }
    if (msg.t === 'rematch') {
      const err = slot.isHost ? this.rematch() : 'NOT_HOST';
      if (err) peer.link.send({ t: 'startFailed', reason: err });
      return;
    }
  }

  /**
   * Vlasnik mijenja postavke u lobiju: nova partija po njima (pravila, raspored), svi vide promjenu.
   * Zaključana soba traži šifru (nova ili ostaje stara); druga vidljivost je briše. Ko je već u sobi ostaje.
   */
  changeSettings(settings: RoomSettings, password?: string): string | null {
    if (!this.o.editable || !this.o.configure) return 'NOT_EDITABLE';
    if (this._status !== 'lobby') return 'NOT_IN_LOBBY';
    const pw = settings.visibility === 'locked' ? (password?.trim() || this.password) : null;
    if (settings.visibility === 'locked' && !pw) return 'NO_PASSWORD';
    const m = this.o.configure(settings);
    if (!m) return 'BAD_SETTINGS';
    this._match = RoomHost.normalize(m);
    this._settings = settings;
    this.password = pw;
    if (pw !== null) for (const s of this.slots.values()) this.admitted.add(s.playerId);
    this.broadcastRoom();
    return null;
  }

  /**
   * Igraj opet: poslije kraja meča soba se vraća u lobi sa istim igračima (ko je izašao ili nije povezan
   * ispada), novim seedom i novom partijom po istim postavkama. Vlasnik onda pokreće kao i prvi put.
   */
  rematch(): string | null {
    if (!this.o.editable) return 'NOT_EDITABLE';
    if (this._status !== 'ended') return 'NOT_ENDED';
    for (const t of this.timers) this.clock.clearTimeout(t);
    this.timers.clear();
    if (this.commitTimer !== null) this.clock.clearTimeout(this.commitTimer);
    this.commitTimer = null;
    const next = this.o.onRematch?.();
    if (next) {
      this._seed = next.seed;
      this._matchId = next.matchId;
    }
    if (this._settings && this.o.configure) {
      const m = this.o.configure(this._settings);
      if (m) this._match = RoomHost.normalize(m);
    }
    for (const s of [...this.slots.values()]) {
      if (!s.peer || s.left) {
        this.slots.delete(s.playerId);
        continue;
      }
      s.state = null;
      s.log = [];
      s.ready = false;
    }
    if (![...this.slots.values()].some((s) => s.isHost)) {
      const first = this.slots.values().next().value;
      if (first) first.isHost = true;
    }
    this.ranking = null;
    this.round = 1;
    this.roundHandled = false;
    this.pendingNextAt = null;
    this.lastStandings = null;
    this.raceEnded = false;
    this.ludo = null;
    this.ludoLog = [];
    this.ludoSeats = [];
    this.ludoTimer = null;
    this.resetSeries();
    this._status = 'lobby';
    this.broadcastRoom();
    return null;
  }

  private fail(peer: Peer, code: HostErrorCode, message: string) {
    peer.link.send({ t: 'error', code, message });
    peer.link.close();
    this.peers.delete(peer);
  }

  private join(peer: Peer, msg: Extract<ClientMessage, { t: 'join' }>) {
    if (msg.protocolVersion !== PROTOCOL_VERSION) return this.fail(peer, 'VERSION', `Host ima protokol v${PROTOCOL_VERSION}`);
    if (msg.code !== this.code) return this.fail(peer, 'BAD_CODE', 'Pogrešan kod sobe');

    let slot = this.slots.get(msg.playerId);
    if (!slot) {
      if (this._status !== 'lobby') return this.fail(peer, 'ALREADY_STARTED', 'Meč je već počeo');
      if (this.slots.size >= this.maxPlayers) return this.fail(peer, 'ROOM_FULL', 'Soba je puna');
      const isHost = this.o.hostPlayerId !== undefined ? msg.playerId === this.o.hostPlayerId : this.slots.size === 0;
      if (!isHost) {
        const err = this.checkPassword(msg.playerId, msg.password);
        if (err) return this.fail(peer, err, err === 'WRONG_PASSWORD' ? 'Pogrešna šifra' : 'Previše pokušaja, pokušaj za minutu');
      }
      this.admitted.add(msg.playerId);
      slot = { playerId: msg.playerId, name: msg.name, isHost, ready: false, peer: null, state: null, log: [] };
      this.slots.set(slot.playerId, slot);
    }
    // povratak: nova veza zamjenjuje staru
    if (slot.peer && slot.peer !== peer) {
      slot.peer.slot = null;
      slot.peer.link.close();
      this.peers.delete(slot.peer);
    }
    slot.peer = peer;
    peer.slot = slot;
    slot.left = false;
    slot.medal = msg.medal;

    peer.link.send({ t: 'welcome', playerId: slot.playerId, room: this.info });
    if (this._status !== 'lobby' && (slot.state || (this.ludo && this.ludoSeatOf(slot.playerId) >= 0))) {
      peer.link.send(this.startMessage(slot, true));
      // igra na poteze: trenutno stanje bez animacije; ako je na potezu, bot više ne igra umjesto njega
      if (this.ludo) {
        peer.link.send(this.ludoMessage([]));
        if (this._status === 'playing') this.ludoSchedule([]);
      }
      peer.link.send({ t: 'progress', players: this.progressAll() });
      if (this.lastStandings && this.pendingNextAt !== null) peer.link.send(this.lastStandings);
      if (this.ranking) peer.link.send(this.lastEnd ?? { t: 'end', ranking: this.ranking });
    }
    this.broadcastRoom();
  }

  private peerClosed(peer: Peer) {
    this.peers.delete(peer);
    const slot = peer.slot;
    if (!slot || slot.peer !== peer) return;
    slot.peer = null;
    this.voiceOn.delete(slot.playerId);
    // u lobiju se igrač briše; u meču ostaje (može se vratiti), a host ga tiče na isteku roka
    if (this._status === 'lobby') this.removeFromLobby(slot);
    this.broadcastRoom();
    this.checkIntermissionReady();
    // igra na poteze: bez veze igra bot (dok se ne vrati)
    if (this.ludo && this._status === 'playing' && this.ludo.current === this.ludoSeatOf(slot.playerId)) this.ludoSchedule([]);
  }

  /** U lobiju: igrač izlazi; ako je bio vlasnik (online), vlasništvo prelazi na sljedećeg. */
  private removeFromLobby(slot: Slot) {
    this.slots.delete(slot.playerId);
    if (slot.isHost && this.o.hostPlayerId === undefined) {
      const next = this.slots.values().next().value;
      if (next) next.isHost = true;
    }
  }

  /**
   * Online: igrač se nije vratio u roku (`reconnectGraceSec`), pa je za ostale izašao.
   * Stanje mu ostaje kakvo jeste (bez predaje); host ga i dalje vodi do kraja meča.
   */
  markLeft(playerId: string) {
    const slot = this.slots.get(playerId);
    if (!slot || slot.peer || slot.left || this._status === 'lobby') return;
    slot.left = true;
    this.broadcastRoom();
  }

  /** mjesta za stolom (Ne ljuti se): ko sjedi gdje, ljudi i botovi */
  get seats(): readonly LudoSeat[] {
    return this.ludoSeats;
  }

  private leave(slot: Slot) {
    this.voiceOn.delete(slot.playerId);
    if (this._status !== 'lobby') slot.left = true;
    if (this._status === 'playing' && slot.state) this.applyFor(slot, { type: 'forfeit', at: this.clampAt(slot, this.elapsed()) });
    const peer = slot.peer;
    if (peer) {
      peer.slot = null;
      slot.peer = null;
      peer.link.close();
      this.peers.delete(peer);
    }
    if (this._status === 'lobby') this.removeFromLobby(slot);
    this.broadcastRoom();
    // igra na poteze: mjesto preuzima bot
    if (this.ludo && this._status === 'playing') return this.ludoSchedule([]);
    this.afterChange();
  }

  private setReady(slot: Slot, ready: boolean) {
    slot.ready = ready;
    this.broadcastRoom();
    this.checkIntermissionReady();
  }

  // ─────────────────────────── start ───────────────────────────

  /** Host (UI) pokreće meč. Vraća razlog ako ne može. */
  start(): string | null {
    if (this._status !== 'lobby') return 'NOT_IN_LOBBY';
    const connected = [...this.slots.values()].filter((s) => s.peer);
    if (connected.length < this.minPlayers) return 'NOT_ENOUGH_PLAYERS';
    // serija (A13.2): prva partija po rasporedu serije (seed meča, partija 1 od N)
    this.resetSeries();
    if (this.seriesOf > 1) {
      const m = this.configureGame(0);
      if (!m) return 'BAD_SETTINGS';
      this._match = m;
    }
    // ko nije povezan u trenutku starta ne igra
    for (const s of [...this.slots.values()]) if (!s.peer) this.slots.delete(s.playerId);

    this.teaseSent.clear();
    this.teasedAt.clear();
    this.matchStartWall = this.clock.now() + this.countdownMs;
    for (const s of this.slots.values()) {
      s.ready = false;
      s.log = [];
      s.state = this.match.gameId === 'ludo' ? null : this.newState(s.playerId);
    }
    if (this.match.gameId === 'ludo') this.setupLudo();
    this._status = 'playing';
    for (const s of this.slots.values()) s.peer?.link.send(this.startMessage(s, false));
    this.broadcastRoom();
    this.broadcastProgress();
    this.scheduleDeadlineCheck();
    if (this.match.gameId === 'ludo') this.ludoBegin();
    return null;
  }

  // ─────────────────────────── Ne ljuti se: igra na poteze ───────────────────────────

  /**
   * Mjesta za stolom: ljudi redom ulaska, prazna mjesta (do `settings.seats`) popune botovi kad je `settings.bots`.
   * Boje: dva igrača sjede jedan naspram drugog. Seed ostaje kod domaćina (kocka je tajna do kraja).
   */
  private setupLudo() {
    const m = this.match as Extract<MatchSetup, { gameId: 'ludo' }>;
    const humans = [...this.slots.values()].slice(0, 4);
    const level = this._settings?.bots;
    const n = Math.min(4, Math.max(humans.length, level ? Math.max(2, this._settings?.seats ?? 4) : humans.length));
    let bot = 0;
    const seats: LudoSeat[] = Array.from({ length: n }, (_, i) => (humans[i] ? { playerId: humans[i]!.playerId, name: humans[i]!.name } : { playerId: `bot:${i}`, name: `Bot ${++bot}`, bot: level! }));
    const colors = ludoColors(n);
    this._match = { ...m, setup: { colors, seats } };
    this.ludoSeats = seats;
    const s = LudoEngine.createGame({ rules: m.rules, seed: this._seed, setup: { colors } });
    const r = LudoEngine.applyAction(s, { type: 'start', at: 0 });
    if (!r.ok) throw new Error(r.error.code);
    this.ludo = r.state;
    this.ludoLog = [];
  }

  /** Početno stanje svima, pa prvi potez (bot ili sat). */
  private ludoBegin() {
    this.broadcast(this.ludoMessage([{ type: 'started' }, { type: 'turn', seat: 0 }]));
    this.ludoSchedule([]);
  }

  /** stanje bez seeda (telefon ne smije unaprijed znati kocku) */
  private ludoMessage(events: readonly LudoEvent[]): HostMessage {
    const { seed: _seed, ...state } = this.ludo!;
    return { t: 'shared', i: this.ludoLog.length, state: state as unknown as { status: string }, events: events as unknown as { type: string }[] };
  }

  private ludoSeatOf(playerId: string): number {
    return this.ludoSeats.findIndex((x) => x.playerId === playerId);
  }

  /** mjesto igra bot: bot iz postavki, ili čovjek koji je izašao / nije povezan (bot ga mijenja dok se ne vrati) */
  private ludoBotFor(seat: number): LudoBotLevel | null {
    const who = this.ludoSeats[seat];
    if (!who) return null;
    if (who.bot) return who.bot;
    const slot = this.slots.get(who.playerId);
    return !slot || !slot.peer || slot.left ? 'medium' : null;
  }

  private ludoAt(): number {
    return Math.max(this.ludo?.nowMs ?? 0, Math.round(this.elapsed()));
  }

  private onLudoAction(slot: Slot, action: WireAction) {
    const reject = (code: string, message: string) => slot.peer?.link.send({ t: 'rejected', code, message, action });
    const seat = this.ludoSeatOf(slot.playerId);
    if (!this.ludo || seat < 0) return reject('NOT_SEATED', 'Igrač nema mjesto');
    if (this.elapsed() < 0) return reject('NOT_STARTED', 'Partija još nije počela');
    let a: LudoAction;
    if (action.type === 'roll') a = { type: 'roll', at: this.ludoAt(), seat };
    else if (action.type === 'move' && typeof action.piece === 'number') a = { type: 'move', at: this.ludoAt(), seat, piece: action.piece };
    else if (action.type === 'power' && typeof action.power === 'string' && (LUDO_POWERS as readonly string[]).includes(action.power))
      a = {
        type: 'power',
        at: this.ludoAt(),
        seat,
        power: action.power as LudoPower,
        ...(typeof action.piece === 'number' ? { piece: action.piece } : {}),
        ...(typeof action.target === 'number' ? { target: action.target } : {}),
      };
    else return reject('HOST_ONLY', `${action.type} šalje samo domaćin`);
    const r = this.applyLudo(a);
    if (!r.ok) reject(r.code, r.message);
  }

  private applyLudo(a: LudoAction): { ok: true } | { ok: false; code: string; message: string } {
    if (!this.ludo) return { ok: false, code: 'NO_STATE', message: 'Nema partije' };
    const res = LudoEngine.applyAction(this.ludo, a);
    if (!res.ok) return { ok: false, code: res.error.code, message: res.error.message };
    this.ludo = res.state;
    this.ludoLog.push(a as WireAction);
    this.broadcast(this.ludoMessage(res.events));
    this.broadcastProgress();
    if (res.state.status === 'ended') this.finish();
    else this.ludoSchedule(res.events);
    return { ok: true };
  }

  /**
   * Sljedeći korak bez čovjeka: bot (poslije animacije) ili istek sata poteza (`timeout`, engine sam baci ili odigra
   * zadani potez). Čovjek koji je na potezu i povezan igra sam.
   */
  private ludoSchedule(events: readonly LudoEvent[]) {
    if (this.ludoTimer !== null) this.clearTimer(this.ludoTimer);
    this.ludoTimer = null;
    const s = this.ludo;
    if (!s || s.status !== 'playing' || this._status !== 'playing' || this.between) return;
    const seat = s.current;
    const wait = Math.max(0, -this.elapsed()) + ludoAnimMs(events as never);
    const level = this.ludoBotFor(seat);
    if (level) {
      this.ludoTimer = this.timer(() => {
        this.ludoTimer = null;
        const cur = this.ludo;
        if (!cur || cur.status !== 'playing' || cur.current !== seat) return;
        this.applyLudo(ludoBotAction(cur, level, this.ludoAt(), `${this._seed}/bot`));
      }, wait + (s.phase === 'roll' ? LUDO_BOT_ROLL_MS : LUDO_BOT_MOVE_MS));
      return;
    }
    const limit = s.rules.turn.timeSec * 1000;
    if (limit <= 0) return;
    const due = this.matchStartWall + s.phaseStartMs + limit + ludoAnimMs(events as never);
    this.ludoTimer = this.timer(() => {
      this.ludoTimer = null;
      const cur = this.ludo;
      if (!cur || cur.status !== 'playing' || cur.current !== seat) return;
      this.applyLudo({ type: 'timeout', at: Math.max(this.ludoAt(), cur.phaseStartMs + limit), seat });
    }, Math.max(0, due - this.clock.now()));
  }

  private ludoResultRows(): RankingRow[] {
    const s = this.ludo!;
    const res = LudoEngine.getResult(s);
    const n = s.colors.length;
    return this.ludoSeats
      .map((x, seat) => {
        const place = res?.places[seat] ?? seat + 1;
        const st = s.stats[seat]!;
        // bodovi: 10 po igraču iza tebe + pojedene figure (serija sabira)
        return { playerId: x.playerId, name: x.name, place, score: 10 * (n - place) + st.captures, detail: res?.home[seat] ?? 0 };
      })
      .sort((a, b) => a.place - b.place);
  }

  /**
   * Ishod završene partije Ne ljuti se za rang listu (PLAN A16.8 faza 5): po mjestu plasman, pojedene figure i ko je
   * sjedio (bot sa težinom ili čovjek), i da li je bila Zabava. Uzima se odmah u `onEnd`, prije sljedeće partije.
   */
  get ludoOutcome(): { seats: { playerId: string; place: number; captures: number }[]; kinds: LudoOpponentKind[]; fun: boolean } | null {
    const s = this.ludo;
    const res = s && s.status === 'ended' ? LudoEngine.getResult(s) : null;
    if (!s || !res) return null;
    return {
      seats: this.ludoSeats.map((x, seat) => ({ playerId: x.playerId, place: res.places[seat] ?? seat + 1, captures: s.stats[seat]?.captures ?? 0 })),
      kinds: this.ludoSeats.map((x) => x.bot ?? 'human'),
      fun: !!s.rules.powers?.enabled,
    };
  }

  /** igrač je završio (dovodi figure, ili cijela partija gotova); za zabavni mod */
  private slotEnded(s: Slot): boolean {
    if (this.match.gameId !== 'ludo') return s.state?.status === 'ended';
    const seat = this.ludoSeatOf(s.playerId);
    return !this.ludo || this.ludo.status === 'ended' || (seat >= 0 && (this.ludo.finished.includes(seat) || this.ludo.resigned[seat] === true));
  }

  private slotPlaying(s: Slot): boolean {
    if (this.match.gameId !== 'ludo') return s.state?.status === 'playing';
    return this.ludoSeatOf(s.playerId) >= 0 && !this.slotEnded(s);
  }

  private newState(playerId: string): GameState {
    const m = this.match;
    if (m.gameId === 'peaks') {
      const s = PeaksEngine.createGame({ rules: m.rules, seed: this.seedFor(playerId), setup: m.setup });
      const r = PeaksEngine.applyAction(s, { type: 'start', at: 0 });
      if (!r.ok) throw new Error(r.error.code);
      return r.state;
    }
    if (m.gameId === 'freecell') {
      const s = FreeCellEngine.createGame({ rules: m.rules, seed: this.seedFor(playerId), setup: {} });
      const r = FreeCellEngine.applyAction(s, { type: 'start', at: 0 });
      if (!r.ok) throw new Error(r.error.code);
      return r.state;
    }
    if (m.gameId === 'kockice') {
      const s = KockiceEngine.createGame({ rules: m.rules, seed: this.seedFor(playerId), setup: {} });
      const r = KockiceEngine.applyAction(s, { type: 'start', at: 0 });
      if (!r.ok) throw new Error(r.error.code);
      return r.state;
    }
    if (m.gameId === 'spider') {
      const s = SpiderEngine.createGame({ rules: m.rules, seed: this.seedFor(playerId), setup: {} });
      const r = SpiderEngine.applyAction(s, { type: 'start', at: 0 });
      if (!r.ok) throw new Error(r.error.code);
      return r.state;
    }
    if (m.gameId === 'blocks') {
      const s = BlocksEngine.createGame({ rules: m.rules, seed: this.seedFor(playerId), setup: {} });
      const r = BlocksEngine.applyAction(s, { type: 'start', at: 0 });
      if (!r.ok) throw new Error(r.error.code);
      return r.state;
    }
    if (m.gameId === 'blockfit') {
      const s = BlockFitEngine.createGame({ rules: m.rules, seed: this.seedFor(playerId), setup: {} });
      const r = BlockFitEngine.applyAction(s, { type: 'start', at: 0 });
      if (!r.ok) throw new Error(r.error.code);
      return r.state;
    }
    if (m.gameId === 'hexa') {
      const s = HexaEngine.createGame({ rules: m.rules, seed: this.seedFor(playerId), setup: {} });
      const r = HexaEngine.applyAction(s, { type: 'start', at: 0 });
      if (!r.ok) throw new Error(r.error.code);
      return r.state;
    }
    if (m.gameId === 'ludo') throw new Error('Ne ljuti se nema stanje po igraču (setupLudo)');
    const s = SpinYambEngine.createGame({ rules: m.rules, seed: this.seedFor(playerId), setup: m.setup });
    const r = SpinYambEngine.applyAction(s, { type: 'start', at: 0 });
    if (!r.ok) throw new Error(r.error.code);
    return r.state;
  }

  private startMessage(slot: Slot, rejoin: boolean): HostMessage {
    return {
      t: 'start',
      matchId: this._matchId,
      // Ne ljuti se: seed (kocka) ostaje kod domaćina; telefon dobija stanje kroz poruke shared
      seed: this.match.gameId === 'ludo' ? 'hidden' : this.seedFor(slot.playerId),
      rulesVersion: this.o.rulesVersion,
      match: this.match,
      startsInMs: this.matchStartWall - this.clock.now(),
      ...(rejoin ? { actions: [...slot.log] } : {}),
      ...(this.seriesOf > 1 ? { series: { game: this.seriesIndex + 1, of: this.seriesOf } } : {}),
    };
  }

  // ─────────────────────────── akcije ───────────────────────────

  private clampAt(slot: Slot, at: number) {
    return Math.max(slot.state?.nowMs ?? 0, Math.round(at));
  }

  private applyFor(slot: Slot, action: WireAction): { ok: true } | { ok: false; code: string; message: string } {
    const st = slot.state;
    if (!st) return { ok: false, code: 'NO_STATE', message: 'Igrač nema stanje' };
    const res =
      this.match.gameId === 'peaks'
        ? PeaksEngine.applyAction(st as PeaksState, action as PeaksAction)
        : this.match.gameId === 'freecell'
          ? FreeCellEngine.applyAction(st as FreeCellState, action as FreeCellAction)
          : this.match.gameId === 'kockice'
            ? KockiceEngine.applyAction(st as KockiceState, action as KockiceAction)
            : this.match.gameId === 'spider'
              ? SpiderEngine.applyAction(st as SpiderState, action as SpiderAction)
              : this.match.gameId === 'blocks'
                ? BlocksEngine.applyAction(st as BlocksState, action as BlocksAction)
                : this.match.gameId === 'blockfit'
                  ? BlockFitEngine.applyAction(st as BlockFitState, action as BlockFitAction)
                  : this.match.gameId === 'hexa'
                    ? HexaEngine.applyAction(st as HexaState, action as HexaAction)
                    : SpinYambEngine.applyAction(st as SpinYambState, action as SpinYambAction);
    if (!res.ok) return { ok: false, code: res.error.code, message: res.error.message };
    slot.state = res.state;
    slot.log.push(action);
    if (this.match.gameId === 'blocks' || this.match.gameId === 'blockfit' || this.match.gameId === 'hexa') this.relayAttacks(slot, res.events as (BlocksEvent | BlockFitEvent | HexaEvent)[]);
    return { ok: true };
  }

  /**
   * Dvoboj (Blokovi: sivi redovi, Slagalica: kamenje u `lines`): napad (izračunat ovdje iz poteza onoga ko briše) ide svakom protivniku koji još igra.
   * Host ga ne upisuje u tuđe stanje: primalac ga vrati kao svoju akciju `garbage`, pa redoslijed sa
   * njegovim potezima ostaje isti kod hosta i na telefonu.
   */
  private relayAttacks(from: Slot, events: (BlocksEvent | BlockFitEvent | HexaEvent)[]) {
    for (const e of events) {
      if (e.type !== 'attack') continue;
      const lines = Math.min(40, 'stones' in e ? e.stones : e.lines);
      for (const s of this.slots.values()) {
        if (s === from || s.state?.status !== 'playing') continue;
        s.peer?.link.send({ t: 'attack', from: from.playerId, lines });
      }
    }
  }

  private onAction(slot: Slot, action: WireAction) {
    if (this._status !== 'playing' || this.between) return;
    if (this.match.gameId === 'ludo') return this.onLudoAction(slot, action);
    if (!slot.state) return;
    const reject = (code: string, message: string) => slot.peer?.link.send({ t: 'rejected', code, message, action });
    if (HOST_ONLY.has(action.type)) return reject('HOST_ONLY', `${action.type} šalje samo host`);
    const tolerance = this.o.aheadToleranceMs ?? 3000;
    if (action.at > this.elapsed() + tolerance) return reject('TIME_AHEAD', `at ${action.at} je ispred sata hosta`);

    const r = this.applyFor(slot, action);
    // tick koji stigne poslije hostovog ticka je suvišan, ne javlja se
    if (!r.ok) return action.type === 'tick' ? undefined : reject(r.code, r.message);
    this.afterChange();
  }

  private afterChange() {
    if (this._status !== 'playing' || this.between || this.match.gameId === 'ludo') return;
    this.broadcastProgress();
    if (this.match.gameId === 'spinyamb') this.spinAfterChange();
    else this.peaksAfterChange();
  }

  private allEnded() {
    return [...this.slots.values()].every((s) => !s.state || s.state.status === 'ended');
  }

  // ─────────────────────────── Peaks i FreeCell utrka ───────────────────────────

  /** Peaks firstClear / FreeCell firstSolve: prvi koji očisti sto (riješi) zaustavlja partiju kod svih. */
  private peaksAfterChange() {
    const m = this.match;
    const firstWins =
      m.gameId === 'peaks'
        ? m.rules.race.endMode === 'firstClear'
        : m.gameId === 'freecell'
          ? m.rules.race.endMode === 'firstSolve'
          : m.gameId === 'kockice'
            ? m.rules.race.endMode === 'firstTarget'
            : m.gameId === 'spider' && m.rules.race.endMode === 'firstSolve';
    const winReason = m.gameId === 'peaks' ? 'cleared' : m.gameId === 'kockice' ? 'target' : 'solved';
    // blokovi lastStanding: kad igra još samo jedan (ostali napunili tablu), partija je gotova
    if (m.gameId === 'blocks' && m.rules.race.endMode === 'lastStanding' && !this.raceEnded && this.slots.size > 1) {
      const playing = [...this.slots.values()].filter((s) => s.state?.status === 'playing');
      if (playing.length <= 1) {
        this.raceEnded = true;
        const at = Math.max(0, ...[...this.slots.values()].map((s) => s.state?.nowMs ?? 0));
        for (const s of playing) this.applyFor(s, { type: 'raceEnd', at: this.clampAt(s, at) });
        if (playing[0]) this.broadcast({ t: 'raceEnd', at, byPlayerId: playing[0].playerId });
        this.broadcastProgress();
      }
    }
    if (firstWins && !this.raceEnded) {
      const winner = [...this.slots.values()].find((s) => (s.state as PeaksState | FreeCellState | KockiceState | SpiderState | null)?.endReason === winReason);
      if (winner) {
        this.raceEnded = true;
        const at = winner.state!.nowMs;
        for (const s of this.slots.values()) {
          if (s.state?.status === 'playing') this.applyFor(s, { type: 'raceEnd', at: this.clampAt(s, at) });
        }
        this.broadcast({ t: 'raceEnd', at, byPlayerId: winner.playerId });
        this.broadcastProgress();
      }
    }
    if (this.allEnded()) this.finish();
  }

  // ─────────────────────────── Spin Yamb sinhronizovane runde ───────────────────────────

  private racePlayers(): RacePlayer[] {
    return [...this.slots.values()]
      .filter((s) => s.state)
      .map((s) => ({ playerId: s.playerId, state: s.state as SpinYambState, connected: s.peer !== null, ready: s.ready }));
  }

  private spinAfterChange() {
    if (this.roundHandled) return;
    const players = this.racePlayers();
    if (!isRoundFinishedForAll(players, this.round)) return;
    this.roundHandled = true;
    if (this.allEnded()) return this.finish();

    const m = this.match;
    if (m.gameId !== 'spinyamb') return;
    const now = this.elapsed();
    if (m.rules.sync.elimination) {
      this.eliminateLowest(now);
      if (this.allEnded()) return this.finish();
    }
    for (const s of this.slots.values()) s.ready = false;
    this.pendingNextAt = Math.round(nextRoundStartAt(m.rules, { allFinishedAtMs: now, nowMs: now, players: this.racePlayers() }));
    this.lastStandings = { t: 'roundStandings', round: this.round, standings: roundStandings(m.rules, players, this.round), nextRoundAt: this.pendingNextAt };
    this.broadcast(this.lastStandings);
    this.broadcastRoom();
    this.scheduleCommit();
  }

  /**
   * Eliminacija (sync.elimination): poslije runde ispada igrač sa najmanje ukupnih bodova (svi sa istim
   * najmanjim rezultatom, osim ako bi ispali svi). Kad ostane jedan, on igra preostale runde sam.
   */
  private eliminateLowest(at: number) {
    const playing = [...this.slots.values()].filter((s) => (s.state as SpinYambState | null)?.status === 'playing');
    if (playing.length < 2) return;
    const total = (s: (typeof playing)[number]) => (s.state as SpinYambState).totalScore;
    const min = Math.min(...playing.map(total));
    const out = playing.filter((s) => total(s) === min);
    if (out.length === playing.length) return;
    for (const s of out) this.applyFor(s, { type: 'eliminate', at: Math.max(at, s.state?.nowMs ?? 0) });
    this.broadcast({ t: 'eliminated', at, playerIds: out.map((s) => s.playerId) });
  }

  /** Svi (povezani) kliknuli "spreman" u pauzi: kreni ranije. */
  private checkIntermissionReady() {
    const m = this.match;
    if (m.gameId !== 'spinyamb' || this._status !== 'playing' || this.pendingNextAt === null) return;
    if (!m.rules.sync.startWhenAllReady) return;
    const connected = [...this.slots.values()].filter((s) => s.peer);
    if (connected.length === 0 || !connected.every((s) => s.ready)) return;
    const early = Math.round(this.elapsed() + this.countdownMs);
    if (early < this.pendingNextAt) {
      this.pendingNextAt = early;
      if (this.lastStandings?.t === 'roundStandings') this.lastStandings = { ...this.lastStandings, nextRoundAt: early };
      this.scheduleCommit();
    }
  }

  /** nextRound se šalje svima `countdownMs` prije početka runde (klijenti odbrojavaju). */
  private scheduleCommit() {
    if (this.commitTimer !== null) this.clearTimer(this.commitTimer);
    const at = this.pendingNextAt!;
    const wait = this.matchStartWall + at - this.countdownMs - this.clock.now();
    this.commitTimer = this.timer(() => this.commitNextRound(), Math.max(0, wait));
  }

  private commitNextRound() {
    this.commitTimer = null;
    const at = this.pendingNextAt;
    if (at === null || this._status !== 'playing') return;
    this.pendingNextAt = null;
    this.lastStandings = null;
    for (const s of this.slots.values()) {
      s.ready = false;
      if (s.state?.status === 'playing') this.applyFor(s, { type: 'nextRound', at });
    }
    this.round += 1;
    this.roundHandled = false;
    this.broadcast({ t: 'nextRound', at });
    this.broadcastRoom();
    this.broadcastProgress();
    this.scheduleDeadlineCheck();
  }

  // ─────────────────────────── istek vremena ───────────────────────────

  /** Rok (ms meča) do kojeg igrač mora završiti, ili null ako nije u toku. */
  private deadlineOf(st: GameState): number | null {
    if (st.status !== 'playing') return null;
    if (this.match.gameId === 'peaks') return (st as PeaksState).timeLimitMs;
    if (this.match.gameId === 'freecell') return (st as FreeCellState).timeLimitMs;
    if (this.match.gameId === 'kockice') return (st as KockiceState).timeLimitMs;
    if (this.match.gameId === 'spider') return (st as SpiderState).timeLimitMs;
    // blokovi bez vremena (0): nema roka, partija traje dok se table ne napune
    if (this.match.gameId === 'blocks') return (st as BlocksState).timeLimitMs || null;
    if (this.match.gameId === 'blockfit') return (st as BlockFitState).timeLimitMs || null;
    if (this.match.gameId === 'hexa') return (st as HexaState).timeLimitMs || null;
    const s = st as SpinYambState;
    return s.phase === 'roundOver' ? null : timerDeadline(s);
  }

  /** Igrači koji nisu sami poslali tick (diskonekt, spor klijent) dobiju ga od hosta. */
  private scheduleDeadlineCheck() {
    const deadlines = [...this.slots.values()].map((s) => (s.state ? this.deadlineOf(s.state) : null)).filter((d): d is number => d !== null);
    if (deadlines.length === 0) return;
    const at = Math.min(...deadlines) + this.graceMs;
    this.timer(() => this.deadlineCheck(), Math.max(0, this.matchStartWall + at - this.clock.now()));
  }

  private deadlineCheck() {
    if (this._status !== 'playing') return;
    const now = this.elapsed();
    let changed = false;
    for (const s of this.slots.values()) {
      const d = s.state ? this.deadlineOf(s.state) : null;
      if (d !== null && now >= d + this.graceMs) {
        changed = this.applyFor(s, { type: 'tick', at: this.clampAt(s, now) }).ok || changed;
      }
    }
    if (changed) this.afterChange();
    if (this._status === 'playing') this.scheduleDeadlineCheck();
  }

  // ─────────────────────────── kraj ───────────────────────────

  private finish() {
    if (this._status === 'ended' || this.between) return;
    for (const t of this.timers) this.clock.clearTimeout(t);
    this.timers.clear();
    const ranking = this.computeRanking();
    if (this.seriesOf > 1) return this.finishSeriesGame(ranking);
    this._status = 'ended';
    this.ranking = ranking;
    this.lastEnd = { t: 'end', ranking };
    this.broadcast(this.lastEnd);
    this.broadcastRoom();
    this.o.onEnd?.(ranking, this.replays());
  }

  // ─────────────────────────── serija partija (A13.2) ───────────────────────────

  /** broj partija u seriji (1 = obična utrka) */
  get seriesOf(): number {
    return seriesGames(this.match.gameId, this._settings);
  }

  private resetSeries() {
    this.seriesIndex = 0;
    this.seriesTotals.clear();
    this.seriesPrev = new Map();
    this.between = false;
    this.lastEnd = null;
  }

  /** Partija `index` serije: postavke te partije (kraće vrijeme) i raspored iz seeda partije. */
  private configureGame(index: number): MatchSetup | null {
    if (!this._settings || !this.o.configure) return null;
    const m = this.o.configure(seriesGameSettings(this._settings, index, this.match.gameId, this.seriesOf), { index, of: this.seriesOf, seed: this._seed });
    return m ? RoomHost.normalize(m) : null;
  }

  /**
   * Kraj partije u seriji: svaka partija je običan meč (onEnd: replay, nagrade), zbir ide u tabelu.
   * Poslije zadnje partije konačni poredak je po zbiru; inače pauza (SERIES_PAUSE_MS) i sljedeća partija.
   */
  private finishSeriesGame(ranking: RankingRow[]) {
    for (const r of ranking) {
      const cur = this.seriesTotals.get(r.playerId) ?? { name: r.name, total: 0, detail: 0 };
      this.seriesTotals.set(r.playerId, { name: r.name, total: cur.total + r.score, detail: cur.detail + (r.detail ?? 0) });
    }
    const of = this.seriesOf;
    const final = this.seriesIndex >= of - 1;
    const list = [...this.seriesTotals.entries()].map(([playerId, v]) => ({ playerId, ...v }));
    const better = (a: (typeof list)[number], b: (typeof list)[number]) => b.total > a.total || (b.total === a.total && b.detail > a.detail);
    const placed = list.map((r) => ({ ...r, place: 1 + list.filter((o) => better(r, o)).length })).sort((a, b) => a.place - b.place);
    const rows: SeriesRow[] = placed.map((r) => ({
      playerId: r.playerId,
      name: r.name,
      place: r.place,
      gameScore: ranking.find((x) => x.playerId === r.playerId)?.score ?? 0,
      total: r.total,
      move: this.seriesPrev.has(r.playerId) ? this.seriesPrev.get(r.playerId)! - r.place : 0,
    }));
    this.seriesPrev = new Map(rows.map((r) => [r.playerId, r.place]));
    const table: SeriesTable = { game: this.seriesIndex + 1, of, rows, nextInMs: final ? null : SERIES_PAUSE_MS, final };
    // svaka partija je svoj meč (verifikacija, nagrade); poziva se prije nego se meč promijeni
    this.o.onEnd?.(ranking, this.replays());
    if (final) {
      this._status = 'ended';
      this.ranking = placed.map((r) => ({ playerId: r.playerId, name: r.name, place: r.place, score: r.total, detail: r.detail }));
    } else {
      this.between = true;
      this.ranking = ranking;
      this.timer(() => void this.nextGame(), SERIES_PAUSE_MS);
    }
    this.lastEnd = { t: 'end', ranking: this.ranking!, series: table };
    this.broadcast(this.lastEnd);
    this.broadcastRoom();
  }

  /** Sljedeća partija serije (kraj pauze ili vlasnik pritisne Dalje): novi seed, teži sto, isti igrači. */
  nextGame(): string | null {
    if (!this.between) return 'NOT_BETWEEN';
    for (const t of this.timers) this.clock.clearTimeout(t);
    this.timers.clear();
    const index = this.seriesIndex + 1;
    const next = this.o.onRematch?.() ?? { seed: `${this._seed}~${index}`, matchId: `${this._matchId}-${index}` };
    const prev = { seed: this._seed, matchId: this._matchId };
    this._seed = next.seed;
    this._matchId = next.matchId;
    const m = this.configureGame(index);
    if (!m) {
      this._seed = prev.seed;
      this._matchId = prev.matchId;
      return 'BAD_SETTINGS';
    }
    this._match = m;
    this.seriesIndex = index;
    this.between = false;
    this.ranking = null;
    this.lastEnd = null;
    this.raceEnded = false;
    // Pickup: runde nove partije kreću od prve (bez ovoga serija zapne poslije prve partije)
    this.round = 1;
    this.roundHandled = false;
    this.pendingNextAt = null;
    this.lastStandings = null;
    if (this.commitTimer !== null) this.clock.clearTimeout(this.commitTimer);
    this.commitTimer = null;
    // ko je izašao ne igra dalje (zbir mu ostaje u tabeli); ko je samo bez veze igra (host ga tiče na isteku)
    for (const s of [...this.slots.values()]) if (s.left) this.slots.delete(s.playerId);
    this.teaseSent.clear();
    this.teasedAt.clear();
    this.matchStartWall = this.clock.now() + this.countdownMs;
    this.ludoTimer = null;
    for (const s of this.slots.values()) {
      s.ready = false;
      s.log = [];
      s.state = this.match.gameId === 'ludo' ? null : this.newState(s.playerId);
    }
    if (this.match.gameId === 'ludo') this.setupLudo();
    for (const s of this.slots.values()) s.peer?.link.send(this.startMessage(s, false));
    this.broadcastRoom();
    this.broadcastProgress();
    this.scheduleDeadlineCheck();
    if (this.match.gameId === 'ludo') this.ludoBegin();
    return null;
  }

  /** Replay svakog igrača: start + sve primijenjene akcije, i rezultat koji je host izračunao. */
  replays(): MatchReplay[] {
    // igra na poteze: jedan zajednički replay (sve akcije, i botova i sata) za svakog čovjeka za stolom
    if (this.match.gameId === 'ludo') {
      if (!this.ludo) return [];
      const claimedResult = LudoEngine.getResult(this.ludo);
      return this.ludoSeats.filter((x) => !x.bot).map((x) => ({ playerId: x.playerId, name: x.name, actions: [{ type: 'start', at: 0 }, ...this.ludoLog], claimedResult }));
    }
    return [...this.slots.values()]
      .filter((s) => s.state)
      .map((s) => ({
        playerId: s.playerId,
        name: s.name,
        ...(this._settings?.sameDeal === false ? { seed: this.seedFor(s.playerId) } : {}),
        actions: [{ type: 'start', at: 0 }, ...s.log],
        claimedResult:
          this.match.gameId === 'peaks'
            ? PeaksEngine.getResult(s.state as PeaksState)
            : this.match.gameId === 'freecell'
              ? FreeCellEngine.getResult(s.state as FreeCellState)
              : this.match.gameId === 'kockice'
                ? KockiceEngine.getResult(s.state as KockiceState)
                : this.match.gameId === 'spider'
                  ? SpiderEngine.getResult(s.state as SpiderState)
                  : this.match.gameId === 'blocks'
                    ? BlocksEngine.getResult(s.state as BlocksState)
                    : this.match.gameId === 'blockfit'
                      ? BlockFitEngine.getResult(s.state as BlockFitState)
                      : this.match.gameId === 'hexa'
                        ? HexaEngine.getResult(s.state as HexaState)
                        : SpinYambEngine.getResult(s.state as SpinYambState),
      }));
  }

  get matchId() {
    return this._matchId;
  }

  get seed() {
    return this._seed;
  }

  get rulesVersion() {
    return this.o.rulesVersion;
  }

  get status() {
    return this._status;
  }

  private computeRanking(): RankingRow[] {
    const name = (id: string) => this.slots.get(id)?.name ?? '?';
    const m = this.match;
    if (m.gameId === 'ludo') return this.ludo ? this.ludoResultRows() : [];
    if (m.gameId === 'spinyamb') {
      return raceRanking(m.rules, this.racePlayers()).map((r) => ({
        playerId: r.playerId,
        name: name(r.playerId),
        place: r.place,
        score: r.totalScore,
        detail: r.goalsReached,
      }));
    }
    if (m.gameId === 'blocks') {
      // dvoboj: prvo oni koji nisu napunili tablu (po bodovima), pa ostali po tome ko je duže izdržao; utrka: bodovi, pa redovi
      const versus = m.rules.versus.enabled;
      const rows = [...this.slots.values()].map((s) => {
        const b = s.state as BlocksState | null;
        return { playerId: s.playerId, name: s.name, score: b?.score ?? 0, detail: b?.lines ?? 0, out: versus && b?.endReason === 'topOut', lasted: b?.nowMs ?? 0 };
      });
      type Row = (typeof rows)[number];
      const better = (a: Row, b: Row) =>
        a.out !== b.out ? !b.out : a.out ? b.lasted > a.lasted || (b.lasted === a.lasted && b.score > a.score) : b.score > a.score || (b.score === a.score && b.detail > a.detail);
      return rows
        .map((r) => ({ playerId: r.playerId, name: r.name, score: r.score, detail: r.detail, place: 1 + rows.filter((o) => better(r, o)).length }))
        .sort((a, b) => a.place - b.place);
    }
    const rows = [...this.slots.values()].map((s) => {
      if (m.gameId === 'freecell') {
        const r = FreeCellEngine.getResult(s.state as FreeCellState);
        return { playerId: s.playerId, name: s.name, score: r?.score ?? 0, detail: r?.homeCards ?? 0 };
      }
      if (m.gameId === 'kockice') {
        // nezavršena partija (utrka prekinuta): upisani bodovi
        const k = s.state as KockiceState;
        const r = KockiceEngine.getResult(k);
        return { playerId: s.playerId, name: s.name, score: r?.score ?? k.total, detail: k.total };
      }
      if (m.gameId === 'spider') {
        const sp = s.state as SpiderState;
        return { playerId: s.playerId, name: s.name, score: SpiderEngine.getResult(sp)?.score ?? sp.score, detail: sp.runs };
      }
      if (m.gameId === 'blockfit') {
        // Slagalica: bodovi, pa linije (ko ostane bez mjesta zadržava svoje bodove)
        const b = s.state as BlockFitState;
        return { playerId: s.playerId, name: s.name, score: b.score, detail: b.lines };
      }
      if (m.gameId === 'hexa') {
        const b = s.state as HexaState;
        return { playerId: s.playerId, name: s.name, score: b.score, detail: b.lines };
      }
      const r = PeaksEngine.getResult(s.state as PeaksState);
      return { playerId: s.playerId, name: s.name, score: r?.score ?? 0, detail: r?.tilesCleared ?? 0 };
    });
    const better = (a: (typeof rows)[number], b: (typeof rows)[number]) => b.score > a.score || (b.score === a.score && b.detail > a.detail);
    return rows.map((r) => ({ ...r, place: 1 + rows.filter((o) => better(r, o)).length })).sort((a, b) => a.place - b.place);
  }

  /** Host zatvara sobu (napustio ekran): svi dobiju HOST_LEFT. */
  close() {
    for (const t of this.timers) this.clock.clearTimeout(t);
    this.timers.clear();
    for (const p of this.peers) {
      if (p.slot?.isHost) continue;
      p.link.send({ t: 'error', code: 'HOST_LEFT', message: 'Domaćin je zatvorio sobu' });
      p.link.close();
    }
    this.peers.clear();
  }

  // ─────────────────────────── slanje ───────────────────────────

  private progressOf(s: Slot): Progress {
    if (this.match.gameId === 'ludo') {
      const seat = this.ludoSeatOf(s.playerId);
      const l = this.ludo;
      if (!l || seat < 0) return { playerId: s.playerId, score: 0, progress: 0, ended: false };
      const t = l.pieces[seat]!.length;
      const track = boardOf(l).track;
      const home = l.pieces[seat]!.filter((p) => p >= track).length;
      return { playerId: s.playerId, score: l.stats[seat]!.captures, progress: t ? home / t : 0, ended: this.slotEnded(s) };
    }
    const st = s.state;
    if (!st) return { playerId: s.playerId, score: 0, progress: 0, ended: false };
    if (this.match.gameId === 'peaks') {
      const p = st as PeaksState;
      const tiles = Object.values(p.tiles);
      return { playerId: s.playerId, score: p.score, progress: tiles.filter((t) => t.removed).length / Math.max(1, tiles.length), ended: p.status === 'ended' };
    }
    if (this.match.gameId === 'freecell') {
      const f = st as FreeCellState;
      return { playerId: s.playerId, score: f.score, progress: homeCards(f) / 52, ended: f.status === 'ended' };
    }
    if (this.match.gameId === 'kockice') {
      const k = st as KockiceState;
      return { playerId: s.playerId, score: k.total + k.bonus, progress: Math.min(1, k.total / k.rules.target.points), ended: k.status === 'ended' };
    }
    if (this.match.gameId === 'spider') {
      const sp = st as SpiderState;
      return { playerId: s.playerId, score: sp.score, progress: sp.runs / 8, ended: sp.status === 'ended' };
    }
    if (this.match.gameId === 'blocks') {
      const b = st as BlocksState;
      // napredak = proteklo vrijeme (bez vremena: redovi do 40); visine kolona za malu tablu protivnika
      const progress = b.timeLimitMs > 0 ? Math.min(1, b.nowMs / b.timeLimitMs) : Math.min(1, b.lines / 40);
      return { playerId: s.playerId, score: b.score, progress, ended: b.status === 'ended', heights: columnHeights(b) };
    }
    if (this.match.gameId === 'blockfit') {
      const b = st as BlockFitState;
      // napredak = proteklo vrijeme (bez vremena: linije do 60)
      const progress = b.timeLimitMs > 0 ? Math.min(1, b.nowMs / b.timeLimitMs) : Math.min(1, b.lines / 60);
      return { playerId: s.playerId, score: b.score, progress, ended: b.status === 'ended' };
    }
    if (this.match.gameId === 'hexa') {
      const b = st as HexaState;
      const progress = b.timeLimitMs > 0 ? Math.min(1, b.nowMs / b.timeLimitMs) : Math.min(1, b.lines / 60);
      return { playerId: s.playerId, score: b.score, progress, ended: b.status === 'ended' };
    }
    const y = st as SpinYambState;
    const roundOpen = y.phase !== 'roundOver' && y.status === 'playing';
    return {
      playerId: s.playerId,
      score: y.totalScore + (roundOpen ? y.roundScore : 0),
      progress: y.roundGoal > 0 ? Math.min(1, y.roundScore / y.roundGoal) : 1,
      ended: y.status === 'ended',
      round: y.round,
      roundFinished: hasFinishedRound(y, this.round),
      roundScore: y.roundScore,
    };
  }

  private progressAll(): Progress[] {
    return [...this.slots.values()].map((s) => this.progressOf(s));
  }

  private broadcast(msg: HostMessage) {
    for (const s of this.slots.values()) s.peer?.link.send(msg);
  }

  private broadcastProgress() {
    this.broadcast({ t: 'progress', players: this.progressAll() });
  }

  private broadcastRoom() {
    const room = this.info;
    this.broadcast({ t: 'room', room });
    this.sendVoiceState();
    this.o.onChange?.(room);
  }

  // ─────────────────────────── glas (LAN) ───────────────────────────

  /** Svakom spojenom igraču: ostali u sobi (na LAN-u svi smiju pričati), ko je uključio glas, ICE serveri. */
  private sendVoiceState() {
    const v = this.o.voice;
    if (!v) return;
    const online = [...this.slots.values()].filter((s) => s.peer);
    for (const s of online) {
      const peers = online.filter((o) => o !== s).map((o) => ({ playerId: o.playerId, on: this.voiceOn.has(o.playerId), muted: this.voiceOn.get(o.playerId)?.muted ?? false }));
      const mine = this.voiceOn.get(s.playerId);
      s.peer!.link.send({ t: 'voice', m: { t: 'state', iceServers: peers.length ? v.iceServers : [], peers, me: { on: !!mine, muted: mine?.muted ?? false } } });
    }
  }

  /**
   * Zabavni mod (A13.5): igrač koji je završio partiju šalje efekt onima koji još igraju. Samo privatna / LAN soba
   * sa `settings.fun`, nikad u javnom meču. Limiti: pošiljalac jedan efekt na 3 s i 15 po partiji, primalac jedan
   * u 2 s (ko je skoro dobio efekt se preskače). Ne dira stanje ni replay; pošiljalac dobije `teaseAck`.
   */
  private onTease(slot: Slot, msg: Extract<ClientMessage, { t: 'tease' }>) {
    const ack = (sent: number) => slot.peer?.link.send({ t: 'teaseAck', sent, left: Math.max(0, TEASE_MAX_PER_GAME - (this.teaseSent.get(slot.playerId)?.count ?? 0)) });
    if (!this.o.editable || !this._settings?.fun || this._status !== 'playing' || this.between) return ack(0);
    if (!this.slotEnded(slot)) return ack(0);
    const now = this.clock.now();
    const mine = this.teaseSent.get(slot.playerId);
    if (mine && (now - mine.at < TEASE_SENDER_GAP_MS || mine.count >= TEASE_MAX_PER_GAME)) return ack(0);
    const targets = [...this.slots.values()].filter(
      (s) =>
        s !== slot &&
        s.peer &&
        this.slotPlaying(s) &&
        (msg.to === 'all' || s.playerId === msg.to) &&
        now - (this.teasedAt.get(s.playerId) ?? -Infinity) >= TEASE_RECIPIENT_GAP_MS,
    );
    if (targets.length === 0) return ack(0);
    this.teaseSent.set(slot.playerId, { at: now, count: (mine?.count ?? 0) + 1 });
    for (const s of targets) {
      this.teasedAt.set(s.playerId, now);
      s.peer!.link.send({ t: 'teased', from: slot.playerId, name: slot.name, kind: msg.kind, ...(msg.pick !== undefined ? { pick: msg.pick } : {}) });
    }
    ack(targets.length);
  }

  private onVoice(slot: Slot, m: Extract<ClientMessage, { t: 'voice' }>['m']) {
    if (!this.o.voice) return;
    const me = slot.playerId;
    if (m.t === 'voice') {
      if (m.on) this.voiceOn.set(me, { muted: this.voiceOn.get(me)?.muted ?? false });
      else this.voiceOn.delete(me);
      return this.sendVoiceState();
    }
    if (m.t === 'muted') {
      const cur = this.voiceOn.get(me);
      if (!cur) return;
      cur.muted = m.muted;
      return this.sendVoiceState();
    }
    // signal ide samo između dva igrača koji su oba uključila glas
    const to = this.slots.get(m.to);
    if (!to?.peer || to === slot || !this.voiceOn.has(me) || !this.voiceOn.has(m.to)) return;
    to.peer.link.send({ t: 'voice', m: { t: 'signal', from: me, signal: m.signal } });
  }

  private timer(fn: () => void, ms: number) {
    const h = this.clock.setTimeout(() => {
      this.timers.delete(h);
      fn();
    }, ms);
    this.timers.add(h);
    return h;
  }

  private clearTimer(h: unknown) {
    this.clock.clearTimeout(h);
    this.timers.delete(h);
  }
}
