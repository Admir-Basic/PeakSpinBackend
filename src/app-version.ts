import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from './db';

/**
 * Verzija aplikacije (2026-12-15): dashboard podesi najnoviju i najmanju dozvoljenu verziju po platformi.
 * Aplikacija pri ulasku i povratku u prvi plan pita `GET /app/version`:
 * - ispod `minimum` = ekran "Potrebno ažuriranje" bez zatvaranja (stara verzija se ne može koristiti),
 * - ispod `latest` = prozor "Nova verzija" sa Ažuriraj / Kasnije.
 * Prazno polje = nema provjere. Čuva se kao `Setting` (`app-version`), svaka izmjena je nova verzija.
 */
const KEY = 'app-version';

/** "1.2", "1.2.0", "1.10.3" (samo brojevi i tačke) */
const Version = z.string().trim().regex(/^(\d{1,4})(\.\d{1,4}){0,3}$/, 'Verzija je oblika 1.2 ili 1.2.3').or(z.literal(''));

const PlatformSchema = z.object({
  /** zadnja verzija u storu (prazno = ne nudi se ažuriranje) */
  latest: Version.default(''),
  /** starije od ove verzije ne rade (prazno = sve rade) */
  minimum: Version.default(''),
  /** adresa aplikacije u storu (prazno = aplikacija otvori zadanu) */
  storeUrl: z.union([z.string().trim().url().max(300), z.literal('')]).default(''),
});

export const AppVersionSchema = z
  .object({
    android: PlatformSchema.default({ latest: '', minimum: '', storeUrl: '' }),
    ios: PlatformSchema.default({ latest: '', minimum: '', storeUrl: '' }),
    /** dodatna poruka u prozoru (npr. šta je novo); prazno = samo zadani tekst */
    message: z.object({ bs: z.string().max(400).default(''), en: z.string().max(400).default('') }).default({ bs: '', en: '' }),
  })
  .superRefine((v, ctx) => {
    for (const p of ['android', 'ios'] as const) {
      const { latest, minimum } = v[p];
      if (latest && minimum && compareVersions(minimum, latest) > 0) {
        ctx.addIssue({ code: 'custom', path: [p, 'minimum'], message: 'Minimalna verzija ne može biti veća od najnovije' });
      }
    }
  });
export type AppVersionSettings = z.infer<typeof AppVersionSchema>;
export type AppPlatform = 'android' | 'ios';

export const DEFAULT_APP_VERSION: AppVersionSettings = {
  android: { latest: '', minimum: '', storeUrl: 'https://play.google.com/store/apps/details?id=com.peakspin' },
  ios: { latest: '', minimum: '', storeUrl: '' },
  message: { bs: '', en: '' },
};

/** poređenje verzija po brojevima: 1.2 = 1.2.0 < 1.10 */
export function compareVersions(a: string, b: string): number {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

export type VersionStatus = 'ok' | 'update' | 'required';

/** šta aplikacija ove verzije treba uraditi */
export function versionStatus(s: AppVersionSettings, platform: AppPlatform, version: string): VersionStatus {
  const p = s[platform];
  if (!/^\d+(\.\d+)*$/.test(version)) return 'ok';
  if (p.minimum && compareVersions(version, p.minimum) < 0) return 'required';
  if (p.latest && compareVersions(version, p.latest) < 0) return 'update';
  return 'ok';
}

export class AppVersionService {
  private settings: AppVersionSettings = DEFAULT_APP_VERSION;

  constructor(private readonly db: Db) {}

  get current() {
    return this.settings;
  }

  async load() {
    const row = await this.db.setting.findFirst({ where: { key: KEY }, orderBy: { version: 'desc' } });
    const parsed = row ? AppVersionSchema.safeParse(row.value) : null;
    this.settings = parsed?.success ? parsed.data : DEFAULT_APP_VERSION;
    return { version: row?.version ?? 0, settings: this.settings };
  }

  async update(raw: unknown) {
    const r = AppVersionSchema.safeParse(raw);
    if (!r.success) return { ok: false as const, issues: r.error.issues };
    const last = await this.db.setting.findFirst({ where: { key: KEY }, orderBy: { version: 'desc' } });
    const row = await this.db.setting.create({ data: { key: KEY, version: (last?.version ?? 0) + 1, value: r.data as object } });
    this.settings = r.data;
    return { ok: true as const, version: row.version, settings: this.settings };
  }

  /** koje verzije igrači koriste (zadnji put viđeni u `days` dana), po platformi */
  async usage(days = 30, now = new Date()) {
    const since = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
    const rows = await this.db.player.groupBy({
      by: ['platform', 'appVersion'],
      where: { lastSeenAt: { gte: since }, platform: { in: ['android', 'ios'] } },
      _count: { _all: true },
    });
    return rows
      .map((r) => ({ platform: r.platform as AppPlatform, appVersion: r.appVersion ?? '', players: r._count._all }))
      .sort((a, b) => a.platform.localeCompare(b.platform) || compareVersions(b.appVersion || '0', a.appVersion || '0'));
  }
}

export async function appVersionRoutes(http: FastifyInstance, svc: AppVersionService) {
  /** javno: aplikacija pita šta da radi (`platform`, `version` = APP_VERSION) */
  http.get<{ Querystring: { platform?: string; version?: string } }>('/app/version', async (req) => {
    const platform: AppPlatform = req.query.platform === 'ios' ? 'ios' : 'android';
    const version = String(req.query.version ?? '').slice(0, 20);
    const s = svc.current;
    const p = s[platform];
    return { status: versionStatus(s, platform, version), latest: p.latest || null, minimum: p.minimum || null, storeUrl: p.storeUrl || null, message: s.message };
  });
}

export async function appVersionAdminRoutes(admin: FastifyInstance, svc: AppVersionService) {
  admin.get('/app-version', async () => ({ ...(await svc.load()), usage: await svc.usage() }));
  admin.put('/app-version', async (req, reply) => {
    const r = await svc.update(req.body);
    return r.ok ? r : reply.code(422).send({ error: 'INVALID', issues: r.issues });
  });
}
