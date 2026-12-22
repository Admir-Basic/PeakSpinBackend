import { BOARD_IDS, BoardIdSchema, DEFAULT_SEASON_RULES, RANK_LIST_SIZE, boardSums, SeasonRulesSchema, seasonById, seasonOf, seasonPrize, type BoardId, type Season, type SeasonRules } from '@peakspin/rules-schema';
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

/** Mjesta redom (isti bodovi su već poredani po vremenu, pa je nagrada za prvo mjesto uvijek jedna). */
const ranked = <T extends { rank: number }>(rows: T[]) => {
  rows.forEach((r, i) => (r.rank = i + 1));
  return rows;
};

/**
 * Sezone (ciklus od 15 dana, `seasonOf`). Bodovi = zbir `countBest` najboljih rezultata u ciklusu
 * (ScoreEntry, iste partije kao rang lista). Na listi su samo igrači koji su to izabrali (`Player.rankListed`),
 * nagrade dobiju registrovani sa liste. Prethodna sezona se obračunava lijeno: prvi zahtjev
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

  /** Poredak sezone (samo igrači na listi); `ids` = samo ti igrači (prijatelji, grupa). Isti bodovi: bolji je ko ih je prije skupio. */
  async standings(gameId: GameId, season: Season, ids: string[] | null): Promise<SeasonRow[]> {
    const rows = (await this.totals(gameId, season, ids)).filter((r) => r.listed);
    return ranked(rows).map(({ listed: _l, registered: _r, last: _t, ...row }) => row);
  }

  /** Bodovi svih igrača u ciklusu, poredani; i oni koji nisu na listi. */
  private async totals(gameId: GameId, season: Season, ids: string[] | null) {
    if (ids && ids.length === 0) return [];
    // igre koje sabiraju bodove broje sve partije, ostale `countBest` najboljih
    const k = boardSums(gameId) ? 1_000_000 : this.rules.countBest;
    const only = ids ? Prisma.sql`AND "playerId"::text IN (${Prisma.join(ids)})` : Prisma.empty;
    const rows = await this.db.$queryRaw<{ playerId: string; points: bigint | null; games: bigint; last: Date }[]>`
      SELECT "playerId"::text AS "playerId", SUM(score) FILTER (WHERE rn <= ${k}) AS points, MAX(total) AS games, MAX("createdAt") FILTER (WHERE rn <= ${k}) AS last
      FROM (
        SELECT "playerId", score, "createdAt",
               ROW_NUMBER() OVER (PARTITION BY "playerId" ORDER BY score DESC, "createdAt") AS rn,
               COUNT(*) OVER (PARTITION BY "playerId") AS total
        FROM ${table(this.db, 'ScoreEntry')}
        WHERE "gameId" = ${gameId} AND "createdAt" >= ${season.startsAt} AND "createdAt" < ${season.endsAt} ${only}
      ) t
      GROUP BY "playerId"`;
    const players = await this.db.player.findMany({ where: { id: { in: rows.map((r) => r.playerId) } }, include: { _count: { select: { identities: true } } } });
    const byId = new Map(players.map((p) => [p.id, p]));
    return rows
      // bez ijednog boda nema ni mjesta ni nagrade
      .filter((r) => byId.has(r.playerId) && Number(r.points ?? 0) > 0)
      .map((r) => {
        const p = byId.get(r.playerId)!;
        return { rank: 0, playerId: r.playerId, name: displayName(p), points: Number(r.points ?? 0), games: Number(r.games), last: r.last.getTime(), listed: p.rankListed === true, registered: p._count.identities > 0 };
      })
      .sort((a, b) => b.points - a.points || a.last - b.last || a.name.localeCompare(b.name));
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
      const qualified = ranked((await this.totals(gameId, season, null)).filter((r) => r.listed && r.registered && r.games >= this.rules.minGames));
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
    const totals = await this.totals(input.gameId, season, input.ids);
    const all = ranked(totals.filter((r) => r.listed)).map(({ listed: _l, registered: _r, last: _t, ...row }) => row);
    // igrač koji nije na listi: mjesto koje bi imao da jeste
    let me: SeasonRow | null = all.find((r) => r.playerId === input.me) ?? null;
    const mine = me ? null : totals.find((r) => r.playerId === input.me);
    if (mine) me = { rank: 1 + totals.slice(0, totals.indexOf(mine)).filter((r) => r.listed).length, playerId: mine.playerId, name: mine.name, points: mine.points, games: mine.games };
    const player = input.me ? await this.db.player.findUnique({ where: { id: input.me }, include: { _count: { select: { identities: true } } } }) : null;
    return {
      enabled: this.rules.enabled,
      gameId: input.gameId,
      season: { id: season.id, startsAt: season.startsAt.toISOString(), endsAt: season.endsAt.toISOString(), ended: season.endsAt <= now },
      countBest: this.rules.countBest,
      minGames: this.rules.minGames,
      prizes: this.rules.prizes,
      total: all.length,
      rows: all.slice(0, RANK_LIST_SIZE),
      me,
      /** izbor igrača: true = na listi, false = ne želi, null = još nije pitan (nije na listi) */
      listed: player?.rankListed ?? null,
      registered: (player?._count.identities ?? 0) > 0,
    };
  }
}

/** Igrač bira da li se prikazuje na rang listama (može promijeniti kad hoće). */
export async function rankListedRoute(app: FastifyInstance, db: Db, tokens: TokenService) {
  app.post('/me/rank-listed', async (req, reply) => {
    const h = req.headers.authorization;
    const me = (await tokens.verifyAccess(h?.startsWith('Bearer ') ? h.slice(7) : null))?.sub;
    if (!me) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    const b = z.object({ listed: z.boolean() }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'BAD_REQUEST' });
    await db.player.update({ where: { id: me }, data: { rankListed: b.data.listed } });
    return { listed: b.data.listed };
  });
}

export async function seasonRoutes(
  app: FastifyInstance,
  seasons: SeasonService,
  tokens: TokenService,
  scopeIds: (me: string | null, scope: Scope, groupId?: string) => Promise<string[] | null>,
) {
  const Q = z.object({
    game: BoardIdSchema,
    season: z.string().regex(/^\d{4}-\d{2}(-[12])?$/).optional(),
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
