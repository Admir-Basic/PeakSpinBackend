import { WireActionSchema } from '@peakspin/protocol';
import { generateSeed } from '@peakspin/rng';
import { LocalizedTextSchema, PeaksVariantSchema, type PeaksLayout } from '@peakspin/rules-schema';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { displayName, type TokenService } from './auth/tokens';
import { builtinRules, type ContentStore } from './content';
import { wonOf, type ActivityService } from './activity';
import type { Db } from './db';
import type { ProgressService } from './progress';
import type { RewardService } from './rewards';
import { SoloError, type SoloService } from './solo';

/**
 * Turniri (PLAN A1.8, B4): admin zakaže turnir sa fiksnim seedovima i brojem pokušaja.
 * Pokušaj k igra seed k (isti za sve), rezultat ide kao replay. Rang = najbolji pokušaj.
 * Samo registrovani igrači; bez pomagala (pravila iz RuleSeta za mod "tournament").
 */
export const TournamentInputSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{3,40}$/),
  name: LocalizedTextSchema,
  gameId: z.enum(['peaks', 'spinyamb', 'freecell', 'kockice', 'spider', 'blockfit', 'hexa']),
  /** Peaks: način igre (nivoi iz skupa tog načina) */
  variant: PeaksVariantSchema.optional(),
  attempts: z.number().int().min(1).max(10),
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
  /** coinsi za 1., 2., 3. … mjesto */
  prizes: z.array(z.number().int().min(0).max(1_000_000)).max(20),
});
export type TournamentInput = z.infer<typeof TournamentInputSchema>;

interface SeedEntry {
  seed: string;
  layout?: PeaksLayout;
}

/** Koliko pokušaj smije trajati od starta do slanja rezultata (partija + rezerva). */
const ATTEMPT_WINDOW_MS = 20 * 60_000;

export class TournamentError extends Error {
  constructor(
    readonly code: 'NOT_FOUND' | 'NOT_OPEN' | 'NO_ATTEMPTS' | 'NO_ATTEMPT' | 'EXPIRED' | 'ALREADY_SUBMITTED' | 'INVALID' | 'EXISTS',
    message: string = code,
  ) {
    super(message);
  }
}

export class TournamentService {
  /** statistika za dashboard (postavlja app.ts) */
  activity?: ActivityService;
  constructor(
    private readonly db: Db,
    private readonly content: ContentStore,
    private readonly solo: SoloService,
    private readonly rewards: RewardService,
    private readonly progress: ProgressService,
  ) {}

  async create(input: TournamentInput) {
    const starts = new Date(input.startsAt);
    const ends = new Date(input.endsAt);
    if (!(ends > starts)) throw new TournamentError('INVALID', 'Kraj mora biti poslije početka');
    if (await this.db.tournament.findUnique({ where: { id: input.id } })) throw new TournamentError('EXISTS', 'Turnir sa tim id-jem postoji');
    const rs = this.content.resolve(input.gameId as 'peaks', 'tournament');
    const pool = this.content.quickLayouts(input.gameId === 'peaks' ? (input.variant ?? 'tripeaks') : undefined);
    if (input.gameId === 'peaks' && pool.length === 0) throw new TournamentError('INVALID', 'Nema nivoa za taj način igre');
    // nivo se snima u turnir (izmjena nivoa u adminu ne mijenja turnir u toku)
    const seeds: SeedEntry[] = Array.from({ length: input.attempts }, () => ({
      seed: generateSeed(),
      ...(input.gameId === 'peaks' ? { layout: pool[Math.floor(Math.random() * pool.length)]! } : {}),
    }));
    await this.db.tournament.create({
      data: { id: input.id, name: input.name, gameId: input.gameId, ruleSetId: rs.id, rulesVersion: rs.version, seeds: seeds as object, attempts: input.attempts, prizes: input.prizes, startsAt: starts, endsAt: ends },
    });
    return this.get(input.id, null);
  }

  private async load(id: string) {
    const t = await this.db.tournament.findUnique({ where: { id } });
    if (!t) throw new TournamentError('NOT_FOUND');
    return t;
  }

  /** Lista: u toku, uskoro i nedavno završeni (završeni se obračunaju). */
  async list(me: string | null, now = new Date()) {
    const rows = await this.db.tournament.findMany({ where: { endsAt: { gt: new Date(now.getTime() - 7 * 86_400_000) } }, orderBy: { startsAt: 'asc' } });
    for (const t of rows) if (t.endsAt <= now && !t.settledAt) await this.settle(t.id);
    const mine = me ? await this.db.tournamentEntry.groupBy({ by: ['tournamentId'], where: { playerId: me, tournamentId: { in: rows.map((r) => r.id) } }, _count: true, _max: { score: true } }) : [];
    const my = new Map(mine.map((m) => [m.tournamentId, m]));
    return rows.map((t) => ({
      id: t.id,
      name: t.name,
      gameId: t.gameId,
      attempts: t.attempts,
      startsAt: t.startsAt.toISOString(),
      endsAt: t.endsAt.toISOString(),
      status: now < t.startsAt ? 'upcoming' : now < t.endsAt ? 'open' : 'ended',
      prizes: t.prizes,
      myAttempts: my.get(t.id)?._count ?? 0,
      myBest: my.get(t.id)?._max.score ?? null,
    }));
  }

  async get(id: string, me: string | null, now = new Date()) {
    const t = await this.load(id);
    if (t.endsAt <= now && !t.settledAt) await this.settle(id);
    const best = await this.db.tournamentEntry.groupBy({ by: ['playerId'], where: { tournamentId: id, score: { not: null } }, _max: { score: true }, orderBy: { _max: { score: 'desc' } }, take: 100 });
    const players = await this.db.player.findMany({ where: { id: { in: best.map((b) => b.playerId) } } });
    const byId = new Map(players.map((p) => [p.id, p]));
    const rows = best.map((b) => ({ rank: 0, playerId: b.playerId, name: displayName(byId.get(b.playerId)!), score: b._max.score ?? 0 }));
    rows.forEach((r, i) => (r.rank = i > 0 && rows[i - 1]!.score === r.score ? rows[i - 1]!.rank : i + 1));
    const myEntries = me ? await this.db.tournamentEntry.findMany({ where: { tournamentId: id, playerId: me }, orderBy: { attempt: 'asc' } }) : [];
    return {
      id: t.id,
      name: t.name,
      gameId: t.gameId,
      attempts: t.attempts,
      startsAt: t.startsAt.toISOString(),
      endsAt: t.endsAt.toISOString(),
      status: now < t.startsAt ? 'upcoming' : now < t.endsAt ? 'open' : 'ended',
      prizes: t.prizes as number[],
      rows,
      myAttempts: myEntries.map((e) => ({ attempt: e.attempt, score: e.score })),
    };
  }

  /** Novi pokušaj: vraća seed (i nivo) i pravila; partija mora stići u roku. */
  async start(id: string, me: string, now = new Date()) {
    const t = await this.load(id);
    if (now < t.startsAt || now >= t.endsAt) throw new TournamentError('NOT_OPEN');
    const used = await this.db.tournamentEntry.count({ where: { tournamentId: id, playerId: me } });
    if (used >= t.attempts) throw new TournamentError('NO_ATTEMPTS');
    const attempt = used + 1;
    await this.db.tournamentEntry.create({ data: { tournamentId: id, playerId: me, attempt, startedAt: now } });
    const s = (t.seeds as unknown as SeedEntry[])[attempt - 1]!;
    const rules = t.ruleSetId === 'builtin' ? builtinRules(t.gameId as 'peaks', 'tournament') : this.content.getRuleSet(t.ruleSetId, t.rulesVersion).rules;
    return { attempt, seed: s.seed, layout: s.layout ?? null, ruleSetId: t.ruleSetId, rulesVersion: t.rulesVersion, rules, gameId: t.gameId };
  }

  async submit(id: string, me: string, attempt: number, actions: z.infer<typeof WireActionSchema>[], now = new Date()) {
    const t = await this.load(id);
    const entry = await this.db.tournamentEntry.findUnique({ where: { tournamentId_playerId_attempt: { tournamentId: id, playerId: me, attempt } } });
    if (!entry) throw new TournamentError('NO_ATTEMPT');
    if (entry.score !== null) throw new TournamentError('ALREADY_SUBMITTED');
    if (now.getTime() - entry.startedAt.getTime() > ATTEMPT_WINDOW_MS || now.getTime() > t.endsAt.getTime() + ATTEMPT_WINDOW_MS) throw new TournamentError('EXPIRED');
    const s = (t.seeds as unknown as SeedEntry[])[attempt - 1]!;
    // replay ne može trajati duže od stvarnog vremena od starta pokušaja
    const last = actions.at(-1)?.at ?? 0;
    if (last > now.getTime() - entry.startedAt.getTime() + 5_000) throw new TournamentError('INVALID', 'Replay traje duže od pokušaja');
    let facts;
    try {
      facts = this.solo.replay(
        { gameId: t.gameId as 'peaks' | 'spinyamb' | 'freecell' | 'kockice' | 'spider' | 'blockfit' | 'hexa', ruleSetId: t.ruleSetId, rulesVersion: t.rulesVersion, seed: s.seed, layoutId: s.layout?.id, layoutVersion: s.layout?.version, actions },
        s.layout,
        'tournament',
      );
    } catch (e) {
      if (e instanceof SoloError) throw new TournamentError('INVALID', `${e.code}: ${e.message}`);
      throw e;
    }
    await this.db.tournamentEntry.update({ where: { tournamentId_playerId_attempt: { tournamentId: id, playerId: me, attempt } }, data: { score: facts.score } });
    await this.activity?.played(me, { game: facts.board, mode: 'tournament', won: wonOf(facts), score: facts.score, ref: `tournament:${id}:${attempt}` });
    const { granted, wallet } = await this.rewards.grant(me, 'tournament', `${id}:${attempt}`, this.rewards.gameItems(facts.gameId, facts));
    const completed = await this.progress.record(me, facts);
    return { score: facts.score, granted, wallet, completed };
  }

  /** Kraj turnira: nagrade za mjesta (isti rezultat = isto mjesto, isti iznos). Jednom. */
  async settle(id: string) {
    const t = await this.load(id);
    if (t.settledAt) return;
    const upd = await this.db.tournament.updateMany({ where: { id, settledAt: null }, data: { settledAt: new Date() } });
    if (upd.count === 0) return;
    const prizes = t.prizes as number[];
    const best = await this.db.tournamentEntry.groupBy({ by: ['playerId'], where: { tournamentId: id, score: { not: null } }, _max: { score: true }, orderBy: { _max: { score: 'desc' } } });
    let rank = 0;
    for (const [i, b] of best.entries()) {
      if (i === 0 || b._max.score !== best[i - 1]!._max.score) rank = i + 1;
      const coins = prizes[rank - 1];
      if (coins) await this.rewards.grant(b.playerId, 'tournament-prize', id, [{ coins, xp: 0, reason: `place:${rank}` }]);
    }
  }
}

export async function tournamentRoutes(app: FastifyInstance, svc: TournamentService, tokens: TokenService) {
  const who = async (req: FastifyRequest) => {
    const h = req.headers.authorization;
    return tokens.verifyAccess(h?.startsWith('Bearer ') ? h.slice(7) : null);
  };
  const STATUS: Record<TournamentError['code'], number> = { NOT_FOUND: 404, NOT_OPEN: 409, NO_ATTEMPTS: 409, NO_ATTEMPT: 404, EXPIRED: 409, ALREADY_SUBMITTED: 409, INVALID: 422, EXISTS: 409 };
  const run = async (reply: FastifyReply, fn: () => Promise<unknown>) => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof TournamentError) return reply.code(STATUS[e.code]).send({ error: e.code, message: e.message });
      throw e;
    }
  };
  type P = { Params: { id: string } };

  app.get('/tournaments', async (req) => svc.list((await who(req))?.sub ?? null));
  app.get<P>('/tournaments/:id', async (req, reply) => run(reply, async () => svc.get(req.params.id, (await who(req))?.sub ?? null)));
  app.post<P>('/tournaments/:id/start', async (req, reply) => {
    const c = await who(req);
    if (!c) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    if (!c.reg) return reply.code(403).send({ error: 'NOT_REGISTERED', message: 'Turniri traže registraciju' });
    return run(reply, () => svc.start(req.params.id, c.sub));
  });
  app.post<P>('/tournaments/:id/results', async (req, reply) => {
    const c = await who(req);
    if (!c) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    const b = z.object({ attempt: z.number().int().min(1), actions: z.array(WireActionSchema).min(1).max(3000) }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'BAD_REQUEST', issues: b.error.issues });
    return run(reply, () => svc.submit(req.params.id, c.sub, b.data.attempt, b.data.actions));
  });
}
