import { STORE_PRODUCT_KEYS, UNLIMITED_FOREVER_UNTIL, energyChange, passMonth, storeProductById, type StoreProductKey } from '@peakspin/rules-schema';
import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { TokenService } from './auth/tokens';
import { Prisma, type Db } from './db';
import { extendUnlimited } from './energy';
import { normCountry } from './geo';
import { currentRewardRules, hasTheme, walletOf, type Wallet } from './rewards';

/**
 * Kupovine u storu (PLAN A9.4) preko RevenueCata. Aplikacija kupuje preko RevenueCat SDK-a sa `appUserID` = id igrača,
 * a kupljeno upisuje samo server: webhook (`POST /iap/webhook`) ili "vrati kupovine" (`POST /iap/refresh`, čita
 * RevenueCat REST API). Šta proizvod daje piše u katalogu (`economy.store`, dashboard). Ledger: izvor `iap`,
 * `sourceId` = id transakcije u storu (ista kupovina se nikad ne upiše dvaput), povrat novca `iap-refund`.
 */
const econ = () => currentRewardRules().economy;

export class IapService {
  constructor(
    private readonly db: Db,
    private readonly secretKey?: string,
  ) {}

  private async wallet(playerId: string): Promise<Wallet> {
    return walletOf(await this.db.player.findUniqueOrThrow({ where: { id: playerId } }));
  }

  /**
   * Upiši kupovinu. `granted = false`: nepoznat proizvod, već upisana transakcija ili "jednom po nalogu" već kupljeno
   * (tada se samo osigura noAds). Nepoznat igrač: null.
   */
  async grant(playerId: string, productId: string, transactionId: string, paid: Paid = {}): Promise<{ granted: boolean; wallet: Wallet } | null> {
    const player = await this.db.player.findUnique({ where: { id: playerId }, select: { id: true, country: true } });
    if (!player) return null;
    const found = storeProductById(econ(), productId);
    if (!found) {
      console.warn('[iap] nepoznat proizvod', productId);
      return { granted: false, wallet: await this.wallet(playerId) };
    }
    const { key, product } = found;
    // novac (statistika u dashboardu): upiše se i kad proizvod "jednom po nalogu" ne da ništa novo
    await this.db.purchase.createMany({
      data: [{ transactionId, playerId, productId, productKey: key, store: paid.store ?? (transactionId.startsWith('dev:') ? 'test' : 'unknown'), sandbox: paid.sandbox ?? transactionId.startsWith('dev:'), priceUsd: paid.priceUsd ?? null, price: paid.price ?? null, currency: paid.currency ?? null, country: normCountry(paid.country) ?? player.country }],
      skipDuplicates: true,
    });
    let granted = false;
    try {
      granted = await this.db.$transaction(async (tx) => {
        if (product.oncePerAccount) {
          const before = await tx.rewardLedger.findFirst({ where: { playerId, source: 'iap', reason: `iap:${key}` } });
          if (before) {
            if (product.noAds) await tx.player.update({ where: { id: playerId }, data: { noAds: true } });
            return false;
          }
        }
        const p = await tx.player.findUniqueOrThrow({ where: { id: playerId } });
        const now = Date.now();
        const c = energyChange(p.energy, p.energyAt.getTime(), now, product.energy, econ());
        // teme (PLAN A12): dodaj nove; paket jedne nove teme je odmah i izabrana (kao kupovina za coinse)
        const newThemes = product.themes.filter((t) => !p.themes.includes(t));
        await tx.rewardLedger.create({ data: { playerId, source: 'iap', sourceId: transactionId, coins: product.coins, xp: 0, hints: product.hints, energy: c.applied, reason: `iap:${key}` } });
        // PLAN A19.6: sezonska propusnica za tekući mjesec (druga kupovina istog mjeseca ne ruši upis kupovine)
        if (product.seasonPass) await tx.rewardLedger.createMany({ data: [{ playerId, source: 'season-pass', sourceId: passMonth(now).month, coins: 0, xp: 0, hints: 0, energy: 0, reason: `iap:${transactionId}` }], skipDuplicates: true });
        await tx.player.update({
          where: { id: playerId },
          data: {
            coins: { increment: product.coins },
            hints: { increment: product.hints },
            energy: c.energy,
            energyAt: new Date(c.at),
            ...(product.noAds ? { noAds: true } : {}),
            ...(newThemes.length ? { themes: { push: newThemes }, ...(newThemes.length === 1 ? { theme: newThemes[0] } : {}) } : {}),
            ...(product.unlimitedForever
              ? { energyUnlimitedUntil: new Date(UNLIMITED_FOREVER_UNTIL) }
              : product.unlimitedMinutes
                ? { energyUnlimitedUntil: extendUnlimited(p.energyUnlimitedUntil, now, product.unlimitedMinutes) }
                : {}),
          },
        });
        return true;
      });
    } catch (e) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
    }
    return { granted, wallet: await this.wallet(playerId) };
  }

  /** Kupljeni proizvodi "jednom po nalogu" (bez vraćenih), da ih prodavnica ne nudi ponovo. */
  async owned(playerId: string): Promise<string[]> {
    const refunded = new Set((await this.db.rewardLedger.findMany({ where: { playerId, source: 'iap-refund' }, select: { sourceId: true } })).map((r) => r.sourceId));
    const rows = await this.db.rewardLedger.findMany({ where: { playerId, source: 'iap' }, select: { sourceId: true, reason: true } });
    const keys = new Set(rows.filter((r) => !refunded.has(r.sourceId)).map((r) => r.reason.replace(/^iap:/, '')));
    return STORE_PRODUCT_KEYS.filter((k) => keys.has(k) && econ().store[k].oncePerAccount);
  }

  /** Povrat novca: skini ono što je kupovina dala (ne ispod 0) i ukini noAds ako ga više ništa ne daje. */
  async refund(playerId: string, transactionId: string): Promise<boolean> {
    const bought = await this.db.rewardLedger.findUnique({ where: { playerId_source_sourceId: { playerId, source: 'iap', sourceId: transactionId } } });
    if (!bought) return false;
    try {
      await this.db.$transaction(async (tx) => {
        const p = await tx.player.findUniqueOrThrow({ where: { id: playerId } });
        const c = energyChange(p.energy, p.energyAt.getTime(), Date.now(), -bought.energy, econ());
        const hints = Math.min(p.hints, bought.hints);
        // vraćen novac za coinse: skini ih (ne ispod 0; potrošeno se ne vraća)
        const coins = Math.min(p.coins, Math.max(0, bought.coins));
        await tx.rewardLedger.create({ data: { playerId, source: 'iap-refund', sourceId: transactionId, coins: -coins, xp: 0, hints: -hints, energy: c.applied, reason: `refund:${bought.reason}` } });
        // noAds ostaje samo ako ga daje neka druga, nevraćena kupovina
        const refunded = new Set((await tx.rewardLedger.findMany({ where: { playerId, source: 'iap-refund' }, select: { sourceId: true } })).map((r) => r.sourceId));
        const rows = await tx.rewardLedger.findMany({ where: { playerId, source: 'iap' }, select: { sourceId: true, reason: true } });
        const keys = new Set(rows.filter((r) => !refunded.has(r.sourceId)).map((r) => r.reason.replace(/^iap:/, '')));
        const noAds = STORE_PRODUCT_KEYS.some((k) => keys.has(k) && econ().store[k].noAds);
        // neograničena energija: vraćeni "zauvijek" se ukida (osim ako ga daje druga kupovina), vraćeni sati se oduzmu
        const product = econ().store[bought.reason.replace(/^iap:/, '') as StoreProductKey];
        const now = Date.now();
        let until = p.energyUnlimitedUntil;
        if (product?.unlimitedForever && !STORE_PRODUCT_KEYS.some((k) => keys.has(k) && econ().store[k].unlimitedForever)) until = null;
        else if (product?.unlimitedMinutes && until && until.getTime() < UNLIMITED_FOREVER_UNTIL) until = until.getTime() - product.unlimitedMinutes * 60_000 > now ? new Date(until.getTime() - product.unlimitedMinutes * 60_000) : null;
        // teme: vraćena tema ostaje samo ako je kupljena i za coinse ili je daje druga nevraćena kupovina
        let themes = p.themes;
        if (product?.themes.length) {
          // kupljena za coinse (`shop:theme:<id>`) ili osvojena (nagrada: `theme:<id>` u razlogu) ostaje
          const coinBought = new Set((await tx.rewardLedger.findMany({ where: { playerId, source: { not: 'iap' }, reason: { contains: 'theme:' } }, select: { reason: true } })).flatMap((r) => [...r.reason.matchAll(/theme:([a-z0-9-]+)/g)].map((x) => x[1]!)));
          const stillGiven = new Set(STORE_PRODUCT_KEYS.filter((k) => keys.has(k)).flatMap((k) => econ().store[k].themes as string[]));
          themes = p.themes.filter((t) => !(product.themes as string[]).includes(t) || coinBought.has(t) || stillGiven.has(t));
        }
        const theme = hasTheme({ themes, themeTrials: p.themeTrials }, p.theme) ? p.theme : 'classic';
        await tx.player.update({ where: { id: playerId }, data: { coins: { decrement: coins }, hints: { decrement: hints }, energy: c.energy, energyAt: new Date(c.at), noAds, energyUnlimitedUntil: until, themes, theme } });
        await tx.purchase.updateMany({ where: { transactionId, refundedAt: null }, data: { refundedAt: new Date() } });
      });
      return true;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return false;
      throw e;
    }
  }

  /**
   * RevenueCat webhook događaj. Kupovina: INITIAL_PURCHASE / NON_RENEWING_PURCHASE; povrat: CANCELLATION / REFUND.
   * `app_user_id` (ili alias) je id igrača. Vraća šta je urađeno (za log i test).
   */
  async webhook(event: RcEvent): Promise<'granted' | 'refunded' | 'ignored'> {
    const playerId = [event.app_user_id, event.original_app_user_id, ...(event.aliases ?? [])].find((x): x is string => !!x && z.uuid().safeParse(x).success);
    const tx = event.transaction_id ?? event.original_transaction_id;
    if (!playerId || !tx) return 'ignored';
    if ((event.type === 'INITIAL_PURCHASE' || event.type === 'NON_RENEWING_PURCHASE') && event.product_id) {
      const paid: Paid = {
        store: event.store,
        sandbox: event.environment === 'SANDBOX',
        priceUsd: typeof event.price === 'number' ? event.price : undefined,
        price: typeof event.price_in_purchased_currency === 'number' ? event.price_in_purchased_currency : undefined,
        currency: event.currency,
        country: event.country_code,
      };
      return (await this.grant(playerId, event.product_id, tx, paid))?.granted ? 'granted' : 'ignored';
    }
    if (event.type === 'CANCELLATION' || event.type === 'REFUND') return (await this.refund(playerId, tx)) ? 'refunded' : 'ignored';
    return 'ignored';
  }

  /** "Vrati kupovine": pročitaj kupovine igrača iz RevenueCata i upiši one koje server još nema (propušten webhook). */
  async refresh(playerId: string): Promise<{ granted: number; wallet: Wallet; configured: boolean }> {
    if (!this.secretKey) return { granted: 0, wallet: await this.wallet(playerId), configured: false };
    const res = await fetch(`https://api.revenuecat.com/v1/subscribers/${encodeURIComponent(playerId)}`, {
      headers: { authorization: `Bearer ${this.secretKey}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`RevenueCat ${res.status}`);
    const body = (await res.json()) as { subscriber?: { non_subscriptions?: Record<string, { id?: string; store_transaction_id?: string; store?: string; is_sandbox?: boolean }[]> } };
    let granted = 0;
    for (const [productId, list] of Object.entries(body.subscriber?.non_subscriptions ?? {}))
      for (const t of list) {
        const id = t.store_transaction_id ?? t.id;
        if (id && (await this.grant(playerId, productId, id, { store: t.store?.toUpperCase(), sandbox: t.is_sandbox }))?.granted) granted++;
      }
    return { granted, wallet: await this.wallet(playerId), configured: true };
  }
}

export interface RcEvent {
  type: string;
  app_user_id?: string;
  original_app_user_id?: string;
  aliases?: string[];
  product_id?: string;
  transaction_id?: string;
  original_transaction_id?: string;
  /** cijena u USD (RevenueCat preračuna) i u valuti kupca */
  price?: number;
  price_in_purchased_currency?: number;
  currency?: string;
  store?: string;
  environment?: string;
  /** ISO alpha-2 zemlja kupca (zadnja poznata lokacija u RevenueCatu) */
  country_code?: string;
}

/** Plaćeno (iz webhooka); "Vrati kupovine" cijenu ne zna. */
export interface Paid {
  store?: string;
  sandbox?: boolean;
  priceUsd?: number;
  price?: number;
  currency?: string;
  /** PLAN A14.3: država kupca; bez nje država igrača */
  country?: string;
}

export async function iapRoutes(app: FastifyInstance, iap: IapService, tokens: TokenService, opts: { webhookAuth?: string; devRewards: boolean }) {
  const playerOf = async (h: string | undefined) => (await tokens.verifyAccess(h?.startsWith('Bearer ') ? h.slice(7) : null))?.sub ?? null;

  // RevenueCat šalje Authorization zaglavlje koje je podešeno u RevenueCatu (REVENUECAT_WEBHOOK_AUTH)
  app.post('/iap/webhook', async (req, reply) => {
    if (!opts.webhookAuth) return reply.code(404).send({ error: 'NOT_CONFIGURED' });
    if (req.headers.authorization !== opts.webhookAuth) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    const ev = (req.body as { event?: RcEvent } | null)?.event;
    if (!ev?.type) return reply.code(400).send({ error: 'BAD_REQUEST' });
    const done = await iap.webhook(ev);
    console.log(`[iap] ${ev.type} ${ev.product_id ?? ''} → ${done}`);
    return { ok: true, done };
  });

  app.get('/iap/status', async (req, reply) => {
    const id = await playerOf(req.headers.authorization);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    return { owned: await iap.owned(id), devPurchases: opts.devRewards };
  });

  app.post('/iap/refresh', async (req, reply) => {
    const id = await playerOf(req.headers.authorization);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    try {
      return await iap.refresh(id);
    } catch (e) {
      console.error('[iap] refresh', e);
      return reply.code(502).send({ error: 'STORE_UNAVAILABLE' });
    }
  });

  // razvoj: kupovina bez stora (proizvod iz kataloga), da se tok može probati prije podešavanja RevenueCata
  if (opts.devRewards) {
    app.post('/iap/dev-purchase', async (req, reply) => {
      const id = await playerOf(req.headers.authorization);
      if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
      const b = z.object({ productId: z.string().min(1).max(100) }).safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: 'BAD_REQUEST' });
      return (await iap.grant(id, b.data.productId, `dev:${randomUUID()}`)) ?? reply.code(404).send({ error: 'NOT_FOUND' });
    });
  }
}
