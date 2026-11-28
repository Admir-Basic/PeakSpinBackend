import { energyChange } from '@peakspin/rules-schema';
import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AdService } from './ads';
import { displayName } from './auth/tokens';
import type { Db } from './db';
import { currentRewardRules, walletOf } from './rewards';

/**
 * Dashboard: ekonomija (PLAN A9.6 faza 4). Pretraga igrača, novčanik i istorija (ledger), poklon podrške
 * (⚡ / 💡 / coinsi, izvor `admin-gift`) i statistika za zadnjih N dana (energija, prodavnica, reklame, kupovine).
 */
export async function economyAdminRoutes(admin: FastifyInstance, db: Db, ads: AdService) {
  admin.get<{ Querystring: { q?: string } }>('/players', async (req) => {
    const q = (req.query.q ?? '').trim();
    const num = /^(guest)?(\d+)$/i.exec(q);
    const where = !q
      ? {}
      : num
        ? { guestNumber: Number(num[2]) }
        : z.uuid().safeParse(q).success
          ? { id: q }
          : { nickname: { contains: q, mode: 'insensitive' as const } };
    const rows = await db.player.findMany({ where, orderBy: { lastSeenAt: 'desc' }, take: 30 });
    return rows.map((p) => ({ id: p.id, name: displayName(p), guestNumber: p.guestNumber, registered: !!p.nickname, lastSeenAt: p.lastSeenAt.toISOString(), wallet: walletOf(p) }));
  });

  admin.get<{ Params: { id: string } }>('/players/:id/economy', async (req, reply) => {
    const p = await db.player.findUnique({ where: { id: req.params.id } });
    if (!p) return reply.code(404).send({ error: 'NOT_FOUND' });
    const ledger = await db.rewardLedger.findMany({ where: { playerId: p.id }, orderBy: { createdAt: 'desc' }, take: 150 });
    return {
      id: p.id,
      name: displayName(p),
      guestNumber: p.guestNumber,
      createdAt: p.createdAt.toISOString(),
      lastSeenAt: p.lastSeenAt.toISOString(),
      wallet: walletOf(p),
      ads: await ads.status(p.id),
      ledger: ledger.map((r) => ({ at: r.createdAt.toISOString(), source: r.source, sourceId: r.sourceId, reason: r.reason, coins: r.coins, xp: r.xp, hints: r.hints, energy: r.energy })),
    };
  });

  const Gift = z.object({
    coins: z.number().int().min(-1_000_000).max(1_000_000).default(0),
    hints: z.number().int().min(-1000).max(1000).default(0),
    energy: z.number().int().min(-999).max(999).default(0),
    reason: z.string().trim().min(1).max(200),
  });
  admin.post<{ Params: { id: string } }>('/players/:id/gift', async (req, reply) => {
    const b = Gift.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'BAD_REQUEST', issues: b.error.issues });
    const p = await db.player.findUnique({ where: { id: req.params.id } });
    if (!p) return reply.code(404).send({ error: 'NOT_FOUND' });
    const updated = await db.$transaction(async (tx) => {
      const cur = await tx.player.findUniqueOrThrow({ where: { id: p.id } });
      const c = energyChange(cur.energy, cur.energyAt.getTime(), Date.now(), b.data.energy, currentRewardRules().economy);
      const coins = Math.max(-cur.coins, b.data.coins);
      const hints = Math.max(-cur.hints, b.data.hints);
      await tx.rewardLedger.create({ data: { playerId: p.id, source: 'admin-gift', sourceId: randomUUID(), coins, xp: 0, hints, energy: c.applied, reason: `admin:${b.data.reason}` } });
      return tx.player.update({ where: { id: p.id }, data: { coins: { increment: coins }, hints: { increment: hints }, energy: c.energy, energyAt: new Date(c.at) } });
    });
    return { wallet: walletOf(updated) };
  });

  admin.get<{ Querystring: { days?: string } }>('/economy/stats', async (req) => {
    const days = Math.min(90, Math.max(1, Number(req.query.days ?? 7) || 7));
    const since = new Date(Date.now() - days * 86_400_000);
    const sources = ['energy-spend', 'energy-offline', 'energy-online', 'energy-refund', 'shop', 'ad', 'ad-double', 'iap', 'iap-refund', 'admin-gift'];
    const grouped = await db.rewardLedger.groupBy({
      by: ['source', 'reason'],
      where: { createdAt: { gte: since }, source: { in: sources } },
      _count: { _all: true },
      _sum: { coins: true, hints: true, energy: true },
    });
    const rows = grouped.map((g) => ({
      source: g.source,
      // poklon i udvostručeni coinsi nose detalje u razlogu: grupiši po vrsti
      reason: g.source === 'admin-gift' ? 'admin' : g.source === 'ad-double' ? 'ad:coins2x' : g.source.startsWith('energy-') && g.reason.startsWith('campaign:') ? 'campaign' : g.reason,
      count: g._count._all,
      coins: g._sum.coins ?? 0,
      hints: g._sum.hints ?? 0,
      energy: g._sum.energy ?? 0,
    }));
    const merged = new Map<string, (typeof rows)[number]>();
    for (const r of rows) {
      const k = `${r.source}|${r.reason}`;
      const m = merged.get(k);
      if (m) Object.assign(m, { count: m.count + r.count, coins: m.coins + r.coins, hints: m.hints + r.hints, energy: m.energy + r.energy });
      else merged.set(k, { ...r });
    }
    const players = await db.rewardLedger.groupBy({ by: ['playerId'], where: { createdAt: { gte: since }, source: { in: ['iap'] } } });
    return { days, since: since.toISOString(), rows: [...merged.values()].sort((a, b) => a.source.localeCompare(b.source) || b.count - a.count), payingPlayers: players.length };
  });
}
