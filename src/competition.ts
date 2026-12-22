import { seriesLayout } from '@peakspin/engine-peaks';
import { hashJson, timingReport } from '@peakspin/net';
import { WireActionSchema } from '@peakspin/protocol';
import { generateSeed } from '@peakspin/rng';
import { PeaksRulesSchema, RoomSettingsSchema, applyRoomSettings, competitionSettings, isCompetitionGame, peaksBoard, seriesGameSettings, seriesSeed, type PeaksRules, type RoomSettings } from '@peakspin/rules-schema';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { wonOf, type ActivityService } from './activity';
import type { TokenService } from './auth/tokens';
import { builtinRules, type ContentStore } from './content';
import type { Db } from './db';
import type { Completed, ProgressService } from './progress';
import { walletOf, type RewardService } from './rewards';
import { SoloError, replayPeaksGame } from './solo';

export const CompetitionResultSchema = z.object({
  /** iz POST /competition/start (solo) ili iz poruke `start` (LAN); bez karte = za zabavu, bez rang liste */
  ticket: z.string().max(2000).optional(),
  /** za zabavu: postavke koje je igrač izabrao (uz kartu ih server ne gleda) */
  settings: RoomSettingsSchema.optional(),
  ruleSetId: z.string().min(1).max(80),
  rulesVersion: z.number().int().min(0),
  seed: z.string().min(1).max(64),
  /** odigrane runde redom (prekinuta serija ih ima manje i ne ide na rang listu) */
  games: z.array(z.object({ actions: z.array(WireActionSchema).min(1).max(2000) })).min(1).max(10),
});
export type CompetitionResultInput = z.infer<typeof CompetitionResultSchema>;

/** Koliko sat telefona smije odstupiti kad se provjerava trajanje igre. */
const PLAY_TOLERANCE_MS = 5000;

/**
 * Takmičenje u Solitaireu (Admir 2026-12-21): 10 rundi, samo katanac sa jednim ključem, svaka runda teža. Server izda kartu sa seedom,
 * telefon odigra i pošalje replay svih rundi, a server ponovo izračuna stolove i bodove i zbir upiše na rang listu.
 * Solo karta važi za jednog igrača, LAN karta (`group`) za svakoga u sobi (svako šalje svoje partije, jednom).
 * Online takmičenje ne ide ovuda: tamo je server domaćin (`RaceRoom.finishRun`).
 */
export class CompetitionService {
  activity?: ActivityService;
  constructor(
    private readonly db: Db,
    private readonly content: ContentStore,
    private readonly tokens: TokenService,
    private readonly rewards: RewardService,
    private readonly progress?: ProgressService,
  ) {}

  async start(playerId: string, sub: 'tripeaks' | 'golf' | 'pyramid', group: boolean) {
    const rs = this.content.resolve('peaks', 'race');
    const seed = generateSeed();
    const ticket = await this.tokens.signCompetition({ playerId, sub, seed, ruleSetId: rs.id, rulesVersion: rs.version, group });
    return { ticket, seed, ruleSetId: rs.id, rulesVersion: rs.version, rules: rs.rules };
  }

  private rules(id: string, version: number): PeaksRules {
    if (id === 'builtin') return builtinRules('peaks', 'race') as PeaksRules;
    try {
      const rs = this.content.getRuleSet(id, version);
      if (rs.game !== 'peaks') throw new Error();
      return PeaksRulesSchema.parse(rs.rules);
    } catch {
      throw new SoloError('UNKNOWN_RULES', `Nema pravila ${id} v${version}`);
    }
  }

  async submit(playerId: string, input: CompetitionResultInput, now = Date.now()) {
    let settings: RoomSettings | undefined = input.settings;
    let { ruleSetId, rulesVersion, seed } = input;
    let issuedAt: number | null = null;
    if (input.ticket) {
      const t = await this.tokens.verifyCompetition(input.ticket);
      if (!t || (!t.group && t.playerId !== playerId)) throw new SoloError('BAD_TOKEN');
      settings = competitionSettings(t.sub);
      ({ ruleSetId, rulesVersion, seed } = t);
      issuedAt = t.issuedAt;
    }
    if (!settings?.series || !isCompetitionGame('peaks', settings.sub) || input.games.length > settings.series.games) throw new SoloError('INVALID_REPLAY', 'postavke serije');
    const sub = settings.sub;
    const of = settings.series.games;
    const base = this.rules(ruleSetId, rulesVersion);
    const games = input.games.map((g, index) => {
      const s = seriesSeed(seed, index);
      const layout = seriesLayout({ variant: sub, seed: s, index, of, obstacles: settings.series!.obstacles, keys: settings.series!.keys, keyFrom: settings.series!.keyFrom });
      return replayPeaksGame(applyRoomSettings('peaks', base, seriesGameSettings(settings, index, 'peaks', of)), layout, s, g.actions);
    });
    const total = games.reduce((n, g) => n + g.score, 0);

    // rezultat ne može stići prije nego što je toliko vremena stvarno prošlo od izdavanja karte
    const played = input.games.reduce((n, g) => n + g.actions[g.actions.length - 1]!.at, 0);
    const tooFast = issuedAt !== null && now - issuedAt + PLAY_TOLERANCE_MS < played;
    const suspicious = tooFast || input.games.some((g) => timingReport(g.actions).suspicious);

    const ref = `series:${seed}`;
    const { granted, wallet } = await this.rewards.grant(playerId, issuedAt !== null ? 'solo' : 'offline', ref, games.flatMap((g) => this.rewards.gameItems('peaks', g)));
    let completed: Completed[] = [];
    if (granted.coins > 0 || granted.xp > 0) for (const g of games) completed = [...completed, ...((await this.progress?.record(playerId, g)) ?? [])];
    await this.activity?.played(playerId, { game: peaksBoard(sub), mode: issuedAt !== null ? 'solo' : 'offline', won: games.some((g) => wonOf(g)), score: total, ref: `${ref}:${hashJson(input.games.map((g) => g.actions.length))}` });

    let leaderboard = false;
    if (issuedAt !== null && !suspicious && games.length === of && total > 0) {
      try {
        await this.db.scoreEntry.create({ data: { playerId, gameId: peaksBoard(sub), score: total, seed: `${ref}:${playerId}` } });
      } catch (e) {
        if ((e as { code?: string }).code !== 'P2002') throw e; // isti rezultat poslan ponovo
      }
      leaderboard = true;
    }
    const after = completed.length ? walletOf(await this.db.player.findUniqueOrThrow({ where: { id: playerId } })) : wallet;
    return { score: total, granted, wallet: after, leaderboard, board: peaksBoard(sub), completed };
  }
}

export async function competitionRoutes(app: FastifyInstance, competition: CompetitionService, tokens: TokenService) {
  const playerOf = async (h: string | undefined) => (await tokens.verifyAccess(h?.startsWith('Bearer ') ? h.slice(7) : null))?.sub ?? null;

  app.post('/competition/start', async (req, reply) => {
    const id = await playerOf(req.headers.authorization);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    const b = z.object({ variant: z.enum(['tripeaks', 'golf', 'pyramid']), group: z.boolean().default(false) }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'BAD_REQUEST' });
    return competition.start(id, b.data.variant, b.data.group);
  });

  app.post('/competition/results', { bodyLimit: 4 * 1024 * 1024 }, async (req, reply) => {
    const id = await playerOf(req.headers.authorization);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    const b = CompetitionResultSchema.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'BAD_REQUEST', issues: b.error.issues });
    try {
      return await competition.submit(id, b.data);
    } catch (e) {
      if (e instanceof SoloError) return reply.code(422).send({ error: e.code, message: e.message });
      throw e;
    }
  });
}
