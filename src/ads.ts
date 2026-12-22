import { energyChange, giftEmpty, isThemeKey, type WalletBooster } from '@peakspin/rules-schema';
import type { FastifyInstance } from 'fastify';
import { createPublicKey, randomUUID, verify, type KeyObject } from 'node:crypto';
import { z } from 'zod';
import type { TokenService } from './auth/tokens';
import { Prisma, type Db } from './db';
import { boosterIncrement, currentRewardRules, hasTheme, themeTrialsOf, walletOf, type Wallet } from './rewards';

/**
 * Nagrađene reklame (PLAN A9.3). Nagradu upisuje samo server: AdMob poslije odgledane reklame pozove
 * `GET /ads/ssv` (server-side verification) sa potpisom; server provjeri potpis Googleovim javnim ključem,
 * dnevni limit i upiše nagradu u ledger. `transaction_id` je jedinstven, pa ponovljen poziv ne daje dvaput.
 *
 * Vrste (`custom_data`): `energy` (+`ads.energyAmount` ⚡), `hints` (+1 💡), `coins2x` (udvostruči coinse zadnje solo / kampanjske
 * partije u 15 min; jednom po partiji), `coins` (+`ads.coinsAmount` 🪙), `gift2x` (još jednom današnji dnevni poklon) i `theme:<id>` (proba teme
 * `ads.themeTrialHours` sati; dnevni limit važi za sve teme zajedno).
 */
export const AD_KINDS = ['energy', 'hints', 'coins2x', 'coins', 'gift2x', 'theme', 'boostTime', 'boostUndo', 'boostWild', 'boostHammer', 'boostShuffle'] as const;
/** reklama za booster (PLAN A10): +1 izabrani booster; sve tri vrste dijele `ads.boostersPerDay` */
const BOOST_AD: Partial<Record<AdKind, WalletBooster>> = { boostTime: 'addTime', boostUndo: 'undo', boostWild: 'wildToPile', boostHammer: 'hammer', boostShuffle: 'shuffle' };
export type AdKind = (typeof AD_KINDS)[number];
/** `custom_data` reklame: vrsta, a za probu teme i koja tema (`theme:night`). */
export function parseAdKind(raw: unknown): { kind: AdKind; theme?: string } | null {
  if (typeof raw !== 'string') return null;
  if (raw.startsWith('theme:')) return isThemeKey(raw.slice(6)) ? { kind: 'theme', theme: raw.slice(6) } : null;
  return raw !== 'theme' && (AD_KINDS as readonly string[]).includes(raw) ? { kind: raw as AdKind } : null;
}

type Tx = Prisma.TransactionClient;
const econ = () => currentRewardRules().economy;
const dayStart = (now = new Date()) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
/** izvori partija čiji se coinsi mogu udvostručiti */
const DOUBLE_SOURCES = ['solo', 'campaign', 'daily', 'offline'];
const DOUBLE_WINDOW_MS = 15 * 60_000;

export class AdError extends Error {
  constructor(readonly code: 'BAD_SIGNATURE' | 'DISABLED') {
    super(code);
  }
}

/** Javni ključevi AdMob SSV-a (keyId → ključ); keš 12 h, a nepoznat keyId ponovo učita. */
export type KeyProvider = (refresh: boolean) => Promise<Map<string, KeyObject>>;
export function admobKeys(url: string): KeyProvider {
  let cache: { at: number; keys: Map<string, KeyObject> } | null = null;
  return async (refresh) => {
    if (cache && !refresh && Date.now() - cache.at < 12 * 3600_000) return cache.keys;
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`AdMob ključevi: ${res.status}`);
    const body = (await res.json()) as { keys?: { keyId: number | string; pem: string }[] };
    const keys = new Map((body.keys ?? []).map((k) => [String(k.keyId), createPublicKey(k.pem)]));
    cache = { at: Date.now(), keys };
    return keys;
  };
}

/**
 * Provjera SSV poziva: poruka je query string do `&signature=` (bez njega), potpis je web-safe base64 DER ECDSA
 * (SHA-256), `key_id` je na kraju. Vraća parametre ili baca BAD_SIGNATURE.
 */
export async function verifySsv(rawQuery: string, keys: KeyProvider): Promise<URLSearchParams> {
  const at = rawQuery.indexOf('&signature=');
  if (at < 0) throw new AdError('BAD_SIGNATURE');
  const message = rawQuery.slice(0, at);
  const params = new URLSearchParams(rawQuery);
  const sig = params.get('signature');
  const keyId = params.get('key_id');
  if (!sig || !keyId) throw new AdError('BAD_SIGNATURE');
  let key = (await keys(false)).get(keyId);
  if (!key) key = (await keys(true)).get(keyId);
  if (!key) throw new AdError('BAD_SIGNATURE');
  const ok = verify('sha256', Buffer.from(message), { key, dsaEncoding: 'der' }, Buffer.from(sig, 'base64url'));
  if (!ok) throw new AdError('BAD_SIGNATURE');
  return params;
}

export interface AdStatus {
  enabled: boolean;
  noAds: boolean;
  /** preostalo danas po vrsti */
  remaining: Record<AdKind, number>;
}

export class AdService {
  constructor(private readonly db: Db) {}

  private limit(kind: AdKind) {
    const A = econ().ads;
    if (BOOST_AD[kind]) return A.boostersPerDay;
    if (kind === 'coins') return A.coinsPerDay;
    if (kind === 'gift2x') return A.giftDouble && econ().dailyGift.enabled ? 1 : 0;
    if (kind === 'theme') return A.themeTrialsPerDay;
    return kind === 'energy' ? A.energyPerDay : kind === 'hints' ? A.hintsPerDay : A.coinsDoublePerDay;
  }

  private async usedToday(tx: Tx | Db, playerId: string, kind: AdKind) {
    const since = dayStart();
    if (kind === 'coins2x') return tx.rewardLedger.count({ where: { playerId, source: 'ad-double', createdAt: { gte: since } } });
    if (kind === 'theme') return tx.rewardLedger.count({ where: { playerId, source: 'ad', reason: { startsWith: 'ad:theme:' }, createdAt: { gte: since } } });
    if (BOOST_AD[kind]) return tx.rewardLedger.count({ where: { playerId, source: 'ad', reason: { in: ['ad:boostTime', 'ad:boostUndo', 'ad:boostWild', 'ad:boostHammer', 'ad:boostShuffle'] }, createdAt: { gte: since } } });
    return tx.rewardLedger.count({ where: { playerId, source: 'ad', reason: `ad:${kind}`, createdAt: { gte: since } } });
  }

  async status(playerId: string): Promise<AdStatus> {
    const p = await this.db.player.findUnique({ where: { id: playerId }, select: { noAds: true } });
    const remaining = {} as Record<AdKind, number>;
    for (const k of AD_KINDS) remaining[k] = Math.max(0, this.limit(k) - (await this.usedToday(this.db, playerId, k)));
    return { enabled: econ().ads.enabled, noAds: p?.noAds ?? false, remaining };
  }

  /**
   * Nagrada za odgledanu reklamu. `granted = false` kad je limit potrošen, reklame isključene, nema partije za
   * udvostručiti ili je ista transakcija već upisana. Nepoznat igrač: null.
   */
  async grant(playerId: string, kind: AdKind, transactionId: string, theme?: string): Promise<{ granted: boolean; wallet: Wallet } | null> {
    const exists = await this.db.player.findUnique({ where: { id: playerId }, select: { id: true } });
    if (!exists) return null;
    let granted = false;
    if (econ().ads.enabled) {
      try {
        granted = await this.db.$transaction(async (tx) => {
          if ((await this.usedToday(tx, playerId, kind)) >= this.limit(kind)) return false;
          const p = await tx.player.findUniqueOrThrow({ where: { id: playerId } });
          if (kind === 'energy') {
            const c = energyChange(p.energy, p.energyAt.getTime(), Date.now(), econ().ads.energyAmount, econ());
            await tx.rewardLedger.create({ data: { playerId, source: 'ad', sourceId: transactionId, coins: 0, xp: 0, hints: 0, energy: c.applied, reason: 'ad:energy' } });
            await tx.player.update({ where: { id: playerId }, data: { energy: c.energy, energyAt: new Date(c.at) } });
            return true;
          }
          const boost = BOOST_AD[kind];
          if (boost) {
            await tx.rewardLedger.create({ data: { playerId, source: 'ad', sourceId: transactionId, coins: 0, xp: 0, hints: 0, energy: 0, boosters: { [boost]: 1 }, reason: `ad:${kind}` } });
            await tx.player.update({ where: { id: playerId }, data: boosterIncrement({ [boost]: 1 }) });
            return true;
          }
          if (kind === 'hints') {
            await tx.rewardLedger.create({ data: { playerId, source: 'ad', sourceId: transactionId, coins: 0, xp: 0, hints: 1, energy: 0, reason: 'ad:hints' } });
            await tx.player.update({ where: { id: playerId }, data: { hints: { increment: 1 } } });
            return true;
          }
          if (kind === 'coins') {
            const coins = econ().ads.coinsAmount;
            await tx.rewardLedger.create({ data: { playerId, source: 'ad', sourceId: transactionId, coins, xp: 0, hints: 0, energy: 0, reason: 'ad:coins' } });
            await tx.player.update({ where: { id: playerId }, data: { coins: { increment: coins } } });
            return true;
          }
          if (kind === 'theme') {
            // proba teme: samo tema koju igrač nema (ni kupljenu ni probu u toku)
            if (!theme || hasTheme(p, theme)) return false;
            await tx.rewardLedger.create({ data: { playerId, source: 'ad', sourceId: transactionId, coins: 0, xp: 0, hints: 0, energy: 0, reason: `ad:theme:${theme}` } });
            await tx.player.update({ where: { id: playerId }, data: { themeTrials: { ...themeTrialsOf(p.themeTrials), [theme]: Date.now() + econ().ads.themeTrialHours * 3_600_000 } } });
            return true;
          }
          if (kind === 'gift2x') {
            // još jednom poklon koji je danas preuzet (razlog u ledgeru nosi dan kalendara: "day3")
            const day = new Date().toISOString().slice(0, 10);
            const taken = await tx.rewardLedger.findUnique({ where: { playerId_source_sourceId: { playerId, source: 'daily-gift', sourceId: day } } });
            const gift = econ().dailyGift.days[Number(/day(\d)/.exec(taken?.reason ?? '')?.[1] ?? 0) - 1];
            if (!taken || !gift || giftEmpty(gift)) return false;
            const c = energyChange(p.energy, p.energyAt.getTime(), Date.now(), gift.energy, econ());
            await tx.rewardLedger.create({ data: { playerId, source: 'ad', sourceId: `gift2x:${day}`, coins: gift.coins, xp: 0, hints: gift.hints, energy: c.applied, boosters: gift.boosters, reason: 'ad:gift2x' } });
            await tx.player.update({ where: { id: playerId }, data: { coins: { increment: gift.coins }, hints: { increment: gift.hints }, energy: c.energy, energyAt: new Date(c.at), ...boosterIncrement(gift.boosters) } });
            return true;
          }
          // coins2x: zadnja nagrađena partija (coinsi > 0) u 15 min; jednom po partiji (sourceId = id te nagrade)
          const game = await tx.rewardLedger.findFirst({
            where: { playerId, source: { in: DOUBLE_SOURCES }, coins: { gt: 0 }, createdAt: { gte: new Date(Date.now() - DOUBLE_WINDOW_MS) } },
            orderBy: { createdAt: 'desc' },
          });
          if (!game) return false;
          await tx.rewardLedger.create({ data: { playerId, source: 'ad-double', sourceId: game.id, coins: game.coins, xp: 0, hints: 0, energy: 0, reason: `ad:coins2x:${transactionId}` } });
          await tx.player.update({ where: { id: playerId }, data: { coins: { increment: game.coins } } });
          return true;
        });
      } catch (e) {
        if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
      }
    }
    return { granted, wallet: walletOf(await this.db.player.findUniqueOrThrow({ where: { id: playerId } })) };
  }
}

export async function adRoutes(app: FastifyInstance, ads: AdService, tokens: TokenService, opts: { keys: KeyProvider; devRewards: boolean }) {
  const playerOf = async (h: string | undefined) => (await tokens.verifyAccess(h?.startsWith('Bearer ') ? h.slice(7) : null))?.sub ?? null;

  // AdMob SSV (javno; potpis je dokaz). Odgovor 200 i kad nagrade nema (limit), da AdMob ne ponavlja poziv.
  app.get('/ads/ssv', async (req, reply) => {
    const raw = req.url.includes('?') ? req.url.slice(req.url.indexOf('?') + 1) : '';
    let params: URLSearchParams;
    try {
      params = await verifySsv(raw, opts.keys);
    } catch (e) {
      if (e instanceof AdError) return reply.code(400).send({ error: e.code });
      console.error('[ads] ssv', e);
      return reply.code(503).send({ error: 'KEYS_UNAVAILABLE' });
    }
    const user = z.uuid().safeParse(params.get('user_id'));
    const kind = parseAdKind(params.get('custom_data'));
    const tx = params.get('transaction_id');
    if (!user.success || !kind || !tx) return { ok: true, granted: false };
    const r = await ads.grant(user.data, kind.kind, `admob:${tx}`, kind.theme);
    return { ok: true, granted: r?.granted ?? false };
  });

  app.get('/ads/status', async (req, reply) => {
    const id = await playerOf(req.headers.authorization);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    return ads.status(id);
  });

  // razvoj: test reklame nemaju SSV prema našem serveru, pa aplikacija sama javi odgledanu reklamu
  if (opts.devRewards) {
    app.post('/ads/dev-reward', async (req, reply) => {
      const id = await playerOf(req.headers.authorization);
      if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
      const b = parseAdKind((req.body as { kind?: unknown } | null)?.kind);
      if (!b) return reply.code(400).send({ error: 'BAD_REQUEST' });
      return (await ads.grant(id, b.kind, `dev:${randomUUID()}`, b.theme)) ?? reply.code(404).send({ error: 'NOT_FOUND' });
    });
  }
}
