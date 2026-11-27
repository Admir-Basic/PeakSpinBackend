import { periodKey } from '@peakspin/rules-schema';
import type { FastifyInstance } from 'fastify';
import { displayName, type TokenService } from './auth/tokens';
import type { Db } from './db';
import type { RewardService } from './rewards';

/** Lige (PLAN B4.2): Bronza → Dijamant, sedmično, grupe do 30 igrača; bodovi = XP zarađen te sedmice. */
export const TIERS = ['bronze', 'silver', 'gold', 'platinum', 'diamond'] as const;
export const LEAGUE_SIZE = 30;
export const PROMOTE = 5;
export const DEMOTE = 5;
/** nagrade za 1., 2., 3. mjesto u grupi (× (liga + 1)) */
export const LEAGUE_PRIZES = [100, 60, 40];

const prevWeek = (now: Date) => periodKey('weekly', new Date(now.getTime() - 7 * 86_400_000));

export class LeagueService {
  constructor(
    private readonly db: Db,
    private rewards?: RewardService,
  ) {}

  setRewards(r: RewardService) {
    this.rewards = r;
  }

  /** XP zarađen ove sedmice → bodovi lige. Igrač ulazi u grupu svoje lige pri prvim bodovima u sedmici. */
  async addPoints(playerId: string, points: number, now = new Date()) {
    if (points <= 0) return;
    await this.settle(prevWeek(now));
    const week = periodKey('weekly', now);
    const existing = await this.db.leagueMember.findUnique({ where: { week_playerId: { week, playerId } } });
    if (existing) {
      await this.db.leagueMember.update({ where: { week_playerId: { week, playerId } }, data: { points: { increment: points } } });
      return;
    }
    const p = await this.db.player.findUniqueOrThrow({ where: { id: playerId } });
    // popuni zadnju grupu ove lige, inače otvori novu
    const last = await this.db.leagueMember.groupBy({ by: ['bucket'], where: { week, tier: p.leagueTier }, _count: true, orderBy: { bucket: 'desc' }, take: 1 });
    const bucket = last[0] && last[0]._count < LEAGUE_SIZE ? last[0].bucket : (last[0]?.bucket ?? -1) + 1;
    await this.db.leagueMember
      .create({ data: { week, playerId, tier: p.leagueTier, bucket, points } })
      .catch(() => this.db.leagueMember.update({ where: { week_playerId: { week, playerId } }, data: { points: { increment: points } } }));
  }

  /** Obračun sedmice: najboljih 5 ide gore, najslabijih 5 dolje (u grupama od bar 10), nagrade za 1–3. Jednom. */
  async settle(week: string) {
    if (await this.db.leagueWeek.findUnique({ where: { week } })) return;
    const members = await this.db.leagueMember.findMany({ where: { week }, orderBy: [{ tier: 'asc' }, { bucket: 'asc' }, { points: 'desc' }] });
    try {
      await this.db.leagueWeek.create({ data: { week } }); // zaključavanje: drugi poziv padne na jedinstvenom ključu
    } catch {
      return;
    }
    const groups = new Map<string, typeof members>();
    for (const m of members) {
      const k = `${m.tier}:${m.bucket}`;
      groups.set(k, [...(groups.get(k) ?? []), m]);
    }
    for (const list of groups.values()) {
      for (const [i, m] of list.entries()) {
        let tier = m.tier;
        if (i < PROMOTE && m.points > 0) tier = Math.min(TIERS.length - 1, tier + 1);
        else if (list.length >= 10 && i >= list.length - DEMOTE) tier = Math.max(0, tier - 1);
        if (tier !== m.tier) await this.db.player.update({ where: { id: m.playerId }, data: { leagueTier: tier } });
        const prize = LEAGUE_PRIZES[i];
        if (prize && m.points > 0 && this.rewards) await this.rewards.grant(m.playerId, 'league', week, [{ coins: prize * (m.tier + 1), xp: 0, reason: `league:${i + 1}` }]);
      }
    }
  }

  async standings(playerId: string, now = new Date()) {
    await this.settle(prevWeek(now));
    const week = periodKey('weekly', now);
    const p = await this.db.player.findUniqueOrThrow({ where: { id: playerId } });
    const mine = await this.db.leagueMember.findUnique({ where: { week_playerId: { week, playerId } } });
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
    end.setUTCDate(end.getUTCDate() + ((7 - ((end.getUTCDay() + 6) % 7)) % 7));
    const base = { week, tier: p.leagueTier, tierName: TIERS[p.leagueTier], endsAt: end.toISOString(), promote: PROMOTE, demote: DEMOTE, prizes: LEAGUE_PRIZES.map((c) => c * (p.leagueTier + 1)) };
    if (!mine) return { ...base, joined: false, rows: [] };
    const rows = await this.db.leagueMember.findMany({ where: { week, tier: mine.tier, bucket: mine.bucket }, include: { player: true }, orderBy: { points: 'desc' } });
    return {
      ...base,
      joined: true,
      rows: rows.map((r, i) => ({ rank: i + 1, playerId: r.playerId, name: displayName(r.player), points: r.points })),
    };
  }
}

export async function leagueRoutes(app: FastifyInstance, leagues: LeagueService, tokens: TokenService) {
  app.get('/league', async (req, reply) => {
    const h = req.headers.authorization;
    const c = await tokens.verifyAccess(h?.startsWith('Bearer ') ? h.slice(7) : null);
    if (!c) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    return leagues.standings(c.sub);
  });
}
