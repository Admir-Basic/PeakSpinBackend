import { WireActionSchema } from '@peakspin/protocol';
import { hashString } from '@peakspin/rng';
import { BOARD_IDS, BoardIdSchema, type BoardId, type PeaksVariant } from '@peakspin/rules-schema';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { displayName, type TokenService } from './auth/tokens';
import type { ContentStore } from './content';
import { wonOf, type ActivityService } from './activity';
import type { Db } from './db';
import type { Completed, ProgressService } from './progress';
import { walletOf, type RewardService } from './rewards';
import { SoloError, type SoloService } from './solo';

/**
 * Dnevni izazov (PLAN A5.3). Svaki dan (UTC) za svaku rang listu: isti seed i isti raspored za sve,
 * pravila brze igre, jedan pokušaj po igraču (pokušaj počinje sa /daily/start, pa ponovni start = 409),
 * replay na serveru, dnevna rang lista i nagrada `dailyPlayed` uz obične nagrade partije.
 * Seed nastaje iz tajne servera, pa se izazov sutrašnjeg dana ne može izračunati unaprijed.
 */
/**
 * Izazov dana samo na osnovnoj listi: Spider i FreeCell srednje, Spin Yamb Sprint (liste po težini i Klasik su samo za brzu igru).
 * Slagalica ima izazov dana (PLAN A17, pravila brze igre bez boostera), Blokovi još nemaju.
 */
export const DAILY_BOARDS: readonly BoardId[] = BOARD_IDS.filter((b) => !b.endsWith('-easy') && !b.endsWith('-hard') && b !== 'spinyamb-classic' && b !== 'blocks' && b !== 'ludo' && b !== 'five' && b !== 'tictac');
const DailyBoardSchema = BoardIdSchema.refine((b) => DAILY_BOARDS.includes(b));

/** Igra i način (Peaks) iza rang liste. */
export function boardGame(board: BoardId): { gameId: 'peaks' | 'spinyamb' | 'freecell' | 'kockice' | 'spider' | 'blockfit' | 'hexa'; variant?: PeaksVariant } {
  if (board === 'spinyamb' || board === 'freecell' || board === 'kockice' || board === 'spider' || board === 'blockfit' || board === 'hexa') return { gameId: board };
  return { gameId: 'peaks', variant: board === 'peaks' ? 'tripeaks' : (board.slice('peaks-'.length) as PeaksVariant) };
}

export const dayKey = (now = new Date()) => now.toISOString().slice(0, 10);
const dayEnd = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString();

export const DailyResultSchema = z.object({
  token: z.string().min(1).max(2000),
  actions: z.array(WireActionSchema).min(1).max(3000),
});

export class DailyError extends Error {
  constructor(
    readonly code: 'ALREADY_PLAYED' | 'BAD_TOKEN' | 'EXPIRED' | 'NO_LAYOUT' | 'NOT_STARTED',
    message: string = code,
  ) {
    super(message);
  }
}

export class DailyService {
  /** statistika za dashboard (postavlja app.ts) */
  activity?: ActivityService;
  constructor(
    private readonly db: Db,
    private readonly content: ContentStore,
    private readonly tokens: TokenService,
    private readonly solo: SoloService,
    private readonly rewards: RewardService,
    private readonly secret: string,
    private readonly progress?: ProgressService,
  ) {}

  /** Izazov dana za rang listu: seed, nivo (Peaks) i pravila brze igre. Isto za sve igrače. */
  challenge(board: BoardId, day: string) {
    const { gameId, variant } = boardGame(board);
    const h = hashString(`daily|${board}|${day}|${this.secret}`);
    const seed = `d${day.replaceAll('-', '')}-${h.slice(0, 16)}`;
    // pravila brze igre (implementacijski potpis resolve prima bilo koju igru)
    const rs = (this.content.resolve as (g: typeof gameId, m: 'quick') => { id: string; version: number; rules: unknown })(gameId, 'quick');
    let layout: { id: string; version: number } | undefined;
    if (gameId === 'peaks') {
      // stabilan izbor: nivoi poredani po id-u, indeks iz hasha dana (isto za sve igrače)
      const pool = [...this.content.quickLayouts(variant)].sort((a, b) => a.id.localeCompare(b.id));
      if (pool.length === 0) throw new DailyError('NO_LAYOUT', `Nema nivoa za ${board}`);
      const l = pool[parseInt(h.slice(16, 24), 16) % pool.length]!;
      layout = { id: l.id, version: l.version };
    }
    return { board, gameId, variant, day, seed, layout, ruleSet: { id: rs.id, version: rs.version, rules: rs.rules } };
  }

  /** Pregled dana: svi izazovi i, za prijavljenog, da li je odigran i sa kojim rezultatom. */
  async overview(me: string | null, day = dayKey()) {
    const mine = me ? await this.db.dailyAttempt.findMany({ where: { playerId: me, day } }) : [];
    const counts = await this.db.dailyAttempt.groupBy({ by: ['board'], where: { day, score: { not: null } }, _count: { _all: true } });
    const items = [];
    for (const board of DAILY_BOARDS) {
      const { gameId, variant } = boardGame(board);
      const a = mine.find((m) => m.board === board);
      let rank: number | null = null;
      if (a?.score != null) rank = (await this.db.dailyAttempt.count({ where: { board, day, score: { gt: a.score } } })) + 1;
      items.push({
        board,
        gameId,
        variant: variant ?? null,
        status: !a ? 'open' : a.score == null ? 'started' : 'played',
        score: a?.score ?? null,
        rank,
        players: counts.find((c) => c.board === board)?._count._all ?? 0,
      });
    }
    return { day, endsAt: dayEnd(day), reward: this.rewards.rules.dailyPlayed, items };
  }

  /** Jedan pokušaj: prvi start ga zapiše; partija se mora poslati (i kad je prekinuta). */
  async start(playerId: string, board: BoardId) {
    const day = dayKey();
    const c = this.challenge(board, day);
    try {
      await this.db.dailyAttempt.create({ data: { playerId, board, day, seed: c.seed } });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new DailyError('ALREADY_PLAYED');
      throw e;
    }
    const token = await this.tokens.signDaily({ playerId, board, day, seed: c.seed, layoutId: c.layout?.id, ruleSetId: c.ruleSet.id, rulesVersion: c.ruleSet.version });
    const layout = c.layout ? this.content.getLayout(c.layout.id) : undefined;
    return { token, board, day, endsAt: dayEnd(day), gameId: c.gameId, variant: c.variant ?? null, seed: c.seed, ruleSet: c.ruleSet, layout: layout ?? null };
  }

  async submit(playerId: string, input: z.infer<typeof DailyResultSchema>) {
    const t = await this.tokens.verifyDaily(input.token);
    if (!t || t.playerId !== playerId) throw new DailyError('BAD_TOKEN');
    const board = BoardIdSchema.parse(t.board);
    const attempt = await this.db.dailyAttempt.findUnique({ where: { playerId_board_day: { playerId, board, day: t.day } } });
    if (!attempt) throw new DailyError('NOT_STARTED');
    if (attempt.score != null) throw new DailyError('ALREADY_PLAYED');
    // rezultat stiže najkasnije sat poslije kraja dana (partija počela u 23:59)
    if (Date.now() > Date.parse(dayEnd(t.day)) + 3_600_000) throw new DailyError('EXPIRED');

    const { gameId } = boardGame(board);
    const layout = t.layoutId ? this.content.getLayout(t.layoutId) : undefined;
    const r = this.solo.replay({
      gameId,
      ruleSetId: t.ruleSetId,
      rulesVersion: t.rulesVersion,
      seed: t.seed,
      layoutId: t.layoutId,
      layoutVersion: layout?.version,
      actions: input.actions,
    }, undefined, 'challenge'); // izazov dana: pravila brze igre, ali bez boostera
    if (r.board !== board) throw new SoloError('INVALID_REPLAY', 'drugi način igre');

    await this.db.dailyAttempt.update({ where: { playerId_board_day: { playerId, board, day: t.day } }, data: { score: r.score, finishedAt: new Date() } });
    await this.activity?.played(playerId, { game: board, mode: 'daily', won: wonOf(r), score: r.score, ref: `daily:${board}:${t.day}` });
    const { board: _b, ...facts } = r;
    const { granted, wallet } = await this.rewards.grant(playerId, 'daily', `${board}:${t.day}`, [...this.rewards.gameItems(gameId, facts), ...this.rewards.dailyItems()]);
    let completed: Completed[] = [];
    if (this.progress && (granted.coins > 0 || granted.xp > 0)) completed = await this.progress.record(playerId, facts);
    const rank = (await this.db.dailyAttempt.count({ where: { board, day: t.day, score: { gt: r.score } } })) + 1;
    const players = await this.db.dailyAttempt.count({ where: { board, day: t.day, score: { not: null } } });
    const after = completed.length ? walletOf(await this.db.player.findUniqueOrThrow({ where: { id: playerId } })) : wallet;
    return { score: r.score, rank, players, granted, wallet: after, completed };
  }

  /** Dnevna rang lista: top 50 + moje mjesto. Isti rezultat = isto mjesto. */
  async leaderboard(board: BoardId, day: string, me: string | null) {
    const top = await this.db.dailyAttempt.findMany({
      where: { board, day, score: { not: null } },
      orderBy: [{ score: 'desc' }, { finishedAt: 'asc' }],
      take: 50,
      include: { player: true },
    });
    const rows = top.map((a) => ({ rank: 0, playerId: a.playerId, name: displayName(a.player), score: a.score! }));
    rows.forEach((r, i) => (r.rank = i > 0 && rows[i - 1]!.score === r.score ? rows[i - 1]!.rank : i + 1));
    let mine = rows.find((r) => r.playerId === me) ?? null;
    if (!mine && me) {
      const a = await this.db.dailyAttempt.findUnique({ where: { playerId_board_day: { playerId: me, board, day } }, include: { player: true } });
      if (a?.score != null) mine = { rank: (await this.db.dailyAttempt.count({ where: { board, day, score: { gt: a.score } } })) + 1, playerId: me, name: displayName(a.player), score: a.score };
    }
    return { board, day, rows, me: mine };
  }
}

export async function dailyRoutes(app: FastifyInstance, daily: DailyService, tokens: TokenService) {
  const playerOf = async (h: string | undefined) => (await tokens.verifyAccess(h?.startsWith('Bearer ') ? h.slice(7) : null))?.sub ?? null;
  const fail = (reply: { code: (n: number) => { send: (b: unknown) => unknown } }, e: unknown) => {
    if (e instanceof DailyError) return reply.code(e.code === 'ALREADY_PLAYED' ? 409 : e.code === 'NO_LAYOUT' ? 404 : 422).send({ error: e.code, message: e.message });
    if (e instanceof SoloError) return reply.code(e.code === 'LAYOUT_CHANGED' ? 409 : 422).send({ error: e.code, message: e.message });
    throw e;
  };

  app.get('/daily', async (req) => daily.overview(await playerOf(req.headers.authorization)));

  app.post('/daily/start', async (req, reply) => {
    const id = await playerOf(req.headers.authorization);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    const b = z.object({ board: DailyBoardSchema }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'BAD_REQUEST' });
    try {
      return await daily.start(id, b.data.board);
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.post('/daily/results', async (req, reply) => {
    const id = await playerOf(req.headers.authorization);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    const b = DailyResultSchema.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'BAD_REQUEST', issues: b.error.issues });
    try {
      return await daily.submit(id, b.data);
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.get('/daily/leaderboard', async (req, reply) => {
    const q = z.object({ board: DailyBoardSchema, day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: 'BAD_REQUEST' });
    return daily.leaderboard(q.data.board, q.data.day ?? dayKey(), await playerOf(req.headers.authorization));
  });
}
