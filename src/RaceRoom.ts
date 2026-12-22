import { Room, type Client } from '@colyseus/core';
import type { TokenService } from './auth/tokens';
import { ONLINE_MESSAGE, RoomHost, randomRoomCode, systemClock, type PeerHandle } from '@peakspin/net';
import { ClientMessageSchema, VOICE_MESSAGE, VoiceClientMessageSchema, type ClientMessage, type MatchSetup, type RoomInfo, type VoiceHostMessage } from '@peakspin/protocol';
import { generateSeed } from '@peakspin/rng';
import { seriesLayout, type SeriesVariant } from '@peakspin/engine-peaks';
import { applyRoomSettings, startRoomSettings, isCompetitionGame, peaksBoard, fivePoints, ludoPoints, tictacPoints, seriesMahjongLayout, seriesRampGame, validRoomSub, type BoardId, type PeaksVariant, type RoomSettings } from '@peakspin/rules-schema';
import type { ServerConfig } from './config';
import type { ContentStore } from './content';
import type { ResultStore } from './results';
import { playGame, type ActivityService } from './activity';
import type { EnergyService } from './energy';
import type { ProgressService } from './progress';
import type { RewardService } from './rewards';
import { pairKey, type VoiceService } from './voice';

export interface RaceRoomOptions {
  gameId: 'peaks' | 'spinyamb' | 'freecell' | 'kockice' | 'spider' | 'blocks' | 'blockfit' | 'ludo' | 'hexa' | 'five' | 'tictac';
  /** quick = javni brzi meč (joinOrCreate), private = soba sa kodom (create + joinById) */
  mode: 'quick' | 'private';
  /**
   * Način ili težina (filterBy: brzi meč spaja samo isti izbor). Peaks: 'tripeaks' | 'golf' | 'pyramid' | 'mahjong'
   * ('classic' = stari klijent: bilo koji Peaks raspored), Spider / FreeCell: 'easy' | 'medium' | 'hard',
   * Spin Yamb: 'sprint' | 'classic', Kockice: 'standard'. Klijent ga uvijek šalje (filterBy ne filtrira polje koje nije poslano).
   */
  variant?: string;
  /** access token iz /auth (gost ili registrovan) */
  accessToken?: string;
  /** šifra zaključane sobe (PLAN A13.1), kod ulaza sa joinById */
  password?: string;
}

/** Soba na listi soba (`GET /rooms/open`): bez šifre, samo da li je zaključana. */
export interface RoomListingMeta {
  gameId: string;
  variant?: string;
  sub?: string;
  mode: 'quick' | 'private';
  code: string;
  visibility?: 'code' | 'open' | 'locked';
  hostName?: string;
  /** postavke ukratko (lista pokaže trajanje, isto dijeljenje, kraj) */
  timeSec?: number;
  sameDeal?: boolean;
  firstEnds?: boolean;
  /** serija partija (A13.2): broj partija (bez polja = jedna) */
  games?: number;
  /** zabavni mod (A13.5) */
  fun?: boolean;
  /** takmičenje (10 rundi, ide na rang listu) */
  ranked?: boolean;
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
  /** pozivi u sobu: pozvani ulazi u zaključanu sobu bez šifre */
  social?: { invitedTo(toId: string, roomCode: string, fromIds: string[]): Promise<boolean> };
  /** rang liste (Ne ljuti se, Pet u nizu, Iks-oks, takmičenje u Solitaireu): upis bodova online partije; bez njega (testovi) nema upisa */
  scores?: { add(playerId: string, board: BoardId, score: number, seed: string): Promise<void> };
}

interface SeriesRun {
  firstMatchId: string;
  games: Promise<void>[];
  totals: Map<string, { score: number; clean: number }>;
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
    const gameId = options.gameId === 'peaks' || options.gameId === 'freecell' || options.gameId === 'kockice' || options.gameId === 'spider' || options.gameId === 'blocks' || options.gameId === 'blockfit' || options.gameId === 'ludo' || options.gameId === 'hexa' || options.gameId === 'five' || options.gameId === 'tictac' ? options.gameId : 'spinyamb';
    this.mode = options.mode === 'private' ? 'private' : 'quick';
    const code = randomRoomCode(5);
    this.roomId = code;

    const variant = gameId === 'peaks' && options.variant === 'mahjong' ? 'mahjong' : undefined;
    // način / težina iz opcija (provjeren); stari Peaks klijent šalje 'classic' = bilo koji raspored osim Mahjonga
    const legacyPeaks = gameId === 'peaks' && options.variant === 'classic';
    const sub = legacyPeaks ? undefined : validRoomSub(gameId, options.variant) ? options.variant : gameId === 'peaks' ? 'tripeaks' : gameId === 'spinyamb' ? 'sprint' : gameId === 'tictac' ? 'classic' : gameId === 'kockice' || gameId === 'blocks' || gameId === 'blockfit' || gameId === 'ludo' || gameId === 'hexa' || gameId === 'five' ? undefined : 'medium';
    // pravila: objavljeni RuleSet za mod "race" (admin), inače ugrađeni default, pa postavke sobe
    const rs = content.resolve(gameId as 'peaks', 'race');
    const ruleSet: { id: string; version: number } = rs;
    // Mahjong i Peaks se ne miješaju: Mahjong soba bira samo Mahjong nivoe, Peaks soba samo izabrani način
    const layoutsFor = (s: RoomSettings) => {
      if (s.sub === 'mahjong') return content.quickLayouts('mahjong');
      const all = content.quickLayouts().filter((l) => l.variant !== 'mahjong');
      const pick = s.sub ? all.filter((l) => l.variant === (s.sub as PeaksVariant)) : all;
      return pick.length ? pick : all;
    };
    const buildMatch = (s: RoomSettings, game?: { index: number; of: number; seed: string }): MatchSetup => {
      const rules = applyRoomSettings(gameId, rs.rules, s) as never;
      // serija (A13.2): sto partije iz generatora (isti kao na LAN-u), od manjeg ka većem sa izabranim preprekama
      if (gameId === 'peaks' && game && s.sub && s.sub !== 'mahjong') {
        return { gameId, rules, setup: { layout: seriesLayout({ variant: s.sub as SeriesVariant, seed: game.seed, index: game.index, of: game.of, obstacles: s.series?.obstacles ?? [], keys: s.series?.keys, keyFrom: s.series?.keyFrom }) } };
      }
      if (gameId === 'peaks') {
        const layouts = layoutsFor(s);
        if (layouts.length === 0) throw new Error('NO_LAYOUT');
        // Mahjong serija: od manjeg ka većem rasporedu (`seriesMahjongLayout`, isto na LAN-u)
        if (game && s.sub === 'mahjong') return { gameId, rules, setup: { layout: seriesMahjongLayout(layouts, game.index, game.of) } };
        return { gameId, rules, setup: { layout: layouts[Math.floor(Math.random() * layouts.length)]! } };
      }
      if (gameId === 'spinyamb') return { gameId, rules, setup: { streamKey: 'shared' } };
      // Ne ljuti se: mjesta i boje postavlja RoomHost pri startu (ko je u sobi, botovi u praznim mjestima)
      if (gameId === 'ludo') return { gameId, rules, setup: { colors: [0, 2] } };
      if (gameId === 'five' || gameId === 'tictac') return { gameId, rules, setup: { colors: [0, 1] } } as MatchSetup;
      return { gameId, rules, setup: {} } as MatchSetup;
    };
    // Solitaire: i javni meč i nova soba kreću kao takmičenje (10 rundi, 1 ključ, isti raspored za sve)
    const settings = startRoomSettings(gameId, rs.rules, sub);
    const match = buildMatch(settings);
    // privatna soba: vlasnik mijenja postavke (način ostaje u istoj igri: Mahjong soba ostaje Mahjong)
    const configure = (s: RoomSettings, game?: { index: number; of: number; seed: string }): MatchSetup | null => {
      // serija (sve igre od 2026-12-15): prepreke samo za Solitaire, rast težine samo FreeCell i Spider
      const series = s.series ? { ...s.series, obstacles: gameId === 'peaks' && !variant ? s.series.obstacles : [], ...(seriesRampGame(gameId) ? {} : { ramp: undefined }) } : undefined;
      if (series && !series.ramp) delete series.ramp;
      const fixed: RoomSettings = { ...(variant ? { ...s, sub: 'mahjong' } : s), series };
      if (!series) delete fixed.series;
      if (!validRoomSub(gameId, fixed.sub) || (gameId === 'peaks' && !variant && fixed.sub === 'mahjong')) return null;
      return buildMatch(fixed, game);
    };

    this.maxClients = match.rules.room.maxPlayers;
    this.autoDispose = true;
    this.host = new RoomHost({
      code,
      matchId: `on-${code}-${Date.now().toString(36)}`,
      seed: generateSeed(),
      rulesVersion: ruleSet.version,
      match,
      settings,
      editable: this.mode === 'private',
      // javni meč: postavke se ne mijenjaju (editable), ali serija takmičenja slaže svaku rundu
      configure: this.mode === 'private' || settings.series ? configure : undefined,
      onRematch: () => ({ seed: generateSeed(), matchId: `on-${code}-${Date.now().toString(36)}` }),
      clock: systemClock,
      ...(deps.config.raceCountdownMs !== undefined ? { countdownMs: deps.config.raceCountdownMs } : {}),
      onChange: (room) => {
        if (this.mode === 'private') this.updateListing(room);
        if (room.status !== 'lobby') {
          void this.lock();
          this.chargeEnergy(room.players.map((p) => p.playerId));
        } else if (this.mode === 'private' && this.locked) {
          // Igraj opet: soba je opet u lobiju, prijatelji mogu ući sa kodom
          void this.unlock();
        }
        if (this.mode === 'quick') this.scheduleQuickStart();
      },
      onEnd: (ranking, replays) => {
        // vrijednosti meča odmah: u seriji (A13.2) sljedeća partija mijenja meč dok se ovaj još upisuje
        const h = { matchId: this.host.matchId, seed: this.host.seed, rulesVersion: this.host.rulesVersion, match: this.host.match };
        // Ne ljuti se (PLAN A16.8 faza 5): bodovi za rang listu po plasmanu i protivnicima, samo Klasik
        const ludo = h.match.gameId === 'ludo' ? this.host.ludoOutcome : null;
        // Pet u nizu (PLAN A18.3): isto, zbir bodova; neriješeno nije pobjeda
        const five = h.match.gameId === 'five' ? this.host.fiveOutcome : null;
        // Iks-oks (PLAN A18.4): bodovi po načinu i protivniku (Klasik neriješeno 0, Tabla u tabli ×2)
        const tictac = h.match.gameId === 'tictac' ? this.host.tictacOutcome : null;
        const of = this.host.seriesOf;
        const index = this.host.seriesGame;
        if (index === 0) this.seriesRun = { firstMatchId: h.matchId, games: [], totals: new Map() };
        const run = this.seriesRun;
        const ranked = h.match.gameId === 'peaks' && !!this.host.settings?.ranked && isCompetitionGame('peaks', this.host.settings.sub) ? this.host.settings.sub : null;
        const saved = results
          .record({ matchId: h.matchId, seed: h.seed, rulesVersion: h.rulesVersion, ruleSetId: ruleSet.id, match: h.match }, 'online', ranking, replays, this.accounts)
          .then(async (rec) => {
            console.log(`[race] ${rec.matchId} kraj, verifikovano=${rec.verified}, sumnjivo=${rec.suspicious}`);
            const valid = new Map(rec.verdicts.map((v) => [v.playerId, v.valid]));
            for (const r of ranking) {
              const t = run.totals.get(r.playerId) ?? { score: 0, clean: 0 };
              t.score += r.score;
              if (rec.verdicts.some((v) => v.playerId === r.playerId && v.valid && !v.suspicious)) t.clean += 1;
              run.totals.set(r.playerId, t);
            }
            const rows = ranking.map((r) => ({ playerId: r.playerId, place: r.place, valid: valid.get(r.playerId) === true }));
            await deps!.rewards.grantRace(rec.matchId, rows, this.accounts);
            // javni meč: pobjednik dobije ⚡ nazad (PLAN A9.1); serija: pobjednik po zbiru, na kraju
            if (of === 1 && this.mode === 'quick' && rows.length > 1)
              for (const r of rows) if (r.place === 1 && r.valid) await deps!.energy?.refundOnline(r.playerId, h.matchId).catch((e) => console.error('[energy]', e));
            for (const r of rows) {
              if (!r.valid || !this.accounts.has(r.playerId)) continue;
              let score = ranking.find((x) => x.playerId === r.playerId)?.score;
              const seat = ludo ? ludo.seats.findIndex((x) => x.playerId === r.playerId) : -1;
              if (ludo && seat >= 0) {
                score = ludoPoints(ludo.seats.map((x) => x.place), ludo.kinds, seat);
                if (!ludo.fun) await deps!.scores?.add(r.playerId, 'ludo', score, `ludo:${h.matchId}:${r.playerId}`).catch((e) => console.error('[race] ludo rang lista', e));
              }
              const fiveSeat = five ? five.seats.findIndex((x) => x.playerId === r.playerId) : -1;
              if (five && fiveSeat >= 0) {
                score = fivePoints(five.seats.map((x) => x.place), five.kinds, fiveSeat, five.draw);
                await deps!.scores?.add(r.playerId, 'five', score, `five:${h.matchId}:${r.playerId}`).catch((e) => console.error('[race] five rang lista', e));
              }
              const ttSeat = tictac ? tictac.seats.findIndex((x) => x.playerId === r.playerId) : -1;
              if (tictac && ttSeat >= 0) {
                score = tictacPoints({ places: tictac.seats.map((x) => x.place), draw: tictac.draw }, tictac.kinds[1 - ttSeat] ?? 'human', ttSeat, tictac.mode);
                await deps!.scores?.add(r.playerId, 'tictac', score, `tictac:${h.matchId}:${r.playerId}`).catch((e) => console.error('[race] tictac rang lista', e));
              }
              const ludoFacts = tictac && ttSeat >= 0 ? { tictacWin: !tictac.draw && tictac.seats[ttSeat]!.place === 1 } : ludo && seat >= 0 ? { ludoWin: ludo.seats[seat]!.place === 1, captures: ludo.seats[seat]!.captures } : five && fiveSeat >= 0 ? { fiveWin: !five.draw && five.seats[fiveSeat]!.place === 1 } : {};
              await deps!.progress.record(r.playerId, { gameId: h.match.gameId, score, raceWin: r.place === 1 && rows.length > 1 && !five?.draw && !tictac?.draw, ...ludoFacts });
              const layoutVariant = (h.match.setup as { layout?: { variant?: string } }).layout?.variant;
              await deps!.activity?.played(r.playerId, { game: playGame(h.match.gameId, layoutVariant), mode: 'race', won: r.place === 1 && rows.length > 1, score: score ?? 0, ref: `race:${h.matchId}` });
            }
          })
          .catch((e) => console.error('[race] rezultat nije sačuvan', e));
        run.games.push(saved);
        if (of > 1 && index === of - 1) void Promise.all(run.games).then(() => this.finishRun(run, of, ranked)).catch((e) => console.error('[race] takmičenje', e));
      },
    });
    const meta: RoomListingMeta = { gameId, variant: options.variant, sub, mode: this.mode, code };
    void this.setMetadata(meta);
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
    // zaključana soba (A13.1): vlasnik i ko je već u sobi ulaze, pozvani od nekog iz sobe isto, ostali sa šifrom
    if (this.host.locked) {
      const inRoom = this.host.info.players.map((p) => p.playerId);
      if (!inRoom.includes(claims.sub) && deps!.social && (await deps!.social.invitedTo(claims.sub, this.roomId, inRoom).catch(() => false))) this.host.admit(claims.sub);
      const err = this.host.checkPassword(claims.sub, typeof options?.password === 'string' ? options.password.slice(0, 32) : undefined);
      if (err) throw new Error(err);
    }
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

  /** Privatna soba: lista soba vidi vidljivost, ime vlasnika i postavke (šifru nikad). */
  private updateListing(room: RoomInfo) {
    const s = room.settings;
    const owner = room.players.find((p) => p.isHost);
    const meta: RoomListingMeta = {
      ...(this.metadata as RoomListingMeta),
      visibility: s?.visibility ?? 'code',
      ...(owner ? { hostName: owner.name } : {}),
      ...(s ? { timeSec: s.timeSec, sameDeal: s.sameDeal, firstEnds: s.firstEnds, sub: s.sub } : {}),
      games: s?.series && s.series.games > 1 ? s.series.games : undefined,
      fun: s?.fun ? true : undefined,
      ranked: s?.ranked ? true : undefined,
    };
    void this.setMetadata(meta);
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
  /** serija u toku: upisi partija i zbir po igraču (`clean` = partije sa ispravnim i nesumnjivim replayem) */
  private seriesRun: SeriesRun = { firstMatchId: '', games: [], totals: new Map() };

  /** Kraj serije: takmičenje ide na rang listu (zbir svih rundi), pobjednik javnog meča dobije ⚡ nazad. */
  private async finishRun(run: SeriesRun, of: number, ranked: PeaksVariant | null) {
    const list = [...run.totals].filter(([id]) => this.accounts.has(id));
    if (ranked) for (const [id, t] of list) if (t.clean === of) await deps!.scores?.add(id, peaksBoard(ranked), t.score, `race:${run.firstMatchId}:${id}`);
    if (this.mode !== 'quick' || list.length < 2) return;
    const best = Math.max(...list.map(([, t]) => t.score));
    for (const [id, t] of list) if (t.score === best && t.clean > 0) await deps!.energy?.refundOnline(id, run.firstMatchId);
  }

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
