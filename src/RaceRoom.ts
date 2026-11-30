import { Room, type Client } from '@colyseus/core';
import type { TokenService } from './auth/tokens';
import { ONLINE_MESSAGE, RoomHost, randomRoomCode, systemClock, type PeerHandle } from '@peakspin/net';
import { ClientMessageSchema, VOICE_MESSAGE, VoiceClientMessageSchema, type ClientMessage, type MatchSetup, type VoiceHostMessage } from '@peakspin/protocol';
import { generateSeed } from '@peakspin/rng';
import type { ServerConfig } from './config';
import type { ContentStore } from './content';
import type { ResultStore } from './results';
import { playGame, type ActivityService } from './activity';
import type { EnergyService } from './energy';
import type { ProgressService } from './progress';
import type { RewardService } from './rewards';
import { pairKey, type VoiceService } from './voice';

export interface RaceRoomOptions {
  gameId: 'peaks' | 'spinyamb' | 'freecell' | 'kockice' | 'spider';
  /** quick = javni brzi meč (joinOrCreate), private = soba sa kodom (create + joinById) */
  mode: 'quick' | 'private';
  /**
   * Peaks: 'mahjong' = Mahjong utrka (u aplikaciji posebna igra), 'classic' = TriPeaks, Golf ili Piramida.
   * Klijent ga uvijek šalje za Peaks: Colyseus filterBy ne filtrira po polju koje klijent nije poslao.
   */
  variant?: 'mahjong' | 'classic';
  /** access token iz /auth (gost ili registrovan) */
  accessToken?: string;
}

/** Ko je igrač (iz access tokena), postavlja se u onAuth. */
interface ClientAuth {
  playerId: string;
  name: string;
  /** medalja pored imena (izabrana ili najbolja) */
  medal?: { id: string; icon: string; tier: 'bronze' | 'silver' | 'gold' | 'platinum' };
}

export interface RaceRoomDeps {
  config: ServerConfig;
  results: ResultStore;
  content: ContentStore;
  tokens: TokenService;
  rewards: RewardService;
  progress: ProgressService;
  /** PLAN A9.1: javni meč (quick) košta ⚡; bez njega (testovi) je besplatan */
  energy?: EnergyService;
  /** statistika za dashboard */
  activity?: ActivityService;
  /** glas (samo igrači iz iste grupe); bez njega soba nema glasa */
  voice?: VoiceService;
}

/** Deps se postavljaju jednom pri pokretanju servera (Colyseus sam pravi instance soba). */
let deps: RaceRoomDeps | null = null;
export const setRaceRoomDeps = (d: RaceRoomDeps) => (deps = d);

/**
 * Colyseus soba za utrku (Peaks i Spin Yamb). Sva logika meča je u RoomHost (isti kod kao
 * LAN host na telefonu); soba samo prenosi poruke, upravlja ulazom i brzim startom.
 * roomId je kod sobe, pa se privatnoj sobi pridružuje sa joinById(KOD).
 */
export class RaceRoom extends Room {
  private host!: RoomHost;
  private handles = new Map<string, PeerHandle>();
  /** zadnji join po sesiji: poslije ponovnog spajanja ga ponovimo (host vrati start + akcije) */
  private joins = new Map<string, Extract<ClientMessage, { t: 'join' }>>();
  private mode: RaceRoomOptions['mode'] = 'quick';
  private quickTimer: { clear(): void } | null = null;
  /** igrači sa nalogom u ovoj sobi (svi online igrači su prijavljeni, bar kao gost) */
  private accounts = new Set<string>();
  /** glas: parovi igrača iz iste grupe (`pairKey`), i ko je uključio glas / utišao mikrofon */
  private voicePairs = new Set<string>();
  private voiceOn = new Map<string, { muted: boolean }>();

  onCreate(options: RaceRoomOptions) {
    if (!deps) throw new Error('RaceRoom: deps nisu postavljeni');
    const { results, content } = deps;
    const gameId = options.gameId === 'peaks' || options.gameId === 'freecell' || options.gameId === 'kockice' || options.gameId === 'spider' ? options.gameId : 'spinyamb';
    this.mode = options.mode === 'private' ? 'private' : 'quick';
    const code = randomRoomCode(5);
    this.roomId = code;

    const variant = gameId === 'peaks' && options.variant === 'mahjong' ? 'mahjong' : undefined;
    // pravila: objavljeni RuleSet za mod "race" (admin), inače ugrađeni default.
    // Mahjong i Peaks se ne miješaju: Mahjong soba bira samo Mahjong nivoe, Peaks soba sve ostale.
    const layouts = variant ? content.quickLayouts('mahjong') : content.quickLayouts().filter((l) => l.variant !== 'mahjong');
    if (gameId === 'peaks' && layouts.length === 0) throw new Error('NO_LAYOUT');
    let ruleSet: { id: string; version: number };
    let match: MatchSetup;
    if (gameId === 'peaks') {
      const rs = content.resolve('peaks', 'race');
      ruleSet = rs;
      match = { gameId, rules: rs.rules, setup: { layout: layouts[Math.floor(Math.random() * layouts.length)]! } };
    } else if (gameId === 'freecell') {
      // FreeCell: partija je samo seed (isti za sve u sobi)
      const rs = content.resolve('freecell', 'race');
      ruleSet = rs;
      match = { gameId, rules: rs.rules, setup: {} };
    } else if (gameId === 'spider') {
      // Spider: partija je samo seed (isti za sve u sobi), utrka bez undo
      const rs = content.resolve('spider', 'race');
      ruleSet = rs;
      match = { gameId, rules: rs.rules, setup: {} };
    } else if (gameId === 'kockice') {
      // Kockice: isti seed za sve, svako baca svoje (iste kocke za iste izbore)
      const rs = content.resolve('kockice', 'race');
      ruleSet = rs;
      match = { gameId, rules: rs.rules, setup: {} };
    } else {
      const rs = content.resolve('spinyamb', 'race');
      ruleSet = rs;
      match = { gameId, rules: rs.rules, setup: { streamKey: 'shared' } };
    }

    this.maxClients = match.rules.room.maxPlayers;
    this.autoDispose = true;
    this.host = new RoomHost({
      code,
      matchId: `on-${code}-${Date.now().toString(36)}`,
      seed: generateSeed(),
      rulesVersion: ruleSet.version,
      match,
      clock: systemClock,
      onChange: (room) => {
        if (room.status !== 'lobby') {
          void this.lock();
          this.chargeEnergy(room.players.map((p) => p.playerId));
        }
        if (this.mode === 'quick') this.scheduleQuickStart();
      },
      onEnd: (ranking, replays) => {
        const h = this.host;
        void results
          .record({ matchId: h.matchId, seed: h.seed, rulesVersion: h.rulesVersion, ruleSetId: ruleSet.id, match: h.match }, 'online', ranking, replays, this.accounts)
          .then(async (rec) => {
            console.log(`[race] ${rec.matchId} kraj, verifikovano=${rec.verified}, sumnjivo=${rec.suspicious}`);
            const valid = new Map(rec.verdicts.map((v) => [v.playerId, v.valid]));
            const rows = ranking.map((r) => ({ playerId: r.playerId, place: r.place, valid: valid.get(r.playerId) === true }));
            await deps!.rewards.grantRace(rec.matchId, rows, this.accounts);
            // javni meč: pobjednik dobije ⚡ nazad (PLAN A9.1)
            if (this.mode === 'quick' && rows.length > 1)
              for (const r of rows) if (r.place === 1 && r.valid) await deps!.energy?.refundOnline(r.playerId, h.matchId).catch((e) => console.error('[energy]', e));
            for (const r of rows) {
              if (!r.valid || !this.accounts.has(r.playerId)) continue;
              const score = ranking.find((x) => x.playerId === r.playerId)?.score;
              await deps!.progress.record(r.playerId, { gameId: h.match.gameId, score, raceWin: r.place === 1 && rows.length > 1 });
              const layoutVariant = (h.match.setup as { layout?: { variant?: string } }).layout?.variant;
              await deps!.activity?.played(r.playerId, { game: playGame(h.match.gameId, layoutVariant), mode: 'race', won: r.place === 1 && rows.length > 1, score: score ?? 0, ref: `race:${h.matchId}` });
            }
          })
          .catch((e) => console.error('[race] rezultat nije sačuvan', e));
      },
    });
    void this.setMetadata({ gameId, variant, mode: this.mode, code });
    if (this.mode === 'private') void this.setPrivate(true);

    this.onMessage(ONLINE_MESSAGE, (client: Client, payload: unknown) => {
      const r = ClientMessageSchema.safeParse(payload);
      const handle = this.handles.get(client.sessionId);
      if (!r.success || !handle) return client.send(ONLINE_MESSAGE, { t: 'error', code: 'BAD_MESSAGE', message: 'Neispravna poruka' });
      let msg = r.data;
      // identitet dolazi iz tokena (onAuth), ne iz poruke: klijent ne može glumiti drugog igrača
      if (msg.t === 'join') {
        const who = client.auth as ClientAuth;
        msg = { ...msg, playerId: who.playerId, name: who.name, medal: who.medal };
        this.joins.set(client.sessionId, msg);
      }
      handle.receive(msg);
    });

    this.onMessage(VOICE_MESSAGE, (client: Client, payload: unknown) => this.onVoice(client, payload));
  }

  /** Ulaz samo sa ispravnim access tokenom (gost je dovoljan za utrku). */
  async onAuth(_client: Client, options: Partial<RaceRoomOptions>): Promise<ClientAuth> {
    const claims = await deps!.tokens.verifyAccess(options?.accessToken);
    if (!claims) throw new Error('UNAUTHORIZED');
    // javni meč traži energiju (privatne sobe sa kodom su besplatne); skida se tek kad meč počne
    if (this.mode === 'quick' && deps!.energy && !(await deps!.energy.canPlayOnline(claims.sub))) throw new Error('NO_ENERGY');
    const medal = (await deps!.progress.badge(claims.sub).catch(() => null)) ?? undefined;
    return { playerId: claims.sub, name: claims.nick ?? `guest${claims.gn}`, medal };
  }

  onJoin(client: Client) {
    this.accounts.add((client.auth as ClientAuth).playerId);
    this.attach(client);
    void this.refreshVoice();
  }

  private attach(client: Client) {
    const handle = this.host.attach({
      send: (msg) => client.send(ONLINE_MESSAGE, msg),
      close: () => client.leave(),
    });
    this.handles.set(client.sessionId, handle);
  }

  private detach(client: Client) {
    this.handles.get(client.sessionId)?.closed();
    this.handles.delete(client.sessionId);
  }

  /** Prekid veze: igrač ima reconnectGraceSec da se vrati, za to vrijeme host ga vodi kao odsutnog. */
  async onDrop(client: Client) {
    this.detach(client);
    if (this.host.status === 'lobby') return;
    const grace = this.host.match.rules.room.reconnectGraceSec;
    if (grace > 0) await this.allowReconnection(client, grace);
  }

  onReconnect(client: Client) {
    this.attach(client);
    this.sendVoiceState(client);
    const join = this.joins.get(client.sessionId);
    if (join) this.handles.get(client.sessionId)!.receive(join);
  }

  onLeave(client: Client) {
    this.detach(client);
    this.joins.delete(client.sessionId);
    const id = (client.auth as ClientAuth | undefined)?.playerId;
    if (id && !this.clients.some((c) => (c.auth as ClientAuth).playerId === id)) {
      // nije se vratio u roku (ili je izašao): ostali vide da je izašao
      this.host.markLeft(id);
      this.voiceOn.delete(id);
      this.sendVoiceState();
    }
  }

  onDispose() {
    this.quickTimer?.clear();
    this.host.close();
  }

  // ─────────────────────────── glas ───────────────────────────

  /** Igrač ušao: ponovo izračunaj ko je sa kim u grupi (jedan upit) i javi svima. */
  private async refreshVoice() {
    if (!deps!.voice) return;
    const ids = this.clients.map((c) => (c.auth as ClientAuth).playerId);
    this.voicePairs = await deps!.voice.pairs(ids).catch((e) => (console.error('[voice]', e), this.voicePairs));
    this.sendVoiceState();
  }

  private voiceAllowed(a: string, b: string) {
    return a !== b && this.voicePairs.has(pairKey(a, b));
  }

  /** Svakom (ili jednom) igraču: s kim smije pričati i ko je uključio glas. */
  private sendVoiceState(only?: Client) {
    if (!deps!.voice) return;
    const ids = [...new Set(this.clients.map((c) => (c.auth as ClientAuth).playerId))];
    for (const c of only ? [only] : this.clients) {
      const me = (c.auth as ClientAuth).playerId;
      const peers = ids.filter((id) => this.voiceAllowed(me, id)).map((id) => ({ playerId: id, on: this.voiceOn.has(id), muted: this.voiceOn.get(id)?.muted ?? false }));
      const mine = this.voiceOn.get(me);
      const msg: VoiceHostMessage = { t: 'state', iceServers: peers.length ? deps!.voice.iceServers(me, Date.now()) : [], peers, me: { on: !!mine, muted: mine?.muted ?? false } };
      c.send(VOICE_MESSAGE, msg);
    }
  }

  /** Poruke glasa: uključi / utišaj, i offer / answer / ICE samo između igrača iz iste grupe koji su oba uključila glas. */
  private onVoice(client: Client, payload: unknown) {
    if (!deps!.voice) return;
    const r = VoiceClientMessageSchema.safeParse(payload);
    if (!r.success) return;
    const me = (client.auth as ClientAuth).playerId;
    const msg = r.data;
    const canTalk = this.clients.some((c) => this.voiceAllowed(me, (c.auth as ClientAuth).playerId));
    if (msg.t === 'voice') {
      if (msg.on && canTalk) this.voiceOn.set(me, { muted: this.voiceOn.get(me)?.muted ?? false });
      else this.voiceOn.delete(me);
      return this.sendVoiceState();
    }
    if (msg.t === 'muted') {
      const v = this.voiceOn.get(me);
      if (!v) return;
      v.muted = msg.muted;
      return this.sendVoiceState();
    }
    // signal: oba uključena i iz iste grupe; inače se tiho odbaci
    if (!this.voiceOn.has(me) || !this.voiceOn.has(msg.to) || !this.voiceAllowed(me, msg.to)) return;
    const out: VoiceHostMessage = { t: 'signal', from: me, signal: msg.signal };
    for (const c of this.clients) if ((c.auth as ClientAuth).playerId === msg.to) c.send(VOICE_MESSAGE, out);
  }

  /** Javni meč je počeo: svakom igraču jednom skini ⚡ (koliko ima; ulaz je provjeren u onAuth). */
  private charged = false;
  private chargeEnergy(playerIds: string[]) {
    if (this.charged || this.mode !== 'quick' || !deps!.energy) return;
    this.charged = true;
    const matchId = this.host.matchId;
    for (const id of new Set(playerIds)) void deps!.energy.spendOnline(id, matchId).catch((e) => console.error('[energy]', e));
  }

  /** Brzi meč: kreni kad je soba puna, ili `quickStartMs` poslije što ih je dovoljno. */
  private scheduleQuickStart() {
    const info = this.host.info;
    if (info.status !== 'lobby') return;
    const connected = info.players.filter((p) => p.connected).length;
    if (connected >= info.maxPlayers) {
      this.quickTimer?.clear();
      this.quickTimer = null;
      this.host.start();
      return;
    }
    if (connected < info.minPlayers) {
      this.quickTimer?.clear();
      this.quickTimer = null;
      return;
    }
    this.quickTimer ??= this.clock.setTimeout(() => {
      this.quickTimer = null;
      this.host.start();
    }, deps!.config.quickStartMs);
  }
}
