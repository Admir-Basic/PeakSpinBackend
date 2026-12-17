import { giftEmpty, passMonth, passTiersReached, type Gift } from '@peakspin/rules-schema';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { TokenService } from './auth/tokens';
import { Prisma, type Db } from './db';
import { currentRewardRules, walletOf, type RewardItem, type RewardService, type Wallet } from './rewards';

/**
 * Dnevni poklon i sezonska propusnica (PLAN A19.4, A19.6). Sve ide kroz `RewardService.grant`, pa je u ledgeru
 * i ne daje se dvaput (`(playerId, source, sourceId)` je jedinstven).
 *
 * Dnevni poklon: izvor `daily-gift`, sourceId = UTC dan ("2026-12-17"). Dan u kalendaru = broj preuzetih poklona % 7,
 * pa preskočen dan ne briše niz (igrač nastavlja gdje je stao).
 *
 * Propusnica: mjesec je kalendarski (UTC). Napredak = XP zarađen u tom mjesecu (zbir `RewardLedger.xp`). Plaćeni red
 * otključava zapis `season-pass` (sourceId = mjesec) iz kupovine za coinse ili iz stora (`IapService`).
 * Preuzeta stepenica: izvor `pass`, sourceId = `mjesec:stepenica:free|premium`.
 */
export class GiftError extends Error {
  constructor(readonly code: 'DISABLED' | 'ALREADY_CLAIMED' | 'NOT_REACHED' | 'NOT_PREMIUM' | 'NOT_ENOUGH_COINS' | 'ALREADY_OWNED' | 'STORE_ONLY') {
    super(code);
  }
}

const econ = () => currentRewardRules().economy;
const utcDay = (now: number) => new Date(now).toISOString().slice(0, 10);
const msToMidnight = (now: number) => {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) - now;
};
const monthStart = (now: number) => {
  const d = new Date(now);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
};

/** Poklon u stavku nagrade (tema samo ako je zadana). */
export const giftItem = (g: Gift, reason: string): RewardItem => ({ coins: g.coins, xp: 0, hints: g.hints, energy: g.energy, boosters: g.boosters, ...(g.theme ? { themes: [g.theme] } : {}), reason });

export interface GiftStatus {
  enabled: boolean;
  /** dan u kalendaru (0–6) koji je sljedeći za preuzimanje (ili danas preuzet, kad je `claimedToday`) */
  day: number;
  claimedToday: boolean;
  /** ms do ponoći UTC (novi poklon) */
  nextInMs: number;
  days: Gift[];
}

export interface PassStatus {
  enabled: boolean;
  month: string;
  endsInMs: number;
  xp: number;
  xpPerTier: number;
  /** dostignute stepenice (0 = nijedna) */
  reached: number;
  premium: boolean;
  /** cijena plaćenog reda u coinsima (0 = samo store) */
  coins: number;
  tiers: { free: Gift; premium: Gift }[];
  /** preuzete stepenice (indeksi od 0) */
  claimed: { free: number[]; premium: number[] };
}

export class GiftService {
  constructor(
    private readonly db: Db,
    private readonly rewards: RewardService,
  ) {}

  // ───────────── dnevni poklon ─────────────

  async giftStatus(playerId: string, now = Date.now()): Promise<GiftStatus> {
    const G = econ().dailyGift;
    const taken = await this.db.rewardLedger.count({ where: { playerId, source: 'daily-gift' } });
    const today = await this.db.rewardLedger.findUnique({ where: { playerId_source_sourceId: { playerId, source: 'daily-gift', sourceId: utcDay(now) } } });
    // danas preuzeto: pokaži taj dan (zadnji preuzet), inače sljedeći
    const day = today ? (taken - 1) % 7 : taken % 7;
    return { enabled: G.enabled, day, claimedToday: !!today, nextInMs: msToMidnight(now), days: G.days };
  }

  async claimGift(playerId: string, now = Date.now()): Promise<{ day: number; gift: Gift; wallet: Wallet }> {
    const G = econ().dailyGift;
    if (!G.enabled) throw new GiftError('DISABLED');
    const taken = await this.db.rewardLedger.count({ where: { playerId, source: 'daily-gift' } });
    const day = taken % 7;
    const gift = G.days[day]!;
    const g = await this.rewards.grant(playerId, 'daily-gift', utcDay(now), [giftItem(gift, `day${day + 1}`)]);
    // grant vraća prazno kad je danas već preuzeto (ledger je jedinstven po danu)
    if (!g.granted.reasons.length && !giftEmpty(gift)) throw new GiftError('ALREADY_CLAIMED');
    return { day, gift, wallet: g.wallet };
  }

  // ───────────── sezonska propusnica ─────────────

  private async premium(playerId: string, month: string): Promise<boolean> {
    return !!(await this.db.rewardLedger.findUnique({ where: { playerId_source_sourceId: { playerId, source: 'season-pass', sourceId: month } } }));
  }

  async passStatus(playerId: string, now = Date.now()): Promise<PassStatus> {
    const P = econ().pass;
    const { month, endsInMs } = passMonth(now);
    const sum = await this.db.rewardLedger.aggregate({ where: { playerId, createdAt: { gte: monthStart(now) }, xp: { gt: 0 } }, _sum: { xp: true } });
    const xp = sum._sum.xp ?? 0;
    const rows = await this.db.rewardLedger.findMany({ where: { playerId, source: 'pass', sourceId: { startsWith: `${month}:` } }, select: { sourceId: true } });
    const claimed = { free: [] as number[], premium: [] as number[] };
    for (const r of rows) {
      const [, tier, track] = r.sourceId.split(':');
      if (track === 'free' || track === 'premium') claimed[track].push(Number(tier));
    }
    return { enabled: P.enabled, month, endsInMs, xp, xpPerTier: P.xpPerTier, reached: passTiersReached(xp, P), premium: await this.premium(playerId, month), coins: P.coins, tiers: P.tiers, claimed };
  }

  /**
   * Preuzmi stepenicu (`tier` od 0) ili, bez `tier`, sve dostignute nepreuzete (besplatne, i plaćene kad je red otključan).
   * Vraća preuzete poklone i novčanik.
   */
  async claimPass(playerId: string, pick?: { tier: number; track: 'free' | 'premium' }, now = Date.now()): Promise<{ gifts: Gift[]; wallet: Wallet; status: PassStatus }> {
    const st = await this.passStatus(playerId, now);
    if (!st.enabled) throw new GiftError('DISABLED');
    const want: { tier: number; track: 'free' | 'premium' }[] = [];
    if (pick) {
      if (pick.tier >= st.reached) throw new GiftError('NOT_REACHED');
      if (pick.track === 'premium' && !st.premium) throw new GiftError('NOT_PREMIUM');
      if (st.claimed[pick.track].includes(pick.tier)) throw new GiftError('ALREADY_CLAIMED');
      want.push(pick);
    } else {
      for (let t = 0; t < st.reached; t++) {
        if (!st.claimed.free.includes(t)) want.push({ tier: t, track: 'free' });
        if (st.premium && !st.claimed.premium.includes(t)) want.push({ tier: t, track: 'premium' });
      }
    }
    const gifts: Gift[] = [];
    let wallet: Wallet | null = null;
    for (const w of want) {
      const gift = st.tiers[w.tier]![w.track];
      const g = await this.rewards.grant(playerId, 'pass', `${st.month}:${w.tier}:${w.track}`, [giftItem(gift, `pass:${w.tier + 1}:${w.track}`)]);
      wallet = g.wallet;
      if (g.granted.reasons.length) gifts.push(gift);
    }
    wallet ??= walletOf(await this.db.player.findUniqueOrThrow({ where: { id: playerId } }));
    return { gifts, wallet, status: await this.passStatus(playerId, now) };
  }

  /** Plaćeni red za coinse (tekući mjesec). `requestId` = jedna kupovina i kad se pošalje dvaput. */
  async buyPass(playerId: string, requestId: string, now = Date.now()): Promise<{ bought: boolean; wallet: Wallet }> {
    const P = econ().pass;
    if (!P.enabled) throw new GiftError('DISABLED');
    if (P.coins <= 0) throw new GiftError('STORE_ONLY');
    const { month } = passMonth(now);
    try {
      const p = await this.db.$transaction(async (tx) => {
        if (await tx.rewardLedger.findUnique({ where: { playerId_source_sourceId: { playerId, source: 'season-pass', sourceId: month } } })) throw new GiftError('ALREADY_OWNED');
        const me = await tx.player.findUniqueOrThrow({ where: { id: playerId } });
        if (me.coins < P.coins) throw new GiftError('NOT_ENOUGH_COINS');
        await tx.rewardLedger.create({ data: { playerId, source: 'shop', sourceId: requestId, coins: -P.coins, xp: 0, hints: 0, energy: 0, reason: `shop:seasonPass:${month}` } });
        await tx.rewardLedger.create({ data: { playerId, source: 'season-pass', sourceId: month, coins: 0, xp: 0, hints: 0, energy: 0, reason: 'coins' } });
        return tx.player.update({ where: { id: playerId }, data: { coins: { decrement: P.coins } } });
      });
      return { bought: true, wallet: walletOf(p) };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return { bought: false, wallet: walletOf(await this.db.player.findUniqueOrThrow({ where: { id: playerId } })) };
      throw e;
    }
  }
}

export async function giftRoutes(app: FastifyInstance, gifts: GiftService, tokens: TokenService) {
  const playerOf = async (h: string | undefined) => (await tokens.verifyAccess(h?.startsWith('Bearer ') ? h.slice(7) : null))?.sub ?? null;
  const fail = (reply: { code: (n: number) => { send: (b: unknown) => unknown } }, e: unknown) => {
    if (e instanceof GiftError) return reply.code(409).send({ error: e.code, message: e.message });
    throw e;
  };

  app.get('/gift', async (req, reply) => {
    const id = await playerOf(req.headers.authorization);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    return gifts.giftStatus(id);
  });
  app.post('/gift/claim', async (req, reply) => {
    const id = await playerOf(req.headers.authorization);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    try {
      return await gifts.claimGift(id);
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.get('/pass', async (req, reply) => {
    const id = await playerOf(req.headers.authorization);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    return gifts.passStatus(id);
  });
  const Claim = z.object({ tier: z.number().int().min(0).max(59), track: z.enum(['free', 'premium']) }).optional();
  app.post('/pass/claim', async (req, reply) => {
    const id = await playerOf(req.headers.authorization);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    const b = Claim.safeParse(req.body && Object.keys(req.body as object).length ? req.body : undefined);
    if (!b.success) return reply.code(400).send({ error: 'BAD_REQUEST', issues: b.error.issues });
    try {
      return await gifts.claimPass(id, b.data);
    } catch (e) {
      return fail(reply, e);
    }
  });
  const Buy = z.object({ requestId: z.string().min(8).max(64) });
  app.post('/pass/buy', async (req, reply) => {
    const id = await playerOf(req.headers.authorization);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    const b = Buy.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'BAD_REQUEST' });
    try {
      return await gifts.buyPass(id, b.data.requestId);
    } catch (e) {
      return fail(reply, e);
    }
  });
}
