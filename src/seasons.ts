import { BOARD_IDS, BoardIdSchema, DEFAULT_SEASON_RULES, SeasonRulesSchema, seasonById, seasonOf, seasonPrize, type BoardId, type Season, type SeasonRules } from '@peakspin/rules-schema';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { displayName, type TokenService } from './auth/tokens';
import { Prisma, table, type Db } from './db';
import type { RewardService, Scope } from './rewards';

/** Sezona ide po rang listi (način Peaksa ima svoju): peaks, peaks-golf, peaks-pyramid, peaks-mahjong, spinyamb, freecell, kockice, spider. */
type GameId = BoardId;
const GAMES: readonly GameId[] = BOARD_IDS;

export interface SeasonRow {
  rank: number;
  playerId: string;
  name: string;
  /** zbir `countBest` najboljih rezultata */
  points: number;
  /** sve partije u sezoni (za `minGames`) */
  games: number;
}

const ranked = <T extends { rank: number; points: number }>(rows: T[]) => {
  rows.forEach((r, i) => (r.rank = i > 0 && rows[i - 1]!.points === r.points ? rows[i - 1]!.rank : i + 1));
  return rows;
};

/**
 * Sezone (kalendarski mjesec, UTC). Bodovi = zbir `countBest` najboljih rezultata u mjesecu
 * (ScoreEntry, iste partije kao rang lista). Prethodna sezona se obračunava lijeno: prvi zahtjev
 * poslije kraja podijeli nagrade (SeasonSettlement je brava, RewardLedger čuva od duplih nagrada).
 */
export class SeasonService {
  private rules: SeasonRules = DEFAULT_SEASON_RULES;

  constructor(
    private readonly db: Db,
    private readonly rewards: RewardService,
  ) {}

  get current() {
    return this.rules;
  }

  async load() {
    const row = await this.db.setting.findFirst({ where: { key: 'seasons' }, orderBy: { version: 'desc' } });
    const parsed = row ? SeasonRulesSchema.safeParse(row.value) : null;
    this.rules = parsed?.success ? parsed.data : DEFAULT_SEASON_RULES;
    return { version: row?.version ?? 0, rules: this.rules };
  }

  async update(raw: unknown) {
    const r = SeasonRulesSchema.safeParse(raw);
    if (!r.success) return { ok: false as const, issues: r.error.issues };
    const last = await this.db.setting.findFirst({ where: { key: 'seasons' }, orderBy: { version: 'desc' } });
    const row = await this.db.setting.create({ data: { key: 'seasons', version: (last?.version ?? 0) + 1, value: r.data as object } });
    this.rules = r.data;
    return { ok: true as const, version: row.version, rules: this.rules };
  }

  /** Poredak sezone; `ids` = samo ti igrači (prijatelji, grupa). Isti bodovi = isto mjesto. */
  async standings(gameId: GameId, season: Season, ids: string[] | null): Promise<SeasonRow[]> {
    if (ids && ids.length === 0) return [];
    const k = this.rules.countBest;
    const only = ids ? Prisma.sql`AND "playerId"::text IN (${Prisma.join(ids)})` : Prisma.empty;
    const rows = await this.db.$queryRaw<{ playerId: string; points: bigint | null; games: bigint }[]>`
      SELECT "playerId"::text AS "playerId", SUM(score) FILTER (WHERE rn <= ${k}) AS points, MAX(total) AS games
      FROM (
        SELECT "playerId", score,
               ROW_NUMBER() OVER (PARTITION BY "playerId" ORDER BY score DESC) AS rn,
               COUNT(*) OVER (PARTITION BY "playerId") AS total
        FROM ${table(this.db, 'ScoreEntry')}
        WHERE "gameId" = ${gameId} AND "createdAt" >= ${season.startsAt} AND "createdAt" < ${season.endsAt} ${only}
      ) t
      GROUP BY "playerId"`;
    const players = await this.db.player.findMany({ where: { id: { in: rows.map((r) => r.playerId) } } });
    const byId = new Map(players.map((p) => [p.id, p]));
    return ranked(
      rows
        .filter((r) => byId.has(r.playerId))
        .map((r) => ({ rank: 0, playerId: r.playerId, name: displayName(byId.get(r.playerId)!), points: Number(r.points ?? 0), games: Number(r.games) }))
        .sort((a, b) => b.points - a.points || a.name.localeCompare(b.name)),
    );
  }

  /** Nagrade za završenu sezonu (jednom po igri). Mjesta računaju samo igrači sa bar `minGames` partija. */
  async settle(season: Season, now = new Date()) {
    if (season.endsAt > now || !this.rules.enabled) return;
    for (const gameId of GAMES) {
      const id = `${season.id}:${gameId}`;
      if (await this.db.seasonSettlement.findUnique({ where: { id } })) continue;
      try {
        await this.db.seasonSettlement.create({ data: { id } });
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') continue; // drugi zahtjev je već obračunao
        throw e;
      }
      const qualified = ranked((await this.standings(gameId, season, null)).filter((r) => r.games >= this.rules.minGames));
      for (const r of qualified) {
        const prize = seasonPrize(this.rules.prizes, r.rank);
        if (!prize) break;
        await this.rewards.grant(r.playerId, 'season-prize', id, [{ coins: prize.coins, xp: prize.xp, ...(prize.theme ? { themes: [prize.theme] } : {}), reason: `season:${season.id}:${gameId}:${r.rank}` }]);
      }
    }
  }

  async board(input: { gameId: GameId; seasonId?: string; ids: string[] | null; me: string | null; now?: Date }) {
    const now = input.now ?? new Date();
    const season = input.seasonId ? seasonById(input.seasonId) : seasonOf(now);
    if (!season || season.startsAt > now) throw new Error('BAD_SEASON');
    await this.settle(seasonOf(now, -1), now);
    const all = await this.standings(input.gameId, season, input.ids);
    return {
      enabled: this.rules.enabled,
      gameId: input.gameId,
      season: { id: season.id, startsAt: season.startsAt.toISOString(), endsAt: season.endsAt.toISOString(), ended: season.endsAt <= now },
      countBest: this.rules.countBest,
      minGames: this.rules.minGames,
      prizes: this.rules.prizes,
      rows: all.slice(0, 50),
      me: all.find((r) => r.playerId === input.me) ?? null,
    };
  }
}

export async function seasonRoutes(
  app: FastifyInstance,
  seasons: SeasonService,
  tokens: TokenService,
  scopeIds: (me: string | null, scope: Scope, groupId?: string) => Promise<string[] | null>,
) {
  const Q = z.object({
    game: BoardIdSchema,
    season: z.string().regex(/^\d{4}-\d{2}$/).optional(),
    scope: z.enum(['global', 'friends', 'group']).default('global'),
    groupId: z.uuid().optional(),
  });
  app.get('/season', async (req, reply) => {
    const q = Q.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: 'BAD_REQUEST', issues: q.error.issues });
    const h = req.headers.authorization;
    const me = (await tokens.verifyAccess(h?.startsWith('Bearer ') ? h.slice(7) : null))?.sub ?? null;
    try {
      const ids = await scopeIds(me, q.data.scope, q.data.groupId);
      return await seasons.board({ gameId: q.data.game, seasonId: q.data.season, ids, me });
    } catch (e) {
      const m = (e as Error).message;
      if (m === 'UNAUTHORIZED') return reply.code(401).send({ error: m });
      if (m === 'NOT_MEMBER') return reply.code(403).send({ error: m });
      if (m === 'BAD_SEASON') return reply.code(400).send({ error: m });
      throw e;
    }
  });
}
