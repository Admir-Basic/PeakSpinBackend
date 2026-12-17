import { SHOP_COIN_ITEM_IDS, THEME_KEY_RE, boostersTotal, energyChange, isThemeKey, themeDef, themePrice, type ShopCoinItemId } from '@peakspin/rules-schema';
import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { TokenService } from './auth/tokens';
import { Prisma, type Db } from './db';
import { boosterIncrement, currentRewardRules, hasTheme, themeTrialsOf, walletOf, type Wallet } from './rewards';

/**
 * Energija ⚡ i prodavnica za coinse (PLAN A9.1, A9.2). Server je jedini koji mijenja energiju; svaka promjena ide
 * u `RewardLedger` (kolona `energy`), a `(playerId, source, sourceId)` je jedinstven, pa se ništa ne skida ni vraća dvaput.
 *
 * Izvori: `energy-spend` (kampanja, sourceId = karta), `energy-offline` (kampanja bez interneta, sourceId = id pokušaja
 * sa telefona), `energy-online` (javni meč, sourceId = id meča), `energy-refund` (povrat), `shop` (kupovina za coinse).
 */
export class EnergyError extends Error {
  constructor(
    readonly code: 'NO_ENERGY' | 'NOT_ENOUGH_COINS' | 'ENERGY_FULL' | 'UNKNOWN_ITEM' | 'NOT_OWNED' | 'ALREADY_OWNED',
    message = code,
  ) {
    super(message);
  }
}

type Tx = Prisma.TransactionClient;

/** Neograničena energija: novih `minutes` se dodaje na preostalo (ili od sada). */
export const extendUnlimited = (until: Date | null, now: number, minutes: number) => new Date(Math.max(until?.getTime() ?? 0, now) + minutes * 60_000);
const econ = () => currentRewardRules().economy;

export class EnergyService {
  constructor(private readonly db: Db) {}

  /** Neograničena energija traje (kupljeno): troškovi se ne skidaju. */
  private async unlimited(playerId: string): Promise<boolean> {
    const p = await this.db.player.findUnique({ where: { id: playerId }, select: { energyUnlimitedUntil: true } });
    return !!p?.energyUnlimitedUntil && p.energyUnlimitedUntil.getTime() > Date.now();
  }

  /** Energija sada (sa punjenjem); null kad igrač ne postoji. */
  async current(playerId: string): Promise<number | null> {
    const p = await this.db.player.findUnique({ where: { id: playerId }, select: { energy: true, energyAt: true } });
    if (!p) return null;
    return energyChange(p.energy, p.energyAt.getTime(), Date.now(), 0, econ()).energy;
  }

  /**
   * Promjena energije u transakciji sa upisom u ledger. `require` = koliko mora imati prije troška (inače NO_ENERGY).
   * Vraća null kad je ista stvar (source, sourceId) već upisana.
   */
  private async change(tx: Tx, playerId: string, source: string, sourceId: string, delta: number, reason: string, require = 0) {
    const p = await tx.player.findUniqueOrThrow({ where: { id: playerId } });
    const now = Date.now();
    const c = energyChange(p.energy, p.energyAt.getTime(), now, delta, econ());
    if (require > 0 && c.energy - c.applied < require) throw new EnergyError('NO_ENERGY');
    await tx.rewardLedger.create({ data: { playerId, source, sourceId, coins: 0, xp: 0, hints: 0, energy: c.applied, reason } });
    return tx.player.update({ where: { id: playerId }, data: { energy: c.energy, energyAt: new Date(c.at) } });
  }

  private async run<T>(fn: (tx: Tx) => Promise<T>): Promise<T | null> {
    try {
      return await this.db.$transaction(fn);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return null;
      throw e;
    }
  }

  /**
   * Kupovina teme za coinse (PLAN A12). Jednom po nalogu; `requestId` kao kod prodavnice (dvostruki dodir = jedna kupovina).
   * Kupljena tema postaje i izabrana.
   */
  async buyTheme(playerId: string, theme: string, requestId: string): Promise<{ bought: boolean; wallet: Wallet }> {
    // ugrađena tema (cijena u `economy.themes`) ili iz kataloga (`economy.catalogThemes`)
    const price = themePrice(econ().themes as Record<string, number>, theme);
    if (!isThemeKey(theme) || themeDef(theme)?.free || price <= 0) throw new EnergyError('UNKNOWN_ITEM');
    const r = await this.run(async (tx) => {
      const p = await tx.player.findUniqueOrThrow({ where: { id: playerId } });
      if (p.themes.includes(theme)) throw new EnergyError('ALREADY_OWNED');
      if (p.coins < price) throw new EnergyError('NOT_ENOUGH_COINS');
      await tx.rewardLedger.create({ data: { playerId, source: 'shop', sourceId: requestId, coins: -price, xp: 0, hints: 0, energy: 0, reason: `shop:theme:${theme}` } });
      return tx.player.update({ where: { id: playerId }, data: { coins: { decrement: price }, themes: { push: theme }, theme } });
    });
    return { bought: r !== null, wallet: await this.wallet(playerId) };
  }

  /** Izabrana tema (pamti se na nalogu, pa ostaje i na drugom telefonu); besplatna, kupljena ili na probi. */
  async setTheme(playerId: string, theme: string): Promise<Wallet> {
    const p = await this.db.player.findUniqueOrThrow({ where: { id: playerId } });
    if (!hasTheme(p, theme)) throw new EnergyError('NOT_OWNED');
    return walletOf(await this.db.player.update({ where: { id: playerId }, data: { theme } }));
  }

  /**
   * Proba teme poslije završenog poglavlja (PLAN A12.3): `economy.themeTrialHours` sati, jednom po temi.
   * Ne mijenja izabranu temu (igrač je uključi sam). null = nema probe (besplatna, kupljena, već probana ili isključeno).
   */
  async trialTheme(playerId: string, theme: string): Promise<{ theme: string; ms: number; wallet: Wallet } | null> {
    const hours = econ().themeTrialHours;
    const def = themeDef(theme);
    if (hours <= 0 || !def || def.free) return null;
    const r = await this.run(async (tx) => {
      const p = await tx.player.findUniqueOrThrow({ where: { id: playerId } });
      const trials = themeTrialsOf(p.themeTrials);
      if (p.themes.includes(theme) || theme in trials) return null;
      return tx.player.update({ where: { id: playerId }, data: { themeTrials: { ...trials, [theme]: Date.now() + hours * 3_600_000 } } });
    });
    return r ? { theme, ms: hours * 3_600_000, wallet: walletOf(r) } : null;
  }

  private async wallet(playerId: string): Promise<Wallet> {
    return walletOf(await this.db.player.findUniqueOrThrow({ where: { id: playerId } }));
  }

  /**
   * Početak nivoa kampanje: skine `campaignCost` i vrati kartu. Pređen nivo sa tom kartom vrati energiju (`refundCampaign`).
   * Bez dovoljno energije: NO_ENERGY.
   */
  async spendCampaign(playerId: string, game: string, levelId: string): Promise<{ ticket: string | null; wallet: Wallet; free?: boolean }> {
    const cost = econ().campaignCost;
    if (cost <= 0 || (await this.unlimited(playerId))) return { ticket: null, wallet: await this.wallet(playerId) };
    const ticket = randomUUID();
    const reason = `campaign:${game}:${levelId}`;
    // PLAN A19.1: poslije n neuspjeha zaredom na istom nivou pokušaj je besplatan (zapis bez ⚡, karta se ne vraća)
    const n = econ().freeRetryAfterFails;
    if (n > 0 && (await this.failsInRow(playerId, reason, n)) >= n) {
      const r = await this.run((tx) => tx.rewardLedger.create({ data: { playerId, source: 'energy-free', sourceId: ticket, coins: 0, xp: 0, hints: 0, energy: 0, reason } }));
      if (r) return { ticket: null, wallet: await this.wallet(playerId), free: true };
    }
    await this.run((tx) => this.change(tx, playerId, 'energy-spend', ticket, -cost, reason, cost));
    return { ticket, wallet: await this.wallet(playerId) };
  }

  /**
   * Neuspjesi zaredom na nivou (PLAN A19.1): plaćeni pokušaji (`energy-spend` bez povrata, `energy-offline`) od zadnjeg
   * prelaska (karta vraćena) ili besplatnog pokušaja. Broji najviše do `limit`.
   */
  async failsInRow(playerId: string, reason: string, limit: number): Promise<number> {
    const rows = await this.db.rewardLedger.findMany({
      where: { playerId, reason, source: { in: ['energy-spend', 'energy-offline', 'energy-free'] } },
      orderBy: { createdAt: 'desc' },
      take: limit + 1,
      select: { source: true, sourceId: true },
    });
    const tickets = rows.filter((r) => r.source === 'energy-spend').map((r) => `campaign:${r.sourceId}`);
    const refunded = new Set(
      tickets.length ? (await this.db.rewardLedger.findMany({ where: { playerId, source: 'energy-refund', sourceId: { in: tickets } }, select: { sourceId: true } })).map((r) => r.sourceId) : [],
    );
    let fails = 0;
    for (const r of rows) {
      if (r.source === 'energy-free' || (r.source === 'energy-spend' && refunded.has(`campaign:${r.sourceId}`))) break;
      fails += 1;
    }
    return fails;
  }

  /** Sljedeći pokušaj nivoa je besplatan (PLAN A19.1; aplikacija to pokaže prije početka). */
  async nextFree(playerId: string, game: string, levelId: string): Promise<boolean> {
    const n = econ().freeRetryAfterFails;
    return n > 0 && econ().campaignCost > 0 && (await this.failsInRow(playerId, `campaign:${game}:${levelId}`, n)) >= n;
  }

  /**
   * Pokušaj odigran bez interneta (telefon ga javi kasnije): skine energiju koliko ima (nikad ispod 0).
   * `attemptId` je id pokušaja sa telefona, pa ponovno slanje ne skida dvaput. Pređeni pokušaji se ne šalju.
   */
  async spendOffline(playerId: string, attemptId: string, game: string, levelId: string): Promise<Wallet> {
    const cost = econ().campaignCost;
    if (cost > 0 && !(await this.unlimited(playerId))) await this.run((tx) => this.change(tx, playerId, 'energy-offline', attemptId, -cost, `campaign:${game}:${levelId}`));
    return this.wallet(playerId);
  }

  /** Pređen nivo: vrati energiju skinutu tom kartom (karta mora biti za taj nivo i tog igrača; jednom). */
  async refundCampaign(playerId: string, ticket: string, game: string, levelId: string): Promise<boolean> {
    const spent = await this.db.rewardLedger.findUnique({ where: { playerId_source_sourceId: { playerId, source: 'energy-spend', sourceId: ticket } } });
    if (!spent || spent.reason !== `campaign:${game}:${levelId}` || spent.energy >= 0) return false;
    const r = await this.run((tx) => this.change(tx, playerId, 'energy-refund', `campaign:${ticket}`, -spent.energy, 'campaignPassed'));
    return r !== null;
  }

  /** Javni online meč je počeo: skine `onlineCost` (koliko ima; ulaz je već provjeren u sobi). */
  async spendOnline(playerId: string, matchId: string) {
    const cost = econ().onlineCost;
    if (cost > 0 && !(await this.unlimited(playerId))) await this.run((tx) => this.change(tx, playerId, 'energy-online', matchId, -cost, 'onlineMatch'));
  }

  /** Pobjednik javnog meča dobije nazad ono što je meč skinuo. */
  async refundOnline(playerId: string, matchId: string) {
    if (!econ().onlineWinnerRefund) return;
    const spent = await this.db.rewardLedger.findUnique({ where: { playerId_source_sourceId: { playerId, source: 'energy-online', sourceId: matchId } } });
    if (!spent || spent.energy >= 0) return;
    await this.run((tx) => this.change(tx, playerId, 'energy-refund', `online:${matchId}`, -spent.energy, 'onlineWin'));
  }

  /** Ima li igrač dovoljno energije za javni meč. */
  async canPlayOnline(playerId: string): Promise<boolean> {
    const cost = econ().onlineCost;
    if (cost <= 0 || (await this.unlimited(playerId))) return true;
    return ((await this.current(playerId)) ?? 0) >= cost;
  }

  /**
   * Kupovina za coinse (PLAN A9.2). `requestId` dolazi sa telefona (dvostruki dodir ili ponovno slanje = jedna kupovina).
   * Dopuna (`refill`) dopuni do maksimuma i ne prodaje se kad je energija već puna.
   */
  async buy(playerId: string, item: ShopCoinItemId, requestId: string): Promise<{ bought: boolean; wallet: Wallet }> {
    const E = econ();
    const it = E.shop[item];
    if (!it) throw new EnergyError('UNKNOWN_ITEM');
    const r = await this.run(async (tx) => {
      const p = await tx.player.findUniqueOrThrow({ where: { id: playerId } });
      if (p.coins < it.coins) throw new EnergyError('NOT_ENOUGH_COINS');
      const now = Date.now();
      const cur = energyChange(p.energy, p.energyAt.getTime(), now, 0, E).energy;
      const add = it.refill ? Math.max(0, E.energyMax - cur) : it.energy;
      if (it.refill && add === 0 && it.hints === 0 && !it.unlimitedMinutes && !it.nameChanges && boostersTotal(it.boosters ?? {}) === 0) throw new EnergyError('ENERGY_FULL');
      const c = energyChange(p.energy, p.energyAt.getTime(), now, add, E);
      await tx.rewardLedger.create({ data: { playerId, source: 'shop', sourceId: requestId, coins: -it.coins, xp: 0, hints: it.hints, energy: c.applied, ...(boostersTotal(it.boosters ?? {}) > 0 ? { boosters: it.boosters } : {}), reason: `shop:${item}` } });
      return tx.player.update({
        where: { id: playerId },
        data: { coins: { decrement: it.coins }, hints: { increment: it.hints }, ...boosterIncrement(it.boosters), ...(it.nameChanges ? { nameChanges: { increment: it.nameChanges } } : {}), energy: c.energy, energyAt: new Date(c.at), ...(it.unlimitedMinutes ? { energyUnlimitedUntil: extendUnlimited(p.energyUnlimitedUntil, now, it.unlimitedMinutes) } : {}) },
      });
    });
    return { bought: r !== null, wallet: await this.wallet(playerId) };
  }
}

export async function energyRoutes(app: FastifyInstance, energy: EnergyService, tokens: TokenService) {
  const playerOf = async (h: string | undefined) => (await tokens.verifyAccess(h?.startsWith('Bearer ') ? h.slice(7) : null))?.sub ?? null;
  const fail = (reply: { code: (n: number) => { send: (b: unknown) => unknown } }, e: unknown) => {
    if (e instanceof EnergyError) return reply.code(e.code === 'UNKNOWN_ITEM' ? 400 : 409).send({ error: e.code, message: e.message });
    throw e;
  };

  const Spend = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('campaign'), game: z.string().min(1).max(20), levelId: z.string().min(1).max(80) }),
    /** pokušaj odigran bez interneta (nije pređen); id pokušaja sa telefona */
    z.object({ kind: z.literal('offline'), game: z.string().min(1).max(20), levelId: z.string().min(1).max(80), attemptId: z.string().min(8).max(64) }),
  ]);
  /** PLAN A19.1: je li sljedeći pokušaj nivoa besplatan (poslije neuspjeha zaredom) */
  app.get('/energy/free', async (req, reply) => {
    const id = await playerOf(req.headers.authorization);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    const q = z.object({ game: z.string().min(1).max(20), levelId: z.string().min(1).max(80) }).safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: 'BAD_REQUEST' });
    return { free: await energy.nextFree(id, q.data.game, q.data.levelId) };
  });
  app.post('/energy/spend', async (req, reply) => {
    const id = await playerOf(req.headers.authorization);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    const b = Spend.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'BAD_REQUEST', issues: b.error.issues });
    try {
      if (b.data.kind === 'campaign') return await energy.spendCampaign(id, b.data.game, b.data.levelId);
      return { ticket: null, wallet: await energy.spendOffline(id, b.data.attemptId, b.data.game, b.data.levelId) };
    } catch (e) {
      return fail(reply, e);
    }
  });

  const Buy = z.object({ item: z.enum(SHOP_COIN_ITEM_IDS), requestId: z.string().min(8).max(64) });
  // tema: ugrađena ili iz kataloga (provjera u servisu)
  const ThemeBody = z.object({ theme: z.string().regex(THEME_KEY_RE), requestId: z.string().min(8).max(64).optional() });
  /** kupovina teme za coinse (PLAN A12) */
  app.post('/shop/theme', async (req, reply) => {
    const id = await playerOf(req.headers.authorization);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    const b = ThemeBody.safeParse(req.body);
    if (!b.success || !b.data.requestId) return reply.code(400).send({ error: 'BAD_REQUEST' });
    try {
      return await energy.buyTheme(id, b.data.theme, b.data.requestId);
    } catch (e) {
      return fail(reply, e);
    }
  });
  /** izabrana tema (PLAN A12) */
  app.post('/me/theme', async (req, reply) => {
    const id = await playerOf(req.headers.authorization);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    const b = ThemeBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'BAD_REQUEST' });
    try {
      return { wallet: await energy.setTheme(id, b.data.theme) };
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.post('/shop/buy', async (req, reply) => {
    const id = await playerOf(req.headers.authorization);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    const b = Buy.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'BAD_REQUEST', issues: b.error.issues });
    try {
      return await energy.buy(id, b.data.item, b.data.requestId);
    } catch (e) {
      return fail(reply, e);
    }
  });
}
