import {
  DEFAULT_MISSION_RULES,
  MissionRulesSchema,
  periodKey,
  type Achievement,
  type GroupChallenge,
  type Metric,
  type Mission,
  type MissionRules,
} from '@peakspin/rules-schema';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { displayName, type TokenService } from './auth/tokens';
import type { Db } from './db';
import type { Difficulty } from '@peakspin/rules-schema';
import type { RewardService } from './rewards';

/** Šta se desilo u jednoj provjerenoj partiji (iz replaya ili rezultata utrke). */
export interface GameFacts {
  gameId: 'peaks' | 'spinyamb' | 'freecell' | 'kockice' | 'spider';
  score?: number;
  cleared?: boolean;
  /** FreeCell: sve karte u kućama */
  solved?: boolean;
  /** Kockice: dostignut cilj */
  targetReached?: boolean;
  /** Spider i FreeCell brza igra: izabrana težina (nagrada po težini); bez nje = srednja */
  difficulty?: Difficulty;
  maxStreak?: number;
  goalsReached?: number;
  yambs?: number;
  yambFirstRoll?: number;
  raceWin?: boolean;
  newStars?: number;
  /** kampanja (PLAN A8): završeno poglavlje (prvi put) i nivo sa prve 3★ */
  chaptersCompleted?: number;
  perfectLevels?: number;
  /** false za partije koje broje samo poseban događaj (npr. nova zvjezdica bez nove partije) */
  countsAsGame?: boolean;
}

type Goal = Pick<Mission, 'metric' | 'param' | 'gameId'>;

/** Ključ brojača: metrika + prag + igra (dvije misije sa istim uslovom dijele brojač). */
export const counterKey = (g: Goal) => [g.metric, g.param ?? '', g.gameId ?? ''].join(':');

/** Koliko jedna partija doprinosi cilju. */
export function contribution(g: Goal, f: GameFacts): number {
  if (g.gameId && g.gameId !== f.gameId) return 0;
  const p = g.param ?? 0;
  const m: Record<Metric, number> = {
    gamesPlayed: f.countsAsGame === false ? 0 : 1,
    peaksCleared: f.gameId === 'peaks' && f.cleared ? 1 : 0,
    peaksStreak: f.gameId === 'peaks' && (f.maxStreak ?? 0) >= p ? 1 : 0,
    spinGoals: f.goalsReached ?? 0,
    spinYamb: f.yambs ?? 0,
    spinYambFirstRoll: f.yambFirstRoll ?? 0,
    raceWins: f.raceWin ? 1 : 0,
    score: f.countsAsGame !== false && f.score !== undefined && f.score >= p ? 1 : 0,
    campaignStars: f.newStars ?? 0,
    campaignChapters: f.chaptersCompleted ?? 0,
    campaignPerfect: f.perfectLevels ?? 0,
  };
  return m[g.metric];
}

export interface Completed {
  kind: 'mission' | 'achievement';
  id: string;
  name: { bs: string; en: string };
  coins: number;
  xp: number;
}

/**
 * Napredak igrača: brojači po danu, sedmici i ukupno. Misija/achievement se nagrađuje
 * automatski kad brojač pređe cilj (RewardLedger: jednom po periodu / jednom zauvijek).
 */
export class ProgressService {
  private rules: MissionRules = DEFAULT_MISSION_RULES;

  constructor(
    private readonly db: Db,
    private readonly rewards: RewardService,
  ) {}

  get current() {
    return this.rules;
  }

  async load() {
    const row = await this.db.setting.findFirst({ where: { key: 'missions' }, orderBy: { version: 'desc' } });
    const parsed = row ? MissionRulesSchema.safeParse(row.value) : null;
    this.rules = parsed?.success ? parsed.data : DEFAULT_MISSION_RULES;
    return { version: row?.version ?? 0, rules: this.rules };
  }

  async update(raw: unknown) {
    const r = MissionRulesSchema.safeParse(raw);
    if (!r.success) return { ok: false as const, issues: r.error.issues };
    const ids = [...r.data.missions, ...r.data.achievements].map((x) => x.id);
    if (new Set(ids).size !== ids.length) return { ok: false as const, issues: [{ path: ['missions'], message: 'Id-jevi misija i achievementa moraju biti jedinstveni' }] };
    const last = await this.db.setting.findFirst({ where: { key: 'missions' }, orderBy: { version: 'desc' } });
    const row = await this.db.setting.create({ data: { key: 'missions', version: (last?.version ?? 0) + 1, value: r.data as object } });
    this.rules = r.data;
    return { ok: true as const, version: row.version, rules: this.rules };
  }

  private goals(): Goal[] {
    const R = this.rules;
    return [...R.missions.filter((m) => m.enabled), ...R.achievements.filter((a) => a.enabled), ...(R.groupChallenge.enabled ? [R.groupChallenge] : [])];
  }

  /** Upiši partiju; vraća misije/achievemente koji su ovim završeni (nagrade su već dodijeljene). */
  async record(playerId: string, facts: GameFacts, now = new Date()): Promise<Completed[]> {
    const inc = new Map<string, number>();
    for (const g of this.goals()) {
      const v = contribution(g, facts);
      if (v > 0) inc.set(counterKey(g), v);
    }
    if (inc.size === 0) return [];
    const periods = { daily: periodKey('daily', now), weekly: periodKey('weekly', now), all: 'all' };
    const values = new Map<string, number>(); // `${period}|${key}` → nova vrijednost
    for (const [key, v] of inc) {
      for (const pk of Object.values(periods)) {
        const row = await this.db.statCounter.upsert({
          where: { playerId_periodKey_key: { playerId, periodKey: pk, key } },
          create: { playerId, periodKey: pk, key, value: v },
          update: { value: { increment: v } },
        });
        values.set(`${pk}|${key}`, row.value);
      }
    }
    const done: Completed[] = [];
    const crossed = (pk: string, g: Goal, target: number) => {
      const key = counterKey(g);
      const now = values.get(`${pk}|${key}`);
      const before = (now ?? 0) - (inc.get(key) ?? 0);
      return now !== undefined && before < target && now >= target;
    };
    for (const m of this.rules.missions.filter((x) => x.enabled)) {
      const pk = periods[m.period];
      if (!crossed(pk, m, m.target)) continue;
      const r = await this.rewards.grant(playerId, 'mission', `${m.id}:${pk}`, [{ ...m.reward, reason: `mission:${m.id}` }]);
      if (r.granted.coins || r.granted.xp) done.push({ kind: 'mission', id: m.id, name: m.name, coins: r.granted.coins, xp: r.granted.xp });
    }
    for (const a of this.rules.achievements.filter((x) => x.enabled)) {
      if (!crossed('all', a, a.target)) continue;
      const r = await this.rewards.grant(playerId, 'achievement', a.id, [{ ...a.reward, reason: `achievement:${a.id}` }]);
      if (r.granted.coins || r.granted.xp) done.push({ kind: 'achievement', id: a.id, name: a.name, coins: r.granted.coins, xp: r.granted.xp });
    }
    return done;
  }

  private async counters(playerId: string, keys: { periodKey: string; key: string }[]) {
    if (keys.length === 0) return new Map<string, number>();
    const rows = await this.db.statCounter.findMany({ where: { playerId, OR: keys.map((k) => ({ periodKey: k.periodKey, key: k.key })) } });
    return new Map(rows.map((r) => [`${r.periodKey}|${r.key}`, r.value]));
  }

  /** Misije (danas, ova sedmica) i achievementi sa napretkom. */
  async overview(playerId: string, now = new Date()) {
    const periods = { daily: periodKey('daily', now), weekly: periodKey('weekly', now) };
    const missions = this.rules.missions.filter((m) => m.enabled);
    const achievements = this.rules.achievements.filter((a) => a.enabled);
    const c = await this.counters(playerId, [
      ...missions.map((m) => ({ periodKey: periods[m.period], key: counterKey(m) })),
      ...achievements.map((a) => ({ periodKey: 'all', key: counterKey(a) })),
    ]);
    const view = (x: Mission | Achievement, pk: string) => {
      const progress = c.get(`${pk}|${counterKey(x)}`) ?? 0;
      return { id: x.id, name: x.name, target: x.target, progress: Math.min(progress, x.target), done: progress >= x.target, reward: x.reward };
    };
    const end = (period: 'daily' | 'weekly') => {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
      if (period === 'weekly') d.setUTCDate(d.getUTCDate() + ((7 - ((d.getUTCDay() + 6) % 7)) % 7));
      return d.toISOString();
    };
    return {
      daily: { endsAt: end('daily'), items: missions.filter((m) => m.period === 'daily').map((m) => view(m, periods.daily)) },
      weekly: { endsAt: end('weekly'), items: missions.filter((m) => m.period === 'weekly').map((m) => view(m, periods.weekly)) },
      achievements: achievements.map((a) => view(a, 'all')),
    };
  }

  // ─────────────────────────── grupni izazov sedmice ───────────────────────────

  async groupChallenge(groupId: string, me: string, now = new Date()) {
    const ch: GroupChallenge = this.rules.groupChallenge;
    if (!ch.enabled) return null;
    const week = periodKey('weekly', now);
    const members = await this.db.groupMember.findMany({ where: { groupId }, include: { player: true } });
    if (!members.some((m) => m.playerId === me)) throw new Error('NOT_MEMBER');
    const rows = await this.db.statCounter.findMany({ where: { periodKey: week, key: counterKey(ch), playerId: { in: members.map((m) => m.playerId) } } });
    const by = new Map(rows.map((r) => [r.playerId, r.value]));
    const total = rows.reduce((n, r) => n + r.value, 0);
    const claimed = await this.db.rewardLedger.findUnique({ where: { playerId_source_sourceId: { playerId: me, source: 'group-challenge', sourceId: `${groupId}:${week}` } } });
    return {
      week,
      name: ch.name,
      target: ch.target,
      progress: total,
      done: total >= ch.target,
      minContribution: ch.minContribution,
      reward: ch.reward,
      myContribution: by.get(me) ?? 0,
      claimed: !!claimed,
      contributors: members
        .map((m) => ({ id: m.playerId, name: displayName(m.player), value: by.get(m.playerId) ?? 0 }))
        .sort((a, b) => b.value - a.value),
    };
  }

  /** Grupni sanduk: kad je cilj dostignut, svaki član sa dovoljnim doprinosom ga otvori jednom. */
  async claimGroupChallenge(groupId: string, me: string, now = new Date()) {
    const s = await this.groupChallenge(groupId, me, now);
    if (!s) throw new Error('DISABLED');
    if (!s.done) throw new Error('NOT_DONE');
    if (s.myContribution < s.minContribution) throw new Error('LOW_CONTRIBUTION');
    return this.rewards.grant(me, 'group-challenge', `${groupId}:${s.week}`, [{ ...s.reward, reason: 'groupChallenge' }]);
  }
}

export async function progressRoutes(app: FastifyInstance, progress: ProgressService, tokens: TokenService) {
  const me = async (req: FastifyRequest, reply: FastifyReply) => {
    const h = req.headers.authorization;
    const c = await tokens.verifyAccess(h?.startsWith('Bearer ') ? h.slice(7) : null);
    if (!c) void reply.code(401).send({ error: 'UNAUTHORIZED' });
    return c;
  };
  app.get('/missions', async (req, reply) => {
    const c = await me(req, reply);
    if (c) return progress.overview(c.sub);
  });
  const Gid = z.object({ id: z.uuid() });
  const fail = (reply: FastifyReply, e: unknown) => {
    const m = (e as Error).message;
    const code = { NOT_MEMBER: 403, DISABLED: 404, NOT_DONE: 409, LOW_CONTRIBUTION: 409 }[m];
    if (code) return reply.code(code).send({ error: m });
    throw e;
  };
  app.get<{ Params: { id: string } }>('/groups/:id/challenge', async (req, reply) => {
    const c = await me(req, reply);
    if (!c) return;
    if (!Gid.safeParse(req.params).success) return reply.code(400).send({ error: 'BAD_REQUEST' });
    return progress.groupChallenge(req.params.id, c.sub).then((r) => r ?? reply.code(404).send({ error: 'DISABLED' }), (e) => fail(reply, e));
  });
  app.post<{ Params: { id: string } }>('/groups/:id/challenge/claim', async (req, reply) => {
    const c = await me(req, reply);
    if (!c) return;
    if (!Gid.safeParse(req.params).success) return reply.code(400).send({ error: 'BAD_REQUEST' });
    return progress.claimGroupChallenge(req.params.id, c.sub).catch((e) => fail(reply, e));
  });
}
