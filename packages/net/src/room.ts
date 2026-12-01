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
  type WireAction,
} from '@peakspin/protocol';
import { playerSeed, type RoomSettings } from '@peakspin/rules-schema';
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

type GameState = PeaksState | SpinYambState | FreeCellState | KockiceState | SpiderState;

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
  /** nove postavke → nova partija (pravila, raspored); null = ne prihvata */
  configure?: (settings: RoomSettings) => MatchSetup | null;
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

  get info(): RoomInfo {
    const r = this.match.rules.room;
    return {
      code: this.code,
      gameId: this.match.gameId,
      status: this._status,
      minPlayers: r.minPlayers,
      maxPlayers: r.maxPlayers,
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
    if (msg.t === 'settings') {
      const err = slot.isHost ? this.changeSettings(msg.settings) : 'NOT_HOST';
      if (err) peer.link.send({ t: 'startFailed', reason: err });
      return;
    }
    if (msg.t === 'rematch') {
      const err = slot.isHost ? this.rematch() : 'NOT_HOST';
      if (err) peer.link.send({ t: 'startFailed', reason: err });
      return;
    }
  }

  /** Vlasnik mijenja postavke u lobiju: nova partija po njima (pravila, raspored), svi vide promjenu. */
  changeSettings(settings: RoomSettings): string | null {
    if (!this.o.editable || !this.o.configure) return 'NOT_EDITABLE';
    if (this._status !== 'lobby') return 'NOT_IN_LOBBY';
    const m = this.o.configure(settings);
    if (!m) return 'BAD_SETTINGS';
    this._match = RoomHost.normalize(m);
    this._settings = settings;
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
      if (this.slots.size >= this.match.rules.room.maxPlayers) return this.fail(peer, 'ROOM_FULL', 'Soba je puna');
      const isHost = this.o.hostPlayerId !== undefined ? msg.playerId === this.o.hostPlayerId : this.slots.size === 0;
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
    if (this._status !== 'lobby' && slot.state) {
      peer.link.send(this.startMessage(slot, true));
      peer.link.send({ t: 'progress', players: this.progressAll() });
      if (this.lastStandings && this.pendingNextAt !== null) peer.link.send(this.lastStandings);
      if (this.ranking) peer.link.send({ t: 'end', ranking: this.ranking });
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
    if (connected.length < this.match.rules.room.minPlayers) return 'NOT_ENOUGH_PLAYERS';
    // ko nije povezan u trenutku starta ne igra
    for (const s of [...this.slots.values()]) if (!s.peer) this.slots.delete(s.playerId);

    this.matchStartWall = this.clock.now() + this.countdownMs;
    for (const s of this.slots.values()) {
      s.ready = false;
      s.log = [];
      s.state = this.newState(s.playerId);
    }
    this._status = 'playing';
    for (const s of this.slots.values()) s.peer?.link.send(this.startMessage(s, false));
    this.broadcastRoom();
    this.broadcastProgress();
    this.scheduleDeadlineCheck();
    return null;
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
    const s = SpinYambEngine.createGame({ rules: m.rules, seed: this.seedFor(playerId), setup: m.setup });
    const r = SpinYambEngine.applyAction(s, { type: 'start', at: 0 });
    if (!r.ok) throw new Error(r.error.code);
    return r.state;
  }

  private startMessage(slot: Slot, rejoin: boolean): HostMessage {
    return {
      t: 'start',
      matchId: this._matchId,
      seed: this.seedFor(slot.playerId),
      rulesVersion: this.o.rulesVersion,
      match: this.match,
      startsInMs: this.matchStartWall - this.clock.now(),
      ...(rejoin ? { actions: [...slot.log] } : {}),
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
              : SpinYambEngine.applyAction(st as SpinYambState, action as SpinYambAction);
    if (!res.ok) return { ok: false, code: res.error.code, message: res.error.message };
    slot.state = res.state;
    slot.log.push(action);
    return { ok: true };
  }

  private onAction(slot: Slot, action: WireAction) {
    if (this._status !== 'playing' || !slot.state) return;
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
    if (this._status !== 'playing') return;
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
    if (this._status === 'ended') return;
    this._status = 'ended';
    for (const t of this.timers) this.clock.clearTimeout(t);
    this.timers.clear();
    this.ranking = this.computeRanking();
    this.broadcast({ t: 'end', ranking: this.ranking });
    this.broadcastRoom();
    this.o.onEnd?.(this.ranking, this.replays());
  }

  /** Replay svakog igrača: start + sve primijenjene akcije, i rezultat koji je host izračunao. */
  replays(): MatchReplay[] {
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
    if (m.gameId === 'spinyamb') {
      return raceRanking(m.rules, this.racePlayers()).map((r) => ({
        playerId: r.playerId,
        name: name(r.playerId),
        place: r.place,
        score: r.totalScore,
        detail: r.goalsReached,
      }));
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
