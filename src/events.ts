import { APP_EVENTS_KEEP_DAYS, AppEventSchema, AppEventsBatchSchema, CampaignGameSchema, tallyOf, type AppEvent, type EventTally } from '@peakspin/rules-schema';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { PLATFORMS, dayOf } from './activity';
import type { TokenService } from './auth/tokens';
import { RateLimiter } from './contact';
import type { ContentStore } from './content';
import { Prisma, table, type Db } from './db';

/**
 * Analitika korištenja (PLAN A21): aplikacija šalje pakete evenata (`POST /events`), server čuva pojedinačne evente
 * 90 dana (`AppEvent`, vremenska linija igrača) i sabira ih po igraču i danu (`EventDay`, svi izvještaji).
 * Katalog evenata i šta koji sabira: `rules-schema/src/analytics.ts`. Ništa odavde ne utiče na igru ni na nagrade.
 */

const DAY_MS = 86_400_000;
/** toliko kasno smije stići event (telefon bez interneta); stariji se odbace */
const LATE_DAYS = 14;
const PERIODS = [7, 30, 90, 365];

export interface AnalyticsFilter {
  days: number;
  platform?: string;
  version?: string;
  country?: string;
}

export class EventService {
  private cleanedDay = '';

  constructor(private readonly db: Db) {}

  /** Upiši paket. Vraća koliko je novih evenata upisano (ponovljeni i neispravni se preskoče). */
  async ingest(playerId: string, batch: { sentAt: number; platform?: string; appVersion?: string; events: unknown[] }, now = new Date()) {
    const platform = (PLATFORMS as readonly string[]).includes(batch.platform ?? '') ? batch.platform! : null;
    const version = /^[\w.\-]{1,20}$/.test(batch.appVersion ?? '') ? batch.appVersion! : '';
    // pogrešan sat telefona: pomjeri sve za istu razliku
    const shift = now.getTime() - batch.sentAt;
    const events: { e: AppEvent; at: Date }[] = [];
    for (const raw of batch.events) {
      const e = AppEventSchema.safeParse(raw);
      if (!e.success) continue;
      const at = Math.min(now.getTime(), e.data.at + shift);
      if (now.getTime() - at > LATE_DAYS * DAY_MS) continue;
      events.push({ e: e.data, at: new Date(at) });
    }
    if (events.length === 0) return 0;
    const inserted = await this.db.$transaction(async (tx) => {
      const rows = await tx.appEvent.createManyAndReturn({
        data: events.map(({ e, at }) => {
          const { q, sid, at: _at, n, k, c, ...rest } = e;
          return { playerId, sid, seq: q, at, name: n, key: k, ctx: c ?? '', platform, version, data: rest };
        }),
        skipDuplicates: true,
        select: { sid: true, seq: true },
      });
      const fresh = new Set(rows.map((r) => `${r.sid}:${r.seq}`));
      const tally = new Map<string, EventTally & { day: string }>();
      for (const { e, at } of events) {
        // isti event dva puta u istom paketu: baza je upisala jedan
        if (!fresh.delete(`${e.sid}:${e.q}`)) continue;
        const day = dayOf(at);
        for (const t of tallyOf(e)) {
          const id = JSON.stringify([day, t.name, t.key, t.ctx]);
          const cur = tally.get(id);
          if (cur) {
            cur.n += t.n;
            cur.ms += t.ms;
          } else tally.set(id, { ...t, day });
        }
      }
      // isti redoslijed u svakoj transakciji, da se dva paketa istog igrača ne zaključaju međusobno
      const list = [...tally.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, t]) => t);
      if (list.length)
        await tx.$executeRaw`
          INSERT INTO ${table(this.db, 'EventDay')} AS d ("playerId", day, name, key, ctx, version, platform, n, ms)
          VALUES ${Prisma.join(list.map((t) => Prisma.sql`(${playerId}::uuid, ${t.day}, ${t.name}, ${t.key}, ${t.ctx}, ${version}, ${platform}, ${t.n}::int, ${t.ms}::bigint)`))}
          ON CONFLICT ("playerId", day, name, key, ctx, version) DO UPDATE SET n = d.n + EXCLUDED.n, ms = d.ms + EXCLUDED.ms, platform = coalesce(EXCLUDED.platform, d.platform)`;
      return rows.length;
    });
    await this.cleanup(now);
    return inserted;
  }

  /** Jednom dnevno: pojedinačni eventi stariji od 90 dana se brišu (dnevni zbirovi ostaju). */
  private async cleanup(now: Date) {
    const today = dayOf(now);
    if (this.cleanedDay === today) return;
    this.cleanedDay = today;
    await this.db.appEvent.deleteMany({ where: { at: { lt: new Date(now.getTime() - APP_EVENTS_KEEP_DAYS * DAY_MS) } } });
  }

  /** Igrač je isključio statistiku korištenja: obriši sve što je do sada zabilježeno. */
  async forget(playerId: string) {
    await this.db.$transaction([this.db.appEvent.deleteMany({ where: { playerId } }), this.db.eventDay.deleteMany({ where: { playerId } })]);
  }

  // ───────────── izvještaji (dashboard) ─────────────

  private since = (days: number, now: Date) => dayOf(new Date(now.getTime() - (days - 1) * DAY_MS));

  /** Uslov nad `EventDay d` (period i filteri); `country` je zadnja poznata država igrača. */
  private where(f: AnalyticsFilter, now: Date) {
    return Prisma.sql`d.day >= ${this.since(f.days, now)}
      ${f.platform ? Prisma.sql`AND d.platform = ${f.platform}` : Prisma.empty}
      ${f.version ? Prisma.sql`AND d.version = ${f.version}` : Prisma.empty}
      ${f.country ? Prisma.sql`AND d."playerId" IN (SELECT id FROM ${table(this.db, 'Player')} WHERE country = ${f.country})` : Prisma.empty}`;
  }

  /** Sve osim nivoa: sažetak, po danu, ekrani, dugmad, igre, reklame, uputstva, greške, novi igrači. */
  async report(f: AnalyticsFilter, now = new Date()) {
    const db = this.db;
    const D = table(db, 'EventDay');
    const W = this.where(f, now);
    // zbir po (ključ, kontekst) za jednu vrstu evenata
    const group = (name: string, limit = 500) => db.$queryRaw<{ key: string; ctx: string; n: number; players: number; ms: number }[]>`
      SELECT d.key, d.ctx, sum(d.n)::int AS n, count(DISTINCT d."playerId")::int AS players, sum(d.ms)::float AS ms
      FROM ${D} d WHERE d.name = ${name} AND ${W} GROUP BY 1, 2 ORDER BY 3 DESC, 1, 2 LIMIT ${limit}`;
    // zbir po ključu (različiti igrači se ne smiju sabirati iz redova po kontekstu)
    const byKey = (name: string) => db.$queryRaw<{ key: string; n: number; players: number; ms: number }[]>`
      SELECT d.key, sum(d.n)::int AS n, count(DISTINCT d."playerId")::int AS players, sum(d.ms)::float AS ms
      FROM ${D} d WHERE d.name = ${name} AND ${W} GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 300`;

    const [days, players, screens, flows, leaves, taps, tapTotals, games, gamePlayers, ads, tutorials, errors, versions, countries, onboarding] = await Promise.all([
      db.$queryRaw<{ day: string; players: number; sessions: number; ms: number; taps: number; games: number }[]>`
        SELECT d.day, count(DISTINCT d."playerId")::int AS players, coalesce(sum(d.n) FILTER (WHERE d.name = 'session'), 0)::int AS sessions,
          coalesce(sum(d.ms) FILTER (WHERE d.name = 'screen'), 0)::float AS ms, coalesce(sum(d.n) FILTER (WHERE d.name = 'tap'), 0)::int AS taps,
          coalesce(sum(d.n) FILTER (WHERE d.name = 'game_start'), 0)::int AS games
        FROM ${D} d WHERE ${W} GROUP BY 1`,
      db.$queryRaw<{ n: number }[]>`SELECT count(DISTINCT d."playerId")::int AS n FROM ${D} d WHERE ${W}`,
      byKey('screen'),
      group('screen', 300),
      byKey('leave'),
      group('tap'),
      byKey('tap'),
      db.$queryRaw<{ game: string; mode: string; name: string; n: number; ms: number }[]>`
        SELECT d.key AS game, d.ctx AS mode, d.name, sum(d.n)::int AS n, sum(d.ms)::float AS ms FROM ${D} d
        WHERE d.name IN ('game_start', 'game_won', 'game_lost', 'game_done', 'game_left') AND ${W} GROUP BY 1, 2, 3`,
      db.$queryRaw<{ game: string; mode: string; players: number }[]>`
        SELECT d.key AS game, d.ctx AS mode, count(DISTINCT d."playerId")::int AS players FROM ${D} d WHERE d.name = 'game_start' AND ${W} GROUP BY 1, 2`,
      group('ad'),
      group('tutorial'),
      group('error', 100),
      db.$queryRaw<{ version: string }[]>`SELECT DISTINCT d.version FROM ${D} d WHERE d.day >= ${this.since(f.days, now)} AND d.version <> ''`,
      db.$queryRaw<{ country: string }[]>`
        SELECT DISTINCT p.country FROM ${table(db, 'Player')} p WHERE p.country IS NOT NULL
          AND EXISTS (SELECT 1 FROM ${D} d WHERE d."playerId" = p.id AND d.day >= ${this.since(f.days, now)}) ORDER BY 1`,
      this.onboarding(f, now),
    ]);

    const series = Array.from({ length: f.days }, (_, i) => {
      const day = dayOf(new Date(now.getTime() - (f.days - 1 - i) * DAY_MS));
      const r = days.find((x) => x.day === day);
      return { day, players: r?.players ?? 0, sessions: r?.sessions ?? 0, minutes: Math.round((r?.ms ?? 0) / 60_000), taps: r?.taps ?? 0, games: r?.games ?? 0 };
    });
    const total = (k: 'sessions' | 'taps' | 'games') => series.reduce((n, d) => n + d[k], 0);
    const ms = days.reduce((n, d) => n + d.ms, 0);
    const sessions = total('sessions');
    const gameRows = gamePlayers
      .map((g) => {
        const of = (name: string) => games.find((r) => r.game === g.game && r.mode === g.mode && r.name === name);
        const n = (name: string) => of(name)?.n ?? 0;
        const played = ['game_won', 'game_lost', 'game_done'].map(of);
        const finished = played.reduce((s, r) => s + (r?.n ?? 0), 0);
        const left = of('game_left');
        return {
          ...g,
          starts: n('game_start'),
          won: n('game_won'),
          lost: n('game_lost'),
          done: n('game_done'),
          left: n('game_left'),
          avgMs: finished ? Math.round(played.reduce((s, r) => s + (r?.ms ?? 0), 0) / finished) : null,
          /** koliko prosječno igra prije nego odustane */
          leftMs: left?.n ? Math.round(left.ms / left.n) : null,
        };
      })
      .sort((a, b) => b.starts - a.starts);

    return {
      days: f.days,
      filters: { versions: versions.map((v) => v.version).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })), countries: countries.map((c) => c.country) },
      summary: {
        players: players[0]?.n ?? 0,
        sessions,
        avgSessionMs: sessions ? Math.round(ms / sessions) : null,
        taps: total('taps'),
        gamesStarted: total('games'),
        gamesLeft: gameRows.reduce((n, g) => n + g.left, 0),
      },
      series,
      screens: screens.map((s) => ({ screen: s.key, visits: s.n, players: s.players, ms: s.ms, avgMs: s.n ? Math.round(s.ms / s.n) : null, leaves: leaves.find((l) => l.key === s.key)?.n ?? 0 })),
      flows: flows.filter((r) => r.ctx && r.n > 0).map((r) => ({ from: r.ctx, to: r.key, n: r.n })),
      buttons: tapTotals.map((b) => ({ button: b.key, n: b.n, players: b.players })),
      taps: taps.map((t) => ({ button: t.key, screen: t.ctx, n: t.n, players: t.players })),
      games: gameRows,
      ads: ads.map((a) => ({ kind: a.key.split('@')[0]!, screen: a.key.split('@')[1] ?? '', step: a.ctx, n: a.n, players: a.players })),
      tutorials: tutorials.map((r) => ({ id: r.key, step: r.ctx, n: r.n, players: r.players })),
      errors: errors.map((r) => ({ error: r.key, screen: r.ctx, n: r.n, players: r.players })),
      onboarding,
    };
  }

  /**
   * Novi igrači u periodu (nalog napravljen u periodu, sa bar jednim eventom): koliko ih je stiglo do kojeg koraka.
   * Povratak se računa samo za one kojima je prošao bar jedan dan (`eligible`).
   */
  private async onboarding(f: AnalyticsFilter, now: Date) {
    const D = table(this.db, 'EventDay');
    const P = table(this.db, 'Player');
    const sinceAt = new Date(`${this.since(f.days, now)}T00:00:00.000Z`);
    const today = dayOf(now);
    const [r] = await this.db.$queryRaw<Record<'players' | 'played' | 'finished' | 'three' | 'campaign' | 'ad' | 'registered' | 'eligible' | 'returned', number>[]>`
      SELECT count(*)::int AS players,
        count(*) FILTER (WHERE x.starts > 0)::int AS played,
        count(*) FILTER (WHERE x.ended > 0)::int AS finished,
        count(*) FILTER (WHERE x.ended >= 3)::int AS three,
        count(*) FILTER (WHERE x.campaign > 0)::int AS campaign,
        count(*) FILTER (WHERE x.ad > 0)::int AS ad,
        count(*) FILTER (WHERE x.registered)::int AS registered,
        count(*) FILTER (WHERE x.born < ${today})::int AS eligible,
        count(*) FILTER (WHERE x.born < ${today} AND x.lastday > x.born)::int AS returned
      FROM (
        SELECT p.id, to_char(p."createdAt", 'YYYY-MM-DD') AS born, max(d.day) AS lastday,
          coalesce(sum(d.n) FILTER (WHERE d.name = 'game_start' AND d.ctx <> 'lesson'), 0) AS starts,
          coalesce(sum(d.n) FILTER (WHERE d.name IN ('game_won', 'game_lost', 'game_done') AND d.ctx <> 'lesson'), 0) AS ended,
          coalesce(sum(d.n) FILTER (WHERE d.name = 'game_start' AND d.ctx = 'campaign'), 0) AS campaign,
          coalesce(sum(d.n) FILTER (WHERE d.name = 'ad' AND d.ctx = 'watched'), 0) AS ad,
          EXISTS (SELECT 1 FROM ${table(this.db, 'Identity')} i WHERE i."playerId" = p.id) AS registered
        FROM ${P} p JOIN ${D} d ON d."playerId" = p.id
        WHERE p."createdAt" >= ${sinceAt} AND ${this.where(f, now)}
        GROUP BY p.id
      ) x`;
    return r!;
  }

  /**
   * Nivoi kampanja: pokušaji, prolaznost i gdje ljudi zapinju. `stuck` = igrači koji su nivo počeli, a u ovom periodu
   * ga nijednom nisu prešli. Red i oznaka ("2-5") dolaze iz objavljene kampanje; nivo kojeg više nema ide na kraj.
   */
  async levels(f: AnalyticsFilter, content: ContentStore, now = new Date()) {
    const rows = await this.db.$queryRaw<{ key: string; players: number; starts: number; won: number; lost: number; gaveUp: number; stuck: number; ms: number }[]>`
      SELECT x.key, count(*)::int AS players, sum(x.starts)::int AS starts, sum(x.won)::int AS won, sum(x.lost)::int AS lost, sum(x."left")::int AS "gaveUp",
        count(*) FILTER (WHERE x.won = 0)::int AS stuck, sum(x.ms)::float AS ms
      FROM (
        SELECT d.key, d."playerId", coalesce(sum(d.n) FILTER (WHERE d.ctx = 'start'), 0) AS starts, coalesce(sum(d.n) FILTER (WHERE d.ctx = 'won'), 0) AS won,
          coalesce(sum(d.n) FILTER (WHERE d.ctx IN ('lost', 'done')), 0) AS lost, coalesce(sum(d.n) FILTER (WHERE d.ctx = 'left'), 0) AS "left", sum(d.ms) AS ms
        FROM ${table(this.db, 'EventDay')} d WHERE d.name = 'level' AND ${this.where(f, now)} GROUP BY 1, 2
      ) x GROUP BY 1`;
    const order = new Map<string, { order: number; label: string; boss: boolean }>();
    for (const g of CampaignGameSchema.options)
      content.campaign(g)?.chapters.forEach((ch, ci) => ch.levels.forEach((l, li) => order.set(`${g}/${l.id}`, { order: ci * 1000 + li, label: `${ci + 1}-${li + 1}`, boss: !!l.boss })));
    return rows
      .map((r) => {
        const i = r.key.indexOf('/');
        const o = order.get(r.key);
        return { game: r.key.slice(0, i), level: r.key.slice(i + 1), label: o?.label ?? null, boss: o?.boss ?? false, order: o?.order ?? 1e9, players: r.players, starts: r.starts, won: r.won, lost: r.lost, left: r.gaveUp, stuck: r.stuck, avgMs: r.won + r.lost + r.gaveUp ? Math.round(r.ms / (r.won + r.lost + r.gaveUp)) : null };
      })
      .sort((a, b) => a.game.localeCompare(b.game) || a.order - b.order || a.level.localeCompare(b.level));
  }

  /** Jedan igrač: šta najviše radi (30 dana) i vremenska linija od najnovijeg, po 200 (`before` = id zadnjeg reda). */
  async player(playerId: string, before?: bigint, now = new Date()) {
    const rows = await this.db.appEvent.findMany({ where: { playerId, ...(before ? { id: { lt: before } } : {}) }, orderBy: { id: 'desc' }, take: 201 });
    const more = rows.length > 200;
    const events = rows.slice(0, 200).map((e) => ({ id: String(e.id), sid: e.sid, seq: e.seq, at: e.at.toISOString(), name: e.name, key: e.key, ctx: e.ctx, version: e.version, data: e.data as Record<string, unknown> }));
    const top = before
      ? null
      : await (async () => {
          const f = Prisma.sql`d."playerId" = ${playerId}::uuid AND d.day >= ${this.since(30, now)}`;
          const by = (name: string) => this.db.$queryRaw<{ key: string; n: number; ms: number }[]>`
            SELECT d.key, sum(d.n)::int AS n, sum(d.ms)::float AS ms FROM ${table(this.db, 'EventDay')} d WHERE d.name = ${name} AND ${f} GROUP BY 1 ORDER BY ${name === 'screen' ? Prisma.sql`3` : Prisma.sql`2`} DESC LIMIT 10`;
          const [screens, taps, sessions, left] = await Promise.all([by('screen'), by('tap'), by('session'), by('game_left')]);
          return { screens, taps, sessions: sessions.reduce((n, r) => n + r.n, 0), ms: screens.reduce((n, r) => n + r.ms, 0), left };
        })();
    return { events, next: more ? events.at(-1)!.id : null, top };
  }
}

export async function eventRoutes(http: FastifyInstance, events: EventService, tokens: TokenService) {
  // aplikacija šalje najviše dva paketa u minuti; više = greška u aplikaciji ili zloupotreba
  const limiter = new RateLimiter(300, 60 * 60 * 1000);
  const playerOf = async (h: string | undefined) => (await tokens.verifyAccess(h?.startsWith('Bearer ') ? h.slice(7) : null))?.sub ?? null;

  /** Aplikacija: paket evenata. */
  http.post('/events', async (req, reply) => {
    const id = await playerOf(req.headers.authorization);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    const b = AppEventsBatchSchema.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'BAD_REQUEST' });
    if (!limiter.allow(id)) return reply.code(429).send({ error: 'TOO_MANY_REQUESTS' });
    return { ok: true, saved: await events.ingest(id, b.data) };
  });

  /** Igrač je isključio statistiku korištenja: briše se sve zabilježeno. */
  http.delete('/events', async (req, reply) => {
    const id = await playerOf(req.headers.authorization);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    await events.forget(id);
    return { ok: true };
  });
}

const QuerySchema = z.object({
  days: z.coerce.number().refine((n) => PERIODS.includes(n)).catch(30),
  platform: z.enum(PLATFORMS).optional().catch(undefined),
  version: z.string().regex(/^[\w.\-]{1,20}$/).optional().catch(undefined),
  country: z.string().regex(/^[A-Z]{2}$/).optional().catch(undefined),
});

export async function eventAdminRoutes(admin: FastifyInstance, events: EventService, content: ContentStore) {
  admin.get('/analytics/report', async (req) => events.report(QuerySchema.parse(req.query)));
  admin.get('/analytics/levels', async (req) => ({ levels: await events.levels(QuerySchema.parse(req.query), content) }));
  admin.get<{ Params: { id: string }; Querystring: { before?: string } }>('/analytics/players/:id', async (req, reply) => {
    if (!z.uuid().safeParse(req.params.id).success) return reply.code(404).send({ error: 'NOT_FOUND' });
    return events.player(req.params.id, /^\d{1,18}$/.test(req.query.before ?? '') ? BigInt(req.query.before!) : undefined);
  });
}
