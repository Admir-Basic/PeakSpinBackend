import { CampaignGameSchema, peaksBoard, type CampaignGame, type PeaksVariant } from '@peakspin/rules-schema';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { TokenService } from './auth/tokens';
import { displayName } from './auth/tokens';
import { RateLimiter } from './contact';
import type { ContentStore } from './content';
import type { AdmobReportService } from './admob-report';
import { Prisma, table, type Db } from './db';
import { normCountry, type GeoLookup } from './geo';
import { walletOf } from './rewards';

/**
 * Statistika za dashboard: aktivnost igrača po danu (ulasci, platforma), odigrane partije po igri i načinu,
 * posjete web stranice (bez kolačića, IP se ne čuva). Admin API: pregled (`/admin/stats/overview`), lista
 * igrača i jedan igrač (`/admin/stats/players`).
 */

export const PLATFORMS = ['android', 'ios'] as const;
export type PlayMode = 'solo' | 'offline' | 'campaign' | 'daily' | 'race' | 'tournament';

/** YYYY-MM-DD u UTC */
export const dayOf = (d: Date) => d.toISOString().slice(0, 10);
const daysAgo = (now: Date, n: number) => dayOf(new Date(now.getTime() - n * 86_400_000));

/** Rang lista / način partije: Peaks po načinu (peaks, peaks-golf, ...), Mahjong kampanja = peaks-mahjong. */
export const playGame = (game: string, variant?: string | null) => {
  if (game === 'mahjong') return 'peaks-mahjong';
  if (game === 'peaks' && variant && variant !== 'classic') return peaksBoard(variant as PeaksVariant);
  return game;
};

/** Pobjeda u partiji: pređeno / riješeno / cilj / pobjeda u utrci; Spin Yamb solo nema pobjede (null). */
export const wonOf = (f: { cleared?: boolean; solved?: boolean; targetReached?: boolean; raceWin?: boolean; ludoWin?: boolean; fiveWin?: boolean; tictacWin?: boolean }) => f.cleared ?? f.solved ?? f.targetReached ?? f.raceWin ?? f.ludoWin ?? f.fiveWin ?? f.tictacWin ?? null;

const BOT_UA = /bot|crawl|spider|slurp|preview|monitor|headless|lighthouse|curl|wget|python/i;

export class ActivityService {
  private cleanedDay = '';

  constructor(
    private readonly db: Db,
    /** tajna za dnevni otisak web posjetioca (nikad se ne šalje van) */
    private readonly secret: string,
  ) {}

  /**
   * Aplikacija se javila: start / povratak u prvi plan (`open`) ili puls dok je otvorena. `country` (PLAN A14.1) je
   * država iz IP adrese ili regije telefona (ruta je odredi); null = ostaje zadnja poznata.
   */
  async hello(playerId: string, h: { platform?: string; appVersion?: string; open?: boolean }, country: string | null = null, now = new Date()) {
    const platform = h.platform && (PLATFORMS as readonly string[]).includes(h.platform) ? h.platform : undefined;
    const appVersion = h.appVersion?.slice(0, 20);
    const p = await this.db.player
      .update({ where: { id: playerId }, data: { lastSeenAt: now, ...(platform ? { platform } : {}), ...(appVersion ? { appVersion } : {}), ...(country ? { country } : {}) } })
      .catch(() => null);
    if (!p) return false;
    await this.touch(playerId, now, h.open ? 1 : 0, platform ?? p.platform ?? undefined, country ?? p.country ?? undefined);
    return true;
  }

  private touch(playerId: string, now: Date, opens: number, platform?: string, country?: string) {
    const day = dayOf(now);
    return this.db.playerDay.upsert({
      where: { playerId_day: { playerId, day } },
      create: { playerId, day, opens, platform, country, firstAt: now, lastAt: now },
      update: { opens: { increment: opens }, lastAt: now, ...(platform ? { platform } : {}), ...(country ? { country } : {}) },
    });
  }

  /**
   * PLAN A14.2: zarada jednog prikaza reklame (AdMob "paid" događaj iz aplikacije), sabrano po igraču, danu, vrsti i
   * valuti. Procjena za statistiku; nagrade za reklame idu samo preko SSV.
   */
  async adPaid(playerId: string, e: { format: AdFormat; currency: string; micros: number }, now = new Date()) {
    const day = dayOf(now);
    await this.db.adRevenueDay.upsert({
      where: { playerId_day_format_currency: { playerId, day, format: e.format, currency: e.currency } },
      create: { playerId, day, format: e.format, currency: e.currency, micros: BigInt(e.micros), impressions: 1 },
      update: { micros: { increment: BigInt(e.micros) }, impressions: { increment: 1 } },
    });
  }

  /** Aplikacija je prikazala međureklamu (nagrađene broji server sam, iz SSV). */
  async adShown(playerId: string, n = 1, now = new Date()) {
    const day = dayOf(now);
    await this.db.playerDay.upsert({
      where: { playerId_day: { playerId, day } },
      create: { playerId, day, interstitials: n, firstAt: now, lastAt: now },
      update: { interstitials: { increment: n }, lastAt: now },
    });
  }

  /**
   * Novac i reklame od `since`: nagrađene reklame po vrsti, međureklame, kupovine za coinse po stavci, kupovine u storu
   * po proizvodu (USD bruto, bez sandboxa i testa; povrati posebno). `playerId` = samo taj igrač.
   */
  async money(sinceAt: Date, playerId?: string) {
    const db = this.db;
    const T = (n: string) => table(db, n);
    const P = playerId ? Prisma.sql`AND "playerId" = ${playerId}::uuid` : Prisma.empty;
    const since = dayOf(sinceAt);
    const ads = await db.$queryRaw<{ kind: string; n: number; players: number }[]>`
      SELECT CASE WHEN source = 'ad-double' THEN 'coins2x' ELSE replace(reason, 'ad:', '') END AS kind, count(*)::int AS n, count(DISTINCT "playerId")::int AS players
      FROM ${T('RewardLedger')} WHERE source IN ('ad', 'ad-double') AND "createdAt" >= ${sinceAt} ${P} GROUP BY 1`;
    const inter = await db.$queryRaw<{ n: number; players: number }[]>`
      SELECT coalesce(sum(interstitials), 0)::int AS n, count(DISTINCT "playerId") FILTER (WHERE interstitials > 0)::int AS players FROM ${T('PlayerDay')} WHERE day >= ${since} ${P}`;
    const shop = await db.$queryRaw<{ item: string; n: number; coins: number }[]>`
      SELECT replace(reason, 'shop:', '') AS item, count(*)::int AS n, (-sum(coins))::int AS coins FROM ${T('RewardLedger')} WHERE source = 'shop' AND "createdAt" >= ${sinceAt} ${P} GROUP BY 1 ORDER BY 2 DESC`;
    const iap = await db.$queryRaw<{ product: string; n: number; usd: number; refunds: number; refundedUsd: number; test: number }[]>`
      SELECT "productKey" AS product,
        count(*) FILTER (WHERE NOT sandbox AND store <> 'test')::int AS n,
        coalesce(sum("priceUsd") FILTER (WHERE NOT sandbox AND store <> 'test' AND "refundedAt" IS NULL), 0)::float AS usd,
        count(*) FILTER (WHERE "refundedAt" IS NOT NULL)::int AS refunds,
        coalesce(sum("priceUsd") FILTER (WHERE "refundedAt" IS NOT NULL AND NOT sandbox), 0)::float AS "refundedUsd",
        count(*) FILTER (WHERE sandbox OR store = 'test')::int AS test
      FROM ${T('Purchase')} WHERE at >= ${sinceAt} ${P} GROUP BY 1 ORDER BY 3 DESC, 2 DESC`;
    const payers = await db.$queryRaw<{ n: number }[]>`
      SELECT count(DISTINCT "playerId")::int AS n FROM ${T('Purchase')} WHERE at >= ${sinceAt} AND NOT sandbox AND store <> 'test' AND "refundedAt" IS NULL ${P}`;
    // PLAN A14.2: zarada po prikazu (procjena iz aplikacije) i službeni AdMob izvještaj (samo ukupno, nije po igraču)
    const est = await db.$queryRaw<{ format: string; currency: string; micros: number; impressions: number; players: number }[]>`
      SELECT format, currency, coalesce(sum(micros), 0)::float AS micros, coalesce(sum(impressions), 0)::int AS impressions, count(DISTINCT "playerId")::int AS players
      FROM ${T('AdRevenueDay')} WHERE day >= ${since} ${P} GROUP BY format, currency`;
    const rep = playerId
      ? []
      : await db.$queryRaw<{ format: string; currency: string; micros: number; impressions: number; requests: number; matched: number; clicks: number }[]>`
      SELECT format, currency, coalesce(sum("earningsMicros"), 0)::float AS micros, coalesce(sum(impressions), 0)::int AS impressions,
        coalesce(sum(requests), 0)::int AS requests, coalesce(sum(matched), 0)::int AS matched, coalesce(sum(clicks), 0)::int AS clicks
      FROM ${T('AdmobReportDay')} WHERE day >= ${since} GROUP BY format, currency`;
    const sum = <R,>(rows: R[], f: (r: R) => number) => rows.reduce((n, r) => n + f(r), 0);
    const round = (x: number) => Math.round(x * 100) / 100;
    return {
      ads: {
        rewarded: Object.fromEntries(ads.map((a) => [a.kind, a.n])) as Record<string, number>,
        rewardedTotal: sum(ads, (a) => a.n),
        rewardedPlayers: Math.max(0, ...ads.map((a) => a.players)),
        interstitials: inter[0]?.n ?? 0,
        interstitialPlayers: inter[0]?.players ?? 0,
        revenue: adRevenueSummary(est),
        admob: playerId ? null : admobSummary(rep),
      },
      shop: { items: shop, purchases: sum(shop, (r) => r.n), coins: sum(shop, (r) => r.coins) },
      iap: {
        products: iap.map((r) => ({ ...r, usd: round(r.usd), refundedUsd: round(r.refundedUsd) })),
        purchases: sum(iap, (r) => r.n),
        usd: round(sum(iap, (r) => r.usd)),
        refunds: sum(iap, (r) => r.refunds),
        refundedUsd: round(sum(iap, (r) => r.refundedUsd)),
        test: sum(iap, (r) => r.test),
        payers: payers[0]?.n ?? 0,
      },
    };
  }

  /** Prodavnica: otvaranja i pritisci dugmadi (aplikacija šalje u paketu). */
  async shopEvents(playerId: string, events: { key: string; n: number }[], now = new Date()) {
    const day = dayOf(now);
    for (const e of events)
      await this.db.shopEvent.upsert({ where: { playerId_day_key: { playerId, day, key: e.key } }, create: { playerId, day, key: e.key, n: e.n }, update: { n: { increment: e.n } } });
  }

  /**
   * Prodavnica od `since`: otkud se otvara i koliko je puta pritisnuto koje dugme (i koliko igrača), uz broj završenih
   * kupovina te stavke (coinsi, store, reklama), pa se vidi šta ljude zanima i koliko pritisaka završi kupovinom.
   */
  async shopFunnel(sinceAt: Date, money: Awaited<ReturnType<ActivityService['money']>>, playerId?: string) {
    const T = (n: string) => table(this.db, n);
    const P = playerId ? Prisma.sql`AND "playerId" = ${playerId}::uuid` : Prisma.empty;
    const rows = await this.db.$queryRaw<{ key: string; n: number; players: number }[]>`
      SELECT key, sum(n)::int AS n, count(DISTINCT "playerId")::int AS players FROM ${T('ShopEvent')} WHERE day >= ${dayOf(sinceAt)} ${P} GROUP BY key ORDER BY 2 DESC`;
    const done = (key: string) => {
      const [, kind, item] = key.split(':');
      if (kind === 'coins') return money.shop.items.find((r) => r.item === item)?.n ?? 0;
      if (kind === 'store') {
        const r = money.iap.products.find((x) => x.product === item);
        return r ? r.n + r.test : 0;
      }
      if (kind === 'ad') return money.ads.rewarded[item ?? ''] ?? 0;
      return null;
    };
    return {
      opens: rows.filter((r) => r.key.startsWith('open:')).map((r) => ({ from: r.key.slice(5), n: r.n, players: r.players })),
      taps: rows.filter((r) => r.key.startsWith('tap:')).map((r) => ({ key: r.key.slice(4), n: r.n, players: r.players, done: done(r.key) })),
    };
  }

  /** Server je odigrao partiju. `ref` = otisak (isti rezultat poslan ponovo ne broji se dvaput). Greška se samo zapiše. */
  async played(playerId: string, p: { game: string; mode: PlayMode; won?: boolean | null; score: number; ref: string }, now = new Date()) {
    try {
      await this.db.gamePlay.createMany({ data: [{ playerId, game: p.game, mode: p.mode, won: p.won ?? null, score: Math.trunc(p.score) || 0, ref: p.ref.slice(0, 200), at: now }], skipDuplicates: true });
      await this.touch(playerId, now, 0);
    } catch (e) {
      console.error('[activity] partija nije upisana', e);
    }
  }

  /** Posjeta web stranice. Bez kolačića: jedinstveni posjetilac = otisak (dnevna tajna + IP + user agent). */
  async webHit(h: { path: string; ref?: string; host?: string }, ip: string, ua: string, now = new Date()) {
    if (!ua || BOT_UA.test(ua)) return false;
    const path = normalizePath(h.path);
    if (!path) return false;
    const day = dayOf(now);
    const hash = createHash('sha256').update(`${this.secret}|${day}|${ip}|${ua}`).digest('base64url').slice(0, 32);
    let refHost = 'direct';
    try {
      if (h.ref) refHost = new URL(h.ref).hostname.replace(/^www\./, '').slice(0, 80) || 'direct';
    } catch {
      refHost = 'direct';
    }
    const internal = !!h.host && refHost === h.host.replace(/^www\./, '');

    // atomično (dvije posjete istog posjetioca u istom trenutku): novi otisak = novi posjetilac, novi put u nizu = nov na stranici
    const db = this.db;
    const newVisitor = (await db.webVisitor.createMany({ data: [{ day, hash, paths: [path] }], skipDuplicates: true })).count === 1;
    const newOnPath =
      newVisitor ||
      (await db.$executeRaw`UPDATE ${table(db, 'WebVisitor')} SET paths = array_append(paths, ${path}) WHERE day = ${day} AND hash = ${hash} AND NOT (${path} = ANY(paths)) AND cardinality(paths) < 100`) === 1;
    // '*' = cijela stranica (svi pregledi, jedinstveni posjetioci tog dana)
    for (const [p, unique] of [
      ['*', newVisitor],
      [path, newOnPath],
    ] as const)
      await db.webDay.upsert({ where: { day_path: { day, path: p } }, create: { day, path: p, views: 1, visitors: unique ? 1 : 0 }, update: { views: { increment: 1 }, ...(unique ? { visitors: { increment: 1 } } : {}) } });
    // referer se broji samo za ulaz na stranicu (ne za klik unutar nje)
    if (!internal) await db.webReferrer.upsert({ where: { day_host: { day, host: refHost } }, create: { day, host: refHost, views: 1 }, update: { views: { increment: 1 } } });
    // otisci starijih dana ne trebaju (jedinstveni se broje po danu)
    if (this.cleanedDay !== day) {
      this.cleanedDay = day;
      await this.db.webVisitor.deleteMany({ where: { day: { lt: daysAgo(now, 1) } } });
    }
    return true;
  }

  // ─────────────────────────── admin ───────────────────────────

  async overview(days: number, live: { rooms: number; players: number }, now = new Date()) {
    const db = this.db;
    const since = daysAgo(now, days - 1);
    const sinceAt = new Date(`${since}T00:00:00.000Z`);
    const today = dayOf(now);
    const T = (n: string) => table(db, n);

    const [total, registered, newInPeriod, newToday, activeNow, platformRows] = await Promise.all([
      db.player.count(),
      db.player.count({ where: { identities: { some: {} } } }),
      db.player.count({ where: { createdAt: { gte: sinceAt } } }),
      db.player.count({ where: { createdAt: { gte: new Date(`${today}T00:00:00.000Z`) } } }),
      db.player.count({ where: { lastSeenAt: { gte: new Date(now.getTime() - 5 * 60_000) } } }),
      db.player.groupBy({ by: ['platform'], _count: { _all: true } }),
    ]);
    const distinct = async (from: string) => (await db.$queryRaw<{ n: number }[]>`SELECT count(DISTINCT "playerId")::int AS n FROM ${T('PlayerDay')} WHERE day >= ${from}`)[0]?.n ?? 0;
    const [dau, wau, mau, activePeriod] = await Promise.all([distinct(today), distinct(daysAgo(now, 6)), distinct(daysAgo(now, 29)), distinct(since)]);

    // platforme aktivnih u periodu (zadnja poznata platforma tog igrača)
    const activePlatforms = await db.$queryRaw<{ platform: string | null; n: number }[]>`
      SELECT p.platform, count(*)::int AS n FROM ${T('Player')} p
      WHERE EXISTS (SELECT 1 FROM ${T('PlayerDay')} d WHERE d."playerId" = p.id AND d.day >= ${since})
      GROUP BY p.platform`;

    const activity = await db.$queryRaw<{ day: string; players: number; opens: number }[]>`
      SELECT day, count(*)::int AS players, coalesce(sum(opens), 0)::int AS opens FROM ${T('PlayerDay')} WHERE day >= ${since} GROUP BY day`;
    const created = await db.$queryRaw<{ day: string; n: number }[]>`
      SELECT to_char("createdAt", 'YYYY-MM-DD') AS day, count(*)::int AS n FROM ${T('Player')} WHERE "createdAt" >= ${sinceAt} GROUP BY 1`;
    const gamesByDay = await db.$queryRaw<{ day: string; n: number }[]>`
      SELECT to_char(at, 'YYYY-MM-DD') AS day, count(*)::int AS n FROM ${T('GamePlay')} WHERE at >= ${sinceAt} GROUP BY 1`;
    const webDays = await db.webDay.findMany({ where: { day: { gte: since }, path: '*' } });
    const revenueByDay = await db.$queryRaw<{ day: string; usd: number; n: number }[]>`
      SELECT to_char(at, 'YYYY-MM-DD') AS day, coalesce(sum("priceUsd") FILTER (WHERE "refundedAt" IS NULL), 0)::float AS usd, count(*)::int AS n
      FROM ${T('Purchase')} WHERE at >= ${sinceAt} AND NOT sandbox AND store <> 'test' GROUP BY 1`;
    const adsByDay = await db.$queryRaw<{ day: string; n: number }[]>`
      SELECT to_char("createdAt", 'YYYY-MM-DD') AS day, count(*)::int AS n FROM ${T('RewardLedger')} WHERE source IN ('ad', 'ad-double') AND "createdAt" >= ${sinceAt} GROUP BY 1`;
    const interByDay = await db.$queryRaw<{ day: string; n: number }[]>`
      SELECT day, sum(interstitials)::int AS n FROM ${T('PlayerDay')} WHERE day >= ${since} GROUP BY day`;
    const adCurrency = await this.adCurrency(since);
    const adRevByDay = await db.$queryRaw<{ day: string; micros: number }[]>`
      SELECT day, coalesce(sum(micros), 0)::float AS micros FROM ${T('AdRevenueDay')} WHERE day >= ${since} AND currency = ${adCurrency} GROUP BY day`;
    const admobByDay = await db.$queryRaw<{ day: string; micros: number }[]>`
      SELECT day, coalesce(sum("earningsMicros"), 0)::float AS micros FROM ${T('AdmobReportDay')} WHERE day >= ${since} AND currency = ${adCurrency} GROUP BY day`;

    const series = Array.from({ length: days }, (_, i) => {
      const day = daysAgo(now, days - 1 - i);
      const a = activity.find((r) => r.day === day);
      const w = webDays.find((r) => r.day === day);
      return { day, players: a?.players ?? 0, opens: a?.opens ?? 0, newPlayers: created.find((r) => r.day === day)?.n ?? 0, games: gamesByDay.find((r) => r.day === day)?.n ?? 0, webViews: w?.views ?? 0,
        webVisitors: w?.visitors ?? 0,
        revenueUsd: revenueByDay.find((r) => r.day === day)?.usd ?? 0,
        purchases: revenueByDay.find((r) => r.day === day)?.n ?? 0,
        rewardedAds: adsByDay.find((r) => r.day === day)?.n ?? 0,
        interstitials: interByDay.find((r) => r.day === day)?.n ?? 0,
        adEarnings: money2((adRevByDay.find((r) => r.day === day)?.micros ?? 0) / 1e6),
        admobEarnings: admobByDay.some((r) => r.day === day) ? money2((admobByDay.find((r) => r.day === day)?.micros ?? 0) / 1e6) : null,
      };
    });

    const money = await this.money(sinceAt);
    const games = await db.$queryRaw<{ game: string; mode: string; plays: number; players: number; wins: number }[]>`
      SELECT game, mode, count(*)::int AS plays, count(DISTINCT "playerId")::int AS players, count(*) FILTER (WHERE won)::int AS wins
      FROM ${T('GamePlay')} WHERE at >= ${sinceAt} GROUP BY game, mode`;
    const gamePlayers = await db.$queryRaw<{ game: string; players: number }[]>`
      SELECT game, count(DISTINCT "playerId")::int AS players FROM ${T('GamePlay')} WHERE at >= ${sinceAt} GROUP BY game`;
    const hours = await db.$queryRaw<{ h: number; n: number }[]>`
      SELECT extract(hour FROM at)::int AS h, count(*)::int AS n FROM ${T('GamePlay')} WHERE at >= ${sinceAt} GROUP BY 1`;

    const top = await db.$queryRaw<{ id: string; guestNumber: number; nickname: string | null; platform: string | null; lastSeenAt: Date; days: number; opens: number; games: number }[]>`
      SELECT p.id, p."guestNumber", p.nickname, p.platform, p."lastSeenAt", d.days, d.opens,
        (SELECT count(*)::int FROM ${T('GamePlay')} g WHERE g."playerId" = p.id AND g.at >= ${sinceAt}) AS games
      FROM (SELECT "playerId", count(*)::int AS days, coalesce(sum(opens), 0)::int AS opens FROM ${T('PlayerDay')} WHERE day >= ${since} GROUP BY "playerId") d
      JOIN ${T('Player')} p ON p.id = d."playerId"
      ORDER BY d.days DESC, d.opens DESC, p."lastSeenAt" DESC LIMIT 10`;

    const pages = await db.$queryRaw<{ path: string; views: number; visitors: number }[]>`
      SELECT path, sum(views)::int AS views, sum(visitors)::int AS visitors FROM ${T('WebDay')} WHERE day >= ${since} AND path <> '*' GROUP BY path ORDER BY 2 DESC LIMIT 10`;
    const referrers = await db.$queryRaw<{ host: string; views: number }[]>`
      SELECT host, sum(views)::int AS views FROM ${T('WebReferrer')} WHERE day >= ${since} GROUP BY host ORDER BY 2 DESC LIMIT 10`;

    const count = (rows: { platform: string | null; n?: number; _count?: { _all: number } }[], p: string | null) =>
      rows.filter((r) => (p === null ? !r.platform || !(PLATFORMS as readonly string[]).includes(r.platform) : r.platform === p)).reduce((n, r) => n + (r.n ?? r._count?._all ?? 0), 0);

    return {
      days,
      players: { total, registered, guests: total - registered, newInPeriod, newToday },
      active: { now: activeNow, today: dau, week: wau, month: mau, period: activePeriod, inRooms: live.players, rooms: live.rooms },
      platforms: {
        all: { android: count(platformRows, 'android'), ios: count(platformRows, 'ios'), unknown: count(platformRows, null) },
        active: { android: count(activePlatforms, 'android'), ios: count(activePlatforms, 'ios'), unknown: count(activePlatforms, null) },
      },
      series,
      games: gamePlayers
        .map((g) => {
          const rows = games.filter((r) => r.game === g.game);
          return { game: g.game, players: g.players, plays: rows.reduce((n, r) => n + r.plays, 0), wins: rows.reduce((n, r) => n + r.wins, 0), modes: Object.fromEntries(rows.map((r) => [r.mode, r.plays])) };
        })
        .sort((a, b) => b.plays - a.plays),
      hoursUtc: Array.from({ length: 24 }, (_, h) => hours.find((r) => r.h === h)?.n ?? 0),
      topPlayers: top.map((p) => ({ id: p.id, name: displayName(p), platform: p.platform, lastSeenAt: p.lastSeenAt.toISOString(), days: p.days, opens: p.opens, games: p.games })),
      web: { views: series.reduce((n, d) => n + d.webViews, 0), visitors: series.reduce((n, d) => n + d.webVisitors, 0), pages, referrers },
      money,
      shop: await this.shopFunnel(sinceAt, money),
      adCurrency,
      countries: await this.countryTop(since),
    };
  }

  /** Valuta zarade od reklama (AdMob nalog ima jednu; ako ih ima više, ona sa najviše prikaza). */
  private async adCurrency(since: string) {
    const T = (n: string) => table(this.db, n);
    const r = await this.db.$queryRaw<{ currency: string }[]>`
      SELECT currency FROM (
        SELECT currency, sum(impressions) AS n FROM ${T('AdmobReportDay')} WHERE day >= ${since} GROUP BY currency
        UNION ALL SELECT currency, sum(impressions) AS n FROM ${T('AdRevenueDay')} WHERE day >= ${since} GROUP BY currency
      ) x GROUP BY currency ORDER BY sum(n) DESC LIMIT 1`;
    return r[0]?.currency ?? 'USD';
  }

  /** Pregled: 5 država sa najviše aktivnih u periodu (cijela tabela je na stranici Države). */
  private async countryTop(since: string) {
    const T = (n: string) => table(this.db, n);
    const rows = await this.db.$queryRaw<{ country: string | null; n: number }[]>`
      SELECT coalesce(d.country, p.country) AS country, count(DISTINCT d."playerId")::int AS n
      FROM ${T('PlayerDay')} d JOIN ${T('Player')} p ON p.id = d."playerId" WHERE d.day >= ${since} GROUP BY 1 ORDER BY 2 DESC`;
    return { top: rows.filter((r) => r.country).slice(0, 5).map((r) => ({ country: r.country!, active: r.n })), count: rows.filter((r) => r.country).length, unknown: rows.find((r) => !r.country)?.n ?? 0 };
  }

  /**
   * PLAN A14.4: sve po državi za mapu u dashboardu. Država aktivnosti je država tog dana (`PlayerDay.country`, inače
   * zadnja poznata igrača); igrači, neaktivni i novi po zadnjoj poznatoj državi; kupovine po državi kupca.
   * `country: null` = nepoznata država (stari zapisi, lokalna mreža).
   */
  async countries(days: number, now = new Date()) {
    const db = this.db;
    const T = (n: string) => table(db, n);
    const today = dayOf(now);
    const since = daysAgo(now, days - 1);
    const sinceAt = new Date(`${since}T00:00:00.000Z`);
    const monthAgo = new Date(now.getTime() - 30 * 86_400_000);
    const adCurrency = await this.adCurrency(since);
    const players = await db.$queryRaw<{ country: string | null; total: number; inactive: number; newPlayers: number; registered: number }[]>`
      SELECT p.country, count(*)::int AS total, count(*) FILTER (WHERE p."lastSeenAt" < ${monthAgo})::int AS inactive,
        count(*) FILTER (WHERE p."createdAt" >= ${sinceAt})::int AS "newPlayers",
        count(*) FILTER (WHERE EXISTS (SELECT 1 FROM ${T('Identity')} i WHERE i."playerId" = p.id))::int AS registered
      FROM ${T('Player')} p GROUP BY p.country`;
    const active = await db.$queryRaw<{ country: string | null; today: number; week: number; month: number; period: number; opens: number }[]>`
      SELECT coalesce(d.country, p.country) AS country,
        count(DISTINCT d."playerId") FILTER (WHERE d.day = ${today})::int AS today,
        count(DISTINCT d."playerId") FILTER (WHERE d.day >= ${daysAgo(now, 6)})::int AS week,
        count(DISTINCT d."playerId") FILTER (WHERE d.day >= ${daysAgo(now, 29)})::int AS month,
        count(DISTINCT d."playerId") FILTER (WHERE d.day >= ${since})::int AS period,
        coalesce(sum(d.opens) FILTER (WHERE d.day >= ${since}), 0)::int AS opens
      FROM ${T('PlayerDay')} d JOIN ${T('Player')} p ON p.id = d."playerId"
      WHERE d.day >= ${daysAgo(now, Math.max(days, 30) - 1)} GROUP BY 1`;
    const games = await db.$queryRaw<{ country: string | null; n: number }[]>`
      SELECT coalesce(d.country, p.country) AS country, count(*)::int AS n
      FROM ${T('GamePlay')} g JOIN ${T('Player')} p ON p.id = g."playerId"
      LEFT JOIN ${T('PlayerDay')} d ON d."playerId" = g."playerId" AND d.day = to_char(g.at, 'YYYY-MM-DD')
      WHERE g.at >= ${sinceAt} GROUP BY 1`;
    const iap = await db.$queryRaw<{ country: string | null; usd: number; n: number; payers: number }[]>`
      SELECT coalesce(u.country, p.country) AS country, coalesce(sum(u."priceUsd"), 0)::float AS usd, count(*)::int AS n, count(DISTINCT u."playerId")::int AS payers
      FROM ${T('Purchase')} u JOIN ${T('Player')} p ON p.id = u."playerId"
      WHERE u.at >= ${sinceAt} AND NOT u.sandbox AND u.store <> 'test' AND u."refundedAt" IS NULL GROUP BY 1`;
    const ads = await db.$queryRaw<{ country: string | null; micros: number; impressions: number }[]>`
      SELECT coalesce(d.country, p.country) AS country, coalesce(sum(a.micros), 0)::float AS micros, coalesce(sum(a.impressions), 0)::int AS impressions
      FROM ${T('AdRevenueDay')} a JOIN ${T('Player')} p ON p.id = a."playerId"
      LEFT JOIN ${T('PlayerDay')} d ON d."playerId" = a."playerId" AND d.day = a.day
      WHERE a.day >= ${since} AND a.currency = ${adCurrency} GROUP BY 1`;
    const admob = await db.$queryRaw<{ country: string; micros: number; impressions: number }[]>`
      SELECT country, coalesce(sum("earningsMicros"), 0)::float AS micros, coalesce(sum(impressions), 0)::int AS impressions
      FROM ${T('AdmobReportDay')} WHERE day >= ${since} AND currency = ${adCurrency} GROUP BY country`;

    const keys = new Set<string | null>([...players, ...active, ...games, ...iap, ...ads].map((r) => r.country));
    for (const r of admob) keys.add(r.country || null);
    const by = <R extends { country: string | null }>(rows: R[], c: string | null) => rows.find((r) => (r.country || null) === c);
    const rows = [...keys].map((c) => {
      const pl = by(players, c);
      const ac = by(active, c);
      const ad = by(ads, c);
      const am = admob.find((r) => (r.country || null) === c);
      const ip = by(iap, c);
      return {
        country: c,
        players: pl?.total ?? 0,
        registered: pl?.registered ?? 0,
        inactive: pl?.inactive ?? 0,
        newPlayers: pl?.newPlayers ?? 0,
        activeToday: ac?.today ?? 0,
        activeWeek: ac?.week ?? 0,
        activeMonth: ac?.month ?? 0,
        activePeriod: ac?.period ?? 0,
        opens: ac?.opens ?? 0,
        games: by(games, c)?.n ?? 0,
        iapUsd: money2(ip?.usd ?? 0),
        purchases: ip?.n ?? 0,
        payers: ip?.payers ?? 0,
        // reklame na 4 decimale: jedan prikaz je djelić centa, pa zaokruživanje po državi ne smije pojesti zbir
        adEarnings: money4((ad?.micros ?? 0) / 1e6),
        adImpressions: ad?.impressions ?? 0,
        admobEarnings: am ? money4(am.micros / 1e6) : null,
        admobImpressions: am?.impressions ?? null,
      };
    });
    rows.sort((a, b) => b.activePeriod - a.activePeriod || b.players - a.players);
    return { days, adCurrency, hasAdmob: admob.length > 0, countries: rows };
  }

  async players(q: { search?: string; sort?: string; page?: number; platform?: string; country?: string }, now = new Date()) {
    const db = this.db;
    const T = (n: string) => table(db, n);
    const since = daysAgo(now, 29);
    const sinceAt = new Date(`${since}T00:00:00.000Z`);
    const s = (q.search ?? '').trim();
    const num = /^(guest)?(\d+)$/i.exec(s);
    const where: Prisma.Sql[] = [];
    if (s) where.push(num ? Prisma.sql`p."guestNumber" = ${Number(num[2])}` : z.uuid().safeParse(s).success ? Prisma.sql`p.id = ${s}::uuid` : Prisma.sql`p.nickname ILIKE ${`%${s.replace(/[%_\\]/g, '\\$&')}%`}`);
    if (q.platform === 'android' || q.platform === 'ios') where.push(Prisma.sql`p.platform = ${q.platform}`);
    if (q.platform === 'unknown') where.push(Prisma.sql`p.platform IS NULL`);
    if (q.country === 'unknown') where.push(Prisma.sql`p.country IS NULL`);
    else if (q.country && /^[A-Z]{2}$/.test(q.country)) where.push(Prisma.sql`p.country = ${q.country}`);
    const W = where.length ? Prisma.sql`WHERE ${Prisma.join(where, ' AND ')}` : Prisma.empty;
    const order =
      q.sort === 'active'
        ? Prisma.sql`"activeDays" DESC, p."lastSeenAt" DESC`
        : q.sort === 'games'
          ? Prisma.sql`games DESC, p."lastSeenAt" DESC`
          : q.sort === 'spent'
            ? Prisma.sql`"spentUsd" DESC, p."lastSeenAt" DESC`
            : q.sort === 'ads'
              ? Prisma.sql`ads DESC, p."lastSeenAt" DESC`
              : q.sort === 'new'
            ? Prisma.sql`p."createdAt" DESC`
            : q.sort === 'xp'
              ? Prisma.sql`p.xp DESC`
              : Prisma.sql`p."lastSeenAt" DESC`;
    const size = 50;
    const page = Math.max(0, Math.trunc(q.page ?? 0));
    const rows = await db.$queryRaw<
      { id: string; guestNumber: number; nickname: string | null; createdAt: Date; lastSeenAt: Date; platform: string | null; appVersion: string | null; country: string | null; coins: number; xp: number; activeDays: number; opens: number; games: number; registered: boolean; spentUsd: number; ads: number; noAds: boolean }[]
    >`
      SELECT p.id, p."guestNumber", p.nickname, p."createdAt", p."lastSeenAt", p.platform, p."appVersion", p.country, p.coins, p.xp,
        coalesce(d.days, 0)::int AS "activeDays", coalesce(d.opens, 0)::int AS opens,
        (SELECT count(*)::int FROM ${T('GamePlay')} g WHERE g."playerId" = p.id AND g.at >= ${sinceAt}) AS games,
        EXISTS (SELECT 1 FROM ${T('Identity')} i WHERE i."playerId" = p.id) AS registered,
        (SELECT coalesce(sum("priceUsd"), 0)::float FROM ${T('Purchase')} u WHERE u."playerId" = p.id AND NOT u.sandbox AND u.store <> 'test' AND u."refundedAt" IS NULL) AS "spentUsd",
        (SELECT count(*)::int FROM ${T('RewardLedger')} r WHERE r."playerId" = p.id AND r.source IN ('ad', 'ad-double')) AS ads,
        p."noAds"
      FROM ${T('Player')} p
      LEFT JOIN (SELECT "playerId", count(*) AS days, sum(opens) AS opens FROM ${T('PlayerDay')} WHERE day >= ${since} GROUP BY "playerId") d ON d."playerId" = p.id
      ${W}
      ORDER BY ${order}
      LIMIT ${size} OFFSET ${page * size}`;
    const total = (await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM ${T('Player')} p ${W}`)[0]?.n ?? 0;
    return {
      total,
      page,
      pageSize: size,
      rows: rows.map((p) => ({
        id: p.id,
        name: displayName(p),
        guestNumber: p.guestNumber,
        registered: p.registered,
        platform: p.platform,
        appVersion: p.appVersion,
        country: p.country,
        createdAt: p.createdAt.toISOString(),
        lastSeenAt: p.lastSeenAt.toISOString(),
        activeDays: p.activeDays,
        opens: p.opens,
        games: p.games,
        coins: p.coins,
        spentUsd: Math.round(p.spentUsd * 100) / 100,
        ads: p.ads,
        noAds: p.noAds,
        level: walletOf(p).level,
      })),
    };
  }

  async player(id: string, content: ContentStore, now = new Date()) {
    const db = this.db;
    const T = (n: string) => table(db, n);
    const p = await db.player.findUnique({ where: { id }, include: { identities: true, refreshTokens: { where: { revokedAt: null, expiresAt: { gt: now } }, orderBy: { createdAt: 'desc' }, take: 10 } } });
    if (!p) return null;
    const days = await db.playerDay.findMany({ where: { playerId: id, day: { gte: daysAgo(now, 89) } }, orderBy: { day: 'asc' } });
    const byGame = await db.$queryRaw<{ game: string; mode: string; plays: number; wins: number; best: number; last: Date }[]>`
      SELECT game, mode, count(*)::int AS plays, count(*) FILTER (WHERE won)::int AS wins, max(score)::int AS best, max(at) AS last
      FROM ${T('GamePlay')} WHERE "playerId" = ${id}::uuid GROUP BY game, mode`;
    const hours = await db.$queryRaw<{ h: number; n: number }[]>`SELECT extract(hour FROM at)::int AS h, count(*)::int AS n FROM ${T('GamePlay')} WHERE "playerId" = ${id}::uuid GROUP BY 1`;
    const recent = await db.gamePlay.findMany({ where: { playerId: id }, orderBy: { at: 'desc' }, take: 30 });
    const best = await db.scoreEntry.groupBy({ by: ['gameId'], where: { playerId: id }, _max: { score: true }, _count: { _all: true } });
    const [online, onlineWins, friends, groups] = await Promise.all([
      db.matchPlayer.count({ where: { playerId: id } }),
      db.matchPlayer.count({ where: { playerId: id, place: 1 } }),
      db.friendship.count({ where: { status: 'accepted', OR: [{ requesterId: id }, { addresseeId: id }] } }),
      db.groupMember.count({ where: { playerId: id } }),
    ]);

    // kampanje: pređeno / ukupno nivoa i zvjezdica, trenutno poglavlje (prvo nepređeno)
    const progress = await db.campaignProgress.findMany({ where: { playerId: id } });
    const campaigns = CampaignGameSchema.options.map((g: CampaignGame) => {
      const c = content.campaign(g);
      const rows = progress.filter((r) => r.game === g);
      const levels = c ? c.chapters.flatMap((ch) => ch.levels) : [];
      const cleared = new Set(rows.filter((r) => r.cleared || r.stars > 0).map((r) => r.levelId));
      const chapterIdx = c ? c.chapters.findIndex((ch) => ch.levels.some((l) => !cleared.has(l.id))) : -1;
      const chapter = c ? (c.chapters[chapterIdx === -1 ? c.chapters.length - 1 : chapterIdx] ?? null) : null;
      return {
        game: g,
        levels: levels.length,
        cleared: levels.filter((l) => cleared.has(l.id)).length,
        stars: rows.filter((r) => levels.some((l) => l.id === r.levelId)).reduce((n, r) => n + r.stars, 0),
        maxStars: levels.length * 3,
        chapters: c?.chapters.length ?? 0,
        chapter: chapter ? { index: c!.chapters.indexOf(chapter) + 1, name: chapter.name } : null,
        done: !!c && chapterIdx === -1 && levels.length > 0,
        attempts: rows.reduce((n, r) => n + r.attempts, 0),
        lastAt: rows.reduce<Date | null>((m, r) => (!m || r.updatedAt > m ? r.updatedAt : m), null)?.toISOString() ?? null,
      };
    });

    const purchases = await db.purchase.findMany({ where: { playerId: id }, orderBy: { at: 'desc' }, take: 50 });
    const moneyAll = await this.money(new Date(0), id);
    const since30 = new Date(`${daysAgo(now, 29)}T00:00:00.000Z`);
    const money30 = await this.money(since30, id);
    const shop = await this.shopFunnel(new Date(0), moneyAll, id);

    const last30 = days.filter((d) => d.day >= daysAgo(now, 29));
    const activeDates = days.map((d) => d.day);
    return {
      id: p.id,
      name: displayName(p),
      guestNumber: p.guestNumber,
      nickname: p.nickname,
      platform: p.platform,
      appVersion: p.appVersion,
      country: p.country,
      createdAt: p.createdAt.toISOString(),
      lastSeenAt: p.lastSeenAt.toISOString(),
      identities: p.identities.map((i) => ({ provider: i.provider, email: i.email })),
      devices: [...new Set(p.refreshTokens.map((t) => t.deviceName).filter(Boolean))] as string[],
      wallet: walletOf(p),
      leagueTier: p.leagueTier,
      activity: {
        activeDays30: last30.length,
        opens30: last30.reduce((n, d) => n + d.opens, 0),
        activeDays90: days.length,
        // prosječan razmak između aktivnih dana (dani), null = manje od dva dana
        avgGapDays: activeDates.length > 1 ? Math.round(((Date.parse(activeDates.at(-1)!) - Date.parse(activeDates[0]!)) / 86_400_000 / (activeDates.length - 1)) * 10) / 10 : null,
        days: days.map((d) => ({ day: d.day, opens: d.opens, interstitials: d.interstitials, firstAt: d.firstAt.toISOString(), lastAt: d.lastAt.toISOString(), platform: d.platform, country: d.country })),
        hoursUtc: Array.from({ length: 24 }, (_, h) => hours.find((r) => r.h === h)?.n ?? 0),
      },
      games: byGame.map((r) => ({ ...r, last: r.last.toISOString() })),
      recent: recent.map((r) => ({ game: r.game, mode: r.mode, won: r.won, score: r.score, at: r.at.toISOString() })),
      best: best.map((b) => ({ board: b.gameId, score: b._max.score ?? 0, entries: b._count._all })),
      online: { matches: online, wins: onlineWins },
      social: { friends, groups },
      campaigns,
      money: {
        allTime: moneyAll,
        last30: money30,
        shop,
        purchases: purchases.map((u) => ({ transactionId: u.transactionId, product: u.productKey, store: u.store, sandbox: u.sandbox, priceUsd: u.priceUsd, price: u.price, currency: u.currency, country: u.country, at: u.at.toISOString(), refundedAt: u.refundedAt?.toISOString() ?? null })),
      },
    };
  }
}

export const AD_FORMATS = ['rewarded', 'interstitial'] as const;
export type AdFormat = (typeof AD_FORMATS)[number];

const money2 = (x: number) => Math.round(x * 100) / 100;
const money4 = (x: number) => Math.round(x * 10_000) / 10_000;

/** Zarada po prikazu (procjena iz aplikacije): po vrsti, u glavnoj valuti (ona sa najviše prikaza). */
function adRevenueSummary(rows: { format: string; currency: string; micros: number; impressions: number; players: number }[]) {
  const cur = [...rows].sort((a, b) => b.impressions - a.impressions)[0]?.currency ?? null;
  const main = rows.filter((r) => r.currency === cur);
  const earnings = main.reduce((n, r) => n + r.micros, 0) / 1e6;
  const impressions = main.reduce((n, r) => n + r.impressions, 0);
  return {
    currency: cur,
    earnings: money2(earnings),
    impressions,
    ecpm: impressions ? money2((earnings / impressions) * 1000) : null,
    byFormat: main.map((r) => ({ format: r.format, earnings: money2(r.micros / 1e6), impressions: r.impressions, players: r.players, ecpm: r.impressions ? money2((r.micros / 1e6 / r.impressions) * 1000) : null })),
    otherCurrencies: [...new Set(rows.filter((r) => r.currency !== cur).map((r) => r.currency))],
  };
}

/** Službeni AdMob izvještaj: zarada, prikazi, eCPM, popunjenost, klikovi po vrsti. null = nema podataka (nije povezano). */
function admobSummary(rows: { format: string; currency: string; micros: number; impressions: number; requests: number; matched: number; clicks: number }[]) {
  if (!rows.length) return null;
  const cur = [...rows].sort((a, b) => b.impressions - a.impressions)[0]!.currency;
  const main = rows.filter((r) => r.currency === cur);
  const sum = (f: (r: (typeof main)[number]) => number) => main.reduce((n, r) => n + f(r), 0);
  const earnings = sum((r) => r.micros) / 1e6;
  const impressions = sum((r) => r.impressions);
  const requests = sum((r) => r.requests);
  return {
    currency: cur,
    earnings: money2(earnings),
    impressions,
    requests,
    clicks: sum((r) => r.clicks),
    ecpm: impressions ? money2((earnings / impressions) * 1000) : null,
    matchRate: requests ? Math.round((sum((r) => r.matched) / requests) * 1000) / 10 : null,
    byFormat: main
      .map((r) => ({ format: r.format, earnings: money2(r.micros / 1e6), impressions: r.impressions, requests: r.requests, clicks: r.clicks, ecpm: r.impressions ? money2((r.micros / 1e6 / r.impressions) * 1000) : null }))
      .sort((a, b) => b.earnings - a.earnings),
  };
}

/** Put stranice bez upita i jezika ostaje kakav jeste ("/bs/games/peaks/"); samo siguran oblik, najviše 120 znakova. */
export function normalizePath(raw: string) {
  const p = (raw ?? '').split(/[?#]/)[0]!.slice(0, 120);
  if (!p.startsWith('/') || !/^[\w\-./~%]*$/.test(p)) return null;
  return p.endsWith('/') || p.includes('.') ? p : `${p}/`;
}

const HelloSchema = z.object({
  platform: z.string().max(20).optional(),
  appVersion: z.string().max(40).optional(),
  open: z.boolean().optional(),
  /** PLAN A14.1: regija telefona (iz jezika uređaja, npr. "BA"); koristi se samo kad IP ne da državu */
  region: z.string().max(8).optional(),
});
const AdPaidSchema = z.object({
  format: z.enum(AD_FORMATS),
  currency: z.string().regex(/^[A-Z]{3}$/),
  /** iznos jednog prikaza u mikro jedinicama; više od 5 jedinica po prikazu nije stvarno (odbije se) */
  micros: z.number().int().min(0).max(5_000_000),
  precision: z.number().int().min(0).max(3).optional(),
});
const HitSchema = z.object({ path: z.string().max(300), ref: z.string().max(500).optional() });

export async function activityRoutes(
  http: FastifyInstance,
  activity: ActivityService,
  tokens: TokenService,
  opts: { geo?: GeoLookup; geoHeader?: string; limiter?: RateLimiter } = {},
) {
  const limiter = opts.limiter ?? new RateLimiter(240, 60 * 60 * 1000);
  const adLimiter = new RateLimiter(120, 60 * 60 * 1000);
  const playerOf = async (h: string | undefined) => (await tokens.verifyAccess(h?.startsWith('Bearer ') ? h.slice(7) : null))?.sub ?? null;
  /** PLAN A14.1: država iz zaglavlja proxyja (ako je podešeno), pa iz IP adrese, pa regija telefona. IP se ne čuva. */
  const countryOf = (req: FastifyRequest, region?: string) => {
    const h = opts.geoHeader ? req.headers[opts.geoHeader] : undefined;
    return normCountry(Array.isArray(h) ? h[0] : h) ?? opts.geo?.(req.ip) ?? normCountry(region);
  };

  /** Aplikacija: start, povratak u prvi plan (`open: true`) i puls svake minute dok je otvorena. */
  http.post('/hello', async (req, reply) => {
    const id = await playerOf(req.headers.authorization);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    const b = HelloSchema.safeParse(req.body ?? {});
    if (!b.success) return reply.code(400).send({ error: 'BAD_REQUEST' });
    await activity.hello(id, b.data, countryOf(req, b.data.region));
    return { ok: true };
  });

  /** PLAN A14.2: aplikacija javlja zaradu jednog prikaza reklame (AdMob "paid" događaj). Samo statistika. */
  http.post('/ads/paid', async (req, reply) => {
    const id = await playerOf(req.headers.authorization);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    const b = AdPaidSchema.safeParse(req.body ?? {});
    if (!b.success) return reply.code(400).send({ error: 'BAD_REQUEST' });
    if (!adLimiter.allow(id)) return reply.code(429).send({ error: 'TOO_MANY_REQUESTS' });
    await activity.adPaid(id, b.data);
    return { ok: true };
  });

  /** Aplikacija: prikazana međureklama (za statistiku; nagrađene broji server iz AdMob SSV). */
  http.post('/ads/shown', async (req, reply) => {
    const id = await playerOf(req.headers.authorization);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    const b = z.object({ kind: z.literal('interstitial'), count: z.number().int().min(1).max(20).default(1) }).safeParse(req.body ?? {});
    if (!b.success) return reply.code(400).send({ error: 'BAD_REQUEST' });
    await activity.adShown(id, b.data.count);
    return { ok: true };
  });

  /** Aplikacija: otvaranja prodavnice i pritisci dugmadi (paket, najviše 50 ključeva). */
  const ShopEventsSchema = z.object({
    events: z
      .array(z.object({ key: z.string().regex(/^(open|tap):[a-z0-9_-]{1,20}(:[a-zA-Z0-9_-]{1,30})?$/), n: z.number().int().min(1).max(500) }))
      .min(1)
      .max(50),
  });
  http.post('/shop/events', async (req, reply) => {
    const id = await playerOf(req.headers.authorization);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    const b = ShopEventsSchema.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'BAD_REQUEST' });
    await activity.shopEvents(id, b.data.events);
    return { ok: true };
  });

  /** Web stranica: pregled (sendBeacon šalje text/plain, pa se tijelo parsira ručno). Javno, bez kolačića. */
  http.post('/web/hit', async (req, reply) => {
    if (!limiter.allow(req.ip)) return reply.code(204).send();
    let body: unknown = req.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {
        return reply.code(400).send({ error: 'BAD_REQUEST' });
      }
    }
    const b = HitSchema.safeParse(body);
    if (!b.success) return reply.code(400).send({ error: 'BAD_REQUEST' });
    const origin = req.headers.origin ?? '';
    let host: string | undefined;
    try {
      host = origin ? new URL(origin).hostname : undefined;
    } catch {
      host = undefined;
    }
    await activity.webHit({ ...b.data, host }, req.ip, String(req.headers['user-agent'] ?? ''));
    return reply.code(204).send();
  });
}

export async function activityAdminRoutes(
  admin: FastifyInstance,
  activity: ActivityService,
  content: ContentStore,
  live: () => Promise<{ rooms: number; players: number }>,
  admob?: AdmobReportService,
) {
  const daysOf = (v: unknown) => ([7, 30, 90].includes(Number(v)) ? Number(v) : 30);
  admin.get<{ Querystring: { days?: string } }>('/stats/overview', async (req) => {
    const o = await activity.overview(daysOf(req.query.days), await live().catch(() => ({ rooms: 0, players: 0 })));
    return { ...o, admob: admob?.status() ?? { connected: false, last: null } };
  });
  admin.get<{ Querystring: { days?: string } }>('/stats/countries', async (req) => ({ ...(await activity.countries(daysOf(req.query.days))), admob: admob?.status() ?? { connected: false, last: null } }));
  /** PLAN A14.2: odmah pročitaj AdMob izvještaj (inače server to radi sam svakih 6 sati). */
  admin.post('/stats/admob/sync', async (_req, reply) => {
    if (!admob?.status().connected) return reply.code(409).send({ error: 'NOT_CONFIGURED' });
    return admob.sync();
  });
  admin.get<{ Querystring: { q?: string; sort?: string; page?: string; platform?: string; country?: string } }>('/stats/players', async (req) =>
    activity.players({ search: req.query.q, sort: req.query.sort, page: Number(req.query.page) || 0, platform: req.query.platform, country: req.query.country }),
  );
  admin.get<{ Params: { id: string } }>('/stats/players/:id', async (req, reply) => {
    if (!z.uuid().safeParse(req.params.id).success) return reply.code(404).send({ error: 'NOT_FOUND' });
    const p = await activity.player(req.params.id, content);
    if (!p) return reply.code(404).send({ error: 'NOT_FOUND' });
    return p;
  });
}
