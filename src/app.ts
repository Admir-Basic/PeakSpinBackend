import cors from '@fastify/cors';
import { Server, LocalDriver, LocalPresence, matchMaker } from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';
import { ONLINE_ROOM, verifyMatch } from '@peakspin/net';
import { MatchSetupSchema, WireActionSchema } from '@peakspin/protocol';
import Fastify, { type FastifyServerOptions } from 'fastify';
import { z } from 'zod';
import { authRoutes } from './auth/routes';
import { appleVerifier, googleVerifier, type IdTokenVerifier } from './auth/idtoken';
import { createMailer } from './auth/mailer';
import { AuthService, type Mailer } from './auth/service';
import { TokenService, displayName } from './auth/tokens';
import { CampaignService, campaignRoutes } from './campaign';
import { EnergyService, energyRoutes } from './energy';
import { GiftService, giftRoutes } from './gifts';
import { AdService, adRoutes, admobKeys, type KeyProvider } from './ads';
import { IapService, iapRoutes } from './iap';
import { economyAdminRoutes } from './economy-admin';
import { ActivityService, activityAdminRoutes, activityRoutes } from './activity';
import { EventService, eventAdminRoutes, eventRoutes } from './events';
import { AdmobReportService } from './admob-report';
import { mmdbLookup, type GeoLookup } from './geo';
import { SocialService, socialRoutes } from './social';
import { LeaderboardService, RewardRulesError, RewardService, leaderboardRoutes } from './rewards';
import { SoloService, soloRoutes } from './solo';
import { DailyService, dailyRoutes } from './daily';
import { ProgressService, progressRoutes } from './progress';
import { LeagueService, leagueRoutes } from './leagues';
import { TournamentError, TournamentInputSchema, TournamentService, tournamentRoutes } from './tournaments';
import { SeasonService, rankListedRoute, seasonRoutes } from './seasons';
import { CompetitionService, competitionRoutes } from './competition';
import { defaultConfig, type ServerConfig } from './config';
import { createPrisma, type Db } from './db';
import { AdminAuthService, adminAccountRoutes } from './admin-auth';
import { AppVersionService, appVersionAdminRoutes, appVersionRoutes } from './app-version';
import { PUSH_TEXTS, PushService, createPushTransport, pushAdminRoutes, pushRoutes, type PushTransport } from './push';
import { ContactService, contactAdminRoutes, contactRoutes, createContactNotifier, type ContactNotifier } from './contact';
import { themeAssetRoutes } from './theme-assets';
import { ContentError, ContentStore, RuleSetInputSchema } from './content';
import { RaceRoom, setRaceRoomDeps, type RoomListingMeta } from './RaceRoom';
import { VoiceService } from './voice';
import { ResultStore, flatVerdict } from './results';

/** LAN rezultat koji telefon pošalje kad dobije internet (domaćin je bio autoritet, seed nije sa servera). */
const LanUploadSchema = z.object({
  matchId: z.string().min(1).max(80),
  seed: z.string().min(1).max(64),
  rulesVersion: z.number().int(),
  match: MatchSetupSchema,
  ranking: z.array(z.object({ playerId: z.string(), name: z.string(), place: z.number().int(), score: z.number(), detail: z.number().optional() })),
  replays: z
    .array(z.object({ playerId: z.string().min(1).max(64), name: z.string().max(24), actions: z.array(WireActionSchema).max(5000), claimedResult: z.unknown(), seed: z.string().max(160).optional() }))
    .min(1)
    .max(6),
});

/**
 * Server: Colyseus (sobe, port gamePort) i Fastify (REST, port httpPort).
 * Odvojeni portovi jer Colyseus 0.18 sam vodi /matchmake rute na svom HTTP serveru.
 */
export async function createServer(
  over: Partial<ServerConfig> = {},
  deps: {
    db?: Db;
    mailer?: Mailer;
    contactNotifier?: ContactNotifier;
    verifiers?: { google: IdTokenVerifier; apple: IdTokenVerifier };
    admobKeys?: KeyProvider;
    themeAssetsDir?: string;
    /** PLAN A14.1: država iz IP-a (testovi ubace svoju; inače MMDB fajl) */
    geo?: GeoLookup;
    /** PLAN A14.2: fetch za AdMob API (testovi) */
    admobFetch?: typeof fetch;
    /** push obavijesti: slanje (testovi ubace svoje) */
    pushTransport?: PushTransport;
  } = {},
) {
  const config = defaultConfig(over);
  const db = deps.db ?? createPrisma(config.databaseUrl);
  const tokens = new TokenService(config.jwtSecret);
  const auth = new AuthService(db, tokens, deps.mailer ?? createMailer(config), deps.verifiers ?? { google: googleVerifier(config.googleClientIds), apple: appleVerifier(config.appleClientIds) });
  const results = new ResultStore(db);
  const content = await ContentStore.load(db, config.layouts, config.campaignSeed);
  const rewards = new RewardService(db);
  await rewards.load();
  const leagues = new LeagueService(db, rewards);
  rewards.onXp(leagues);
  const progress = new ProgressService(db, rewards);
  await progress.load();
  const energy = new EnergyService(db);
  // statistika za dashboard: aktivnost igrača, partije, posjete web stranice
  const activity = new ActivityService(db, `web:${config.jwtSecret}`);
  // glas u online sobi: server samo spaja igrače iz iste grupe (zvuk ide telefon ↔ telefon)
  const voice = new VoiceService(db, config.voice);
  const social = new SocialService(db);
  // push obavijesti (src/push.ts): prijatelji, pozivi u sobu, puna energija, obavijest iz dashboarda
  const push = new PushService(db, deps.pushTransport ?? createPushTransport(config.push));
  social.events = {
    friendRequest: (from, to) => void push.notify([to], (l) => PUSH_TEXTS.friendRequest(l, displayName(from))).catch(() => {}),
    friendAccepted: (by, to) => void push.notify([to], (l) => PUSH_TEXTS.friendAccepted(l, displayName(by))).catch(() => {}),
    invite: (from, to, game) => void push.notify([to], (l) => PUSH_TEXTS.invite(l, displayName(from), game)).catch(() => {}),
  };
  setRaceRoomDeps({ config, results, content, tokens, rewards, progress, energy, activity, voice, social, scores: new LeaderboardService(db) });

  const game = new Server({ transport: new WebSocketTransport(), presence: new LocalPresence(), driver: new LocalDriver(), greet: false, gracefullyShutdown: false });
  game.define(ONLINE_ROOM, RaceRoom).filterBy(['gameId', 'mode', 'variant']);

  // trustProxy (PLAN A14.1): iza nginxa req.ip = IP igrača (X-Forwarded-For), za državu i limite po IP-u
  const httpOptions: FastifyServerOptions = { logger: false, bodyLimit: 2 * 1024 * 1024, trustProxy: config.trustProxy };
  const http = Fastify(httpOptions);
  await http.register(cors, { origin: true });

  http.get('/health', async () => {
    await db.$queryRaw`SELECT 1`;
    return { ok: true };
  });

  /** Aplikacija zna samo HTTP adresu servera; odavde dobije adresu Colyseusa. */
  http.get('/client-config', async (req) => ({
    gameUrl: config.publicGameUrl ?? `ws://${req.hostname.replace(/:\d+$/, '')}:${config.gamePort}`,
    providers: { email: true, google: config.googleClientIds.length > 0, apple: config.appleClientIds.length > 0 },
  }));

  // verzija aplikacije: nova verzija u storu i najmanja dozvoljena (dashboard → Verzija aplikacije)
  const appVersion = new AppVersionService(db);
  await appVersion.load();
  await appVersionRoutes(http, appVersion);

  // slike tema koje aplikacija preuzima (PLAN A12.4)
  await themeAssetRoutes(http, deps.themeAssetsDir);
  await authRoutes(http, auth, tokens);
  const campaign = new CampaignService(db, content, rewards, progress, energy);
  campaign.activity = activity;
  // stari zapisi napretka: koji ciljevi su ispunjeni (jednom, u pozadini)
  void campaign.backfillGoals().then((n) => n && http.log.info(`kampanja: ispunjeni ciljevi dopunjeni za ${n} zapisa`)).catch(() => {});
  await activityRoutes(http, activity, tokens, { geo: deps.geo ?? mmdbLookup(config.geoDbPath), geoHeader: config.geoHeader });
  // PLAN A21: analitika korištenja (ekrani, dugmad, partije, nivoi, reklame)
  const events = new EventService(db);
  await eventRoutes(http, events, tokens);
  // PLAN A14.2: službeni AdMob izvještaj (samo kad su podešeni ADMOB_* ključevi)
  const admobReport = new AdmobReportService(db, config.admobReport, deps.admobFetch);
  await campaignRoutes(http, campaign, tokens);
  await energyRoutes(http, energy, tokens);
  // PLAN A19.4, A19.6: dnevni poklon i sezonska propusnica
  await giftRoutes(http, new GiftService(db, rewards), tokens);
  // PLAN A9.3 / A9.4: nagrađene reklame (AdMob SSV) i kupovine u storu (RevenueCat)
  const ads = new AdService(db);
  await adRoutes(http, ads, tokens, { keys: deps.admobKeys ?? admobKeys(config.admobKeysUrl), devRewards: config.devRewards });
  const iap = new IapService(db, config.revenueCatSecretKey);
  await iapRoutes(http, iap, tokens, { webhookAuth: config.revenueCatWebhookAuth, devRewards: config.devRewards });
  await socialRoutes(http, social, tokens);
  await pushRoutes(http, push, tokens);
  const solo = new SoloService(db, content, tokens, rewards, progress);
  solo.activity = activity;
  await soloRoutes(http, solo, tokens);
  const competition = new CompetitionService(db, content, tokens, rewards, progress);
  competition.activity = activity;
  await competitionRoutes(http, competition, tokens);
  const daily = new DailyService(db, content, tokens, solo, rewards, `daily:${config.jwtSecret}`, progress);
  daily.activity = activity;
  await dailyRoutes(http, daily, tokens);
  await progressRoutes(http, progress, tokens);
  await leagueRoutes(http, leagues, tokens);
  const tournaments = new TournamentService(db, content, solo, rewards, progress);
  tournaments.activity = activity;
  await tournamentRoutes(http, tournaments, tokens);
  const boards = new LeaderboardService(db);
  await leaderboardRoutes(http, boards, tokens);
  const seasons = new SeasonService(db, rewards);
  await seasons.load();
  await rankListedRoute(http, db, tokens);
  await seasonRoutes(http, seasons, tokens, (me, scope, groupId) => boards.scopeIds(me, scope, groupId));
  const contact = new ContactService(db, deps.contactNotifier ?? createContactNotifier(config));
  const adminAuth = new AdminAuthService(db, { adminToken: config.adminToken, owner: config.adminAccounts.owner });
  const boot = await adminAuth.bootstrap();
  if (boot === 'created') console.log(`[admin] napravljen vlasnik dashboarda: ${config.adminAccounts.owner.username}`);
  await contactRoutes(http, contact);

  /** Javne sobe koje čekaju igrače (za listu "brzi meč" u aplikaciji). */
  http.get('/rooms', async () => {
    const rooms = await matchMaker.query({ name: ONLINE_ROOM });
    return rooms.filter((r) => !r.private && !r.locked).map((r) => ({ roomId: r.roomId, clients: r.clients, maxClients: r.maxClients, metadata: r.metadata }));
  });

  /**
   * Privatne sobe na listi (PLAN A13.1): otvorene i zaključane sobe u lobiju, za igru i način.
   * Šifra se nikad ne šalje, samo `locked`; soba u meču (zaključana u Colyseusu) i puna soba se ne vide.
   */
  http.get<{ Querystring: { game?: string; variant?: string } }>('/rooms/open', async (req) => {
    const rooms = await matchMaker.query({ name: ONLINE_ROOM });
    return rooms
      .filter((r) => {
        const m = r.metadata as RoomListingMeta | undefined;
        if (!m || m.mode !== 'private' || r.locked || r.clients >= r.maxClients) return false;
        if (m.visibility !== 'open' && m.visibility !== 'locked') return false;
        return (!req.query.game || m.gameId === req.query.game) && (!req.query.variant || m.variant === req.query.variant);
      })
      .slice(0, 50)
      .map((r) => {
        const m = r.metadata as RoomListingMeta;
        return { code: m.code, gameId: m.gameId, sub: m.sub, hostName: m.hostName ?? '?', clients: r.clients, maxClients: r.maxClients, locked: m.visibility === 'locked', timeSec: m.timeSec, sameDeal: m.sameDeal, firstEnds: m.firstEnds, ...(m.games ? { games: m.games } : {}), ...(m.fun ? { fun: true } : {}), ...(m.ranked ? { ranked: true } : {}) };
      });
  });

  http.get<{ Params: { id: string } }>('/matches/:id', async (req, reply) => {
    const rec = await results.get(req.params.id);
    if (!rec) return reply.code(404).send({ error: 'NOT_FOUND' });
    return rec;
  });

  /** LAN meč: provjera replaya. Prihvata se za grupne statistike, nikad kao "verified" (rangirano). */
  http.post('/replays', async (req, reply) => {
    const parsed = LanUploadSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'BAD_REQUEST', detail: parsed.error.message });
    const b = parsed.data;
    const info = { matchId: `lan-${b.matchId}`, seed: b.seed, rulesVersion: b.rulesVersion, match: b.match };
    const verdicts = verifyMatch(info, b.replays);
    if (!verdicts.every((v) => v.verdict.valid)) return reply.code(422).send({ error: 'INVALID_REPLAY', verdicts: verdicts.map(flatVerdict) });
    const rec = await results.record(info, 'lan', b.ranking, b.replays);
    return { matchId: rec.matchId, verified: rec.verified, suspicious: rec.suspicious };
  });

  /** Javno: pravila koja trenutno važe (aplikacija ih kasnije koristi za solo i prikaz). */
  http.get<{ Params: { game: string }; Querystring: { mode?: string } }>('/rules/:game', async (req, reply) => {
    const game = req.params.game;
    if (game !== 'peaks' && game !== 'spinyamb' && game !== 'freecell' && game !== 'kockice' && game !== 'spider' && game !== 'blocks' && game !== 'blockfit' && game !== 'ludo' && game !== 'hexa' && game !== 'five' && game !== 'tictac') return reply.code(404).send({ error: 'NOT_FOUND' });
    const mode = (req.query.mode ?? 'quick') as 'quick';
    const rs = content.resolve(game as 'peaks', mode);
    return { id: rs.id, version: rs.version, rulesHash: rs.rulesHash, rules: rs.rules };
  });
  http.get('/layouts', async () => content.quickLayouts());

  /** Sadržaj za aplikaciju u jednom odgovoru; If-None-Match → 304 kad se ništa nije promijenilo. */
  http.get('/content', async (req, reply) => {
    const { etag, body } = content.clientContent();
    reply.header('etag', etag).header('cache-control', 'no-cache');
    if (req.headers['if-none-match'] === etag) return reply.code(304).send();
    return body;
  });

  // ─────────────────────────── admin (x-admin-token) ───────────────────────────
  await http.register(async (admin) => {
    admin.addHook('onRequest', async (req, reply) => {
      if (req.headers['x-admin-token'] !== config.adminToken) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    });
    // nalozi za dashboard: prijava, refresh, vlasnik i admini, dnevnik (src/admin-auth.ts)
    await adminAccountRoutes(admin, adminAuth, config.adminAccounts.required);
    admin.setErrorHandler((err, _req, reply) => {
      if (err instanceof ContentError) {
        const status = err.code === 'NOT_FOUND' ? 404 : err.code === 'INVALID' ? 422 : 409;
        return reply.code(status).send({ error: err.code, message: err.message, issues: err.issues });
      }
      return reply.code(500).send({ error: 'INTERNAL', message: String(err) });
    });

    admin.get<{ Querystring: { game?: 'peaks' | 'spinyamb' | 'freecell' | 'kockice' | 'spider' | 'blocks' | 'blockfit' | 'ludo' | 'hexa' | 'five' | 'tictac' } }>('/rulesets', async (req) => content.listRuleSets(req.query.game));
    admin.get<{ Params: { id: string } }>('/rulesets/:id', async (req) => ({ current: content.getRuleSet(req.params.id), versions: content.versions(req.params.id).map(({ rules: _r, ...v }) => v) }));
    admin.post('/rulesets', async (req, reply) => {
      const b = RuleSetInputSchema.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: 'BAD_REQUEST', issues: b.error.issues });
      return content.createRuleSet(b.data);
    });
    admin.put<{ Params: { id: string } }>('/rulesets/:id', async (req, reply) => {
      const b = RuleSetInputSchema.omit({ game: true }).safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: 'BAD_REQUEST', issues: b.error.issues });
      return content.updateRuleSet(req.params.id, b.data);
    });
    admin.post<{ Params: { id: string } }>('/rulesets/:id/publish', async (req) => content.publishRuleSet(req.params.id));
    admin.get<{ Querystring: { game: 'peaks' | 'spinyamb' | 'freecell' | 'kockice' | 'spider' | 'blocks' | 'blockfit' | 'ludo' | 'hexa' | 'five' | 'tictac'; mode?: string } }>('/resolve', async (req) => {
      const mode = (req.query.mode ?? 'race') as 'race';
      const g = req.query.game;
      const rs = content.resolve((g === 'spinyamb' || g === 'freecell' || g === 'kockice' || g === 'spider' || g === 'blocks' || g === 'blockfit' || g === 'ludo' || g === 'hexa' || g === 'five' || g === 'tictac' ? g : 'peaks') as 'peaks', mode);
      return { id: rs.id, version: rs.version, name: rs.name };
    });

    // kampanje (PLAN A8): nacrt → objava (jedna objavljena po igri)
    admin.get('/campaigns', async () => content.listCampaigns().map(({ campaign, ...c }) => ({ ...c, name: campaign.name, chapters: campaign.chapters.length, levels: campaign.chapters.reduce((n, ch) => n + ch.levels.length, 0) })));
    admin.get<{ Params: { id: string } }>('/campaigns/:id', async (req) => ({ current: content.getStoredCampaign(req.params.id), versions: content.campaignVersions(req.params.id).map(({ campaign: _c, ...v }) => v) }));
    admin.put<{ Params: { id: string } }>('/campaigns/:id', async (req, reply) => {
      const body = req.body as { id?: string } | null;
      if (!body || body.id !== req.params.id) return reply.code(400).send({ error: 'BAD_REQUEST', message: 'id u putanji i tijelu se razlikuju' });
      return content.saveCampaign(body);
    });
    admin.post<{ Params: { id: string } }>('/campaigns/:id/publish', async (req) => content.publishCampaign(req.params.id));

    admin.get('/layouts', async () => content.listLayouts());
    admin.get<{ Params: { id: string } }>('/layouts/:id', async (req) => content.getLayout(req.params.id));
    admin.put<{ Params: { id: string } }>('/layouts/:id', async (req, reply) => {
      const body = req.body as { id?: string } | null;
      if (!body || body.id !== req.params.id) return reply.code(400).send({ error: 'BAD_REQUEST', message: 'id u putanji i tijelu se razlikuju' });
      return content.saveLayout(body);
    });
    admin.delete<{ Params: { id: string } }>('/layouts/:id', async (req) => {
      await content.deleteLayout(req.params.id);
      return { ok: true };
    });

    admin.get('/matches', async () => results.list(100));

    // turniri: lista, detalji (poredak) i novi turnir
    admin.get('/tournaments', async () => tournaments.list(null));
    admin.get<{ Params: { id: string } }>('/tournaments/:id', async (req, reply) => {
      try {
        return await tournaments.get(req.params.id, null);
      } catch (e) {
        if (e instanceof TournamentError) return reply.code(404).send({ error: e.code, message: e.message });
        throw e;
      }
    });
    admin.post('/tournaments', async (req, reply) => {
      const b = TournamentInputSchema.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: 'BAD_REQUEST', issues: b.error.issues });
      try {
        return await tournaments.create(b.data);
      } catch (e) {
        if (e instanceof TournamentError) return reply.code(e.code === 'EXISTS' ? 409 : 422).send({ error: e.code, message: e.message });
        throw e;
      }
    });
    // misije, dostignuća i grupni izazov (forma iz packages/docs/schema/missions.schema.json)
    admin.get('/missions', async () => progress.load());
    admin.put('/missions', async (req, reply) => {
      const r = await progress.update(req.body);
      return r.ok ? r : reply.code(422).send({ error: 'INVALID', issues: r.issues });
    });
    // sezone (forma iz packages/docs/schema/seasons.schema.json)
    admin.get('/seasons', async () => seasons.load());
    admin.put('/seasons', async (req, reply) => {
      const r = await seasons.update(req.body);
      return r.ok ? r : reply.code(422).send({ error: 'INVALID', issues: r.issues });
    });
    // poruke sa kontakt forme web stranice
    await contactAdminRoutes(admin, contact);
    // verzija aplikacije (najnovija i minimalna po platformi)
    await appVersionAdminRoutes(admin, appVersion);
    // push obavijesti: stanje i slanje iz dashboarda
    await pushAdminRoutes(admin, push);
    // ekonomija (PLAN A9 faza 4): igrači, istorija, poklon, statistika
    await economyAdminRoutes(admin, db, ads);
    // statistika (pregled, igrači): aktivnost, partije, web, reklame i kupovine
    await activityAdminRoutes(
      admin,
      activity,
      content,
      async () => {
        const rooms = await matchMaker.query({ name: ONLINE_ROOM });
        return { rooms: rooms.length, players: rooms.reduce((n, r) => n + r.clients, 0) };
      },
      admobReport,
    );
    // analitika korištenja: izvještaji i vremenska linija igrača
    await eventAdminRoutes(admin, events, content);
    // pravila nagrada (forma iz packages/docs/schema/rewards.schema.json)
    admin.get('/rewards', async () => rewards.load());
    admin.put('/rewards', async (req, reply) => {
      try {
        return await rewards.update(req.body);
      } catch (e) {
        if (e instanceof RewardRulesError) return reply.code(422).send({ error: 'INVALID', issues: e.issues });
        throw e;
      }
    });
  }, { prefix: '/admin' });

  return {
    config,
    db,
    adminAuth,
    auth,
    tokens,
    results,
    content,
    rewards,
    progress,
    leagues,
    solo,
    competition,
    tournaments,
    seasons,
    appVersion,
    push,
    game,
    http,
    admobReport,
    async listen() {
      await game.listen(config.gamePort, config.host);
      await http.listen({ port: config.httpPort, host: config.host });
      admobReport.start();
      push.start();
      return { gamePort: config.gamePort, httpPort: config.httpPort };
    },
    async close() {
      admobReport.stop();
      push.stop();
      await http.close();
      await game.gracefullyShutdown(false);
      if (!deps.db) await db.$disconnect();
    },
  };
}
