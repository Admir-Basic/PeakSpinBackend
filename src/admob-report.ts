import type { Db } from './db';
import type { ServerConfig } from './config';
import { normCountry } from './geo';

/**
 * PLAN A14.2: službeni AdMob izvještaj (AdMob API v1 `accounts.networkReport.generate`). Server ga čita svakih 6 sati
 * za zadnjih 7 dana (AdMob ispravlja procjene par dana) po danu, državi, vrsti reklame i platformi i prepisuje te dane u
 * `AdmobReportDay`. Pristup: OAuth korisnika vlasnika AdMob naloga (refresh token iz `pnpm admob:auth`); AdMob API ne
 * radi sa service accountom. Dani su u vremenskoj zoni AdMob naloga.
 */

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const reportUrl = (publisherId: string) => `https://admob.googleapis.com/v1/accounts/${encodeURIComponent(publisherId)}/networkReport:generate`;
export const ADMOB_SCOPE = 'https://www.googleapis.com/auth/admob.readonly';

type Fetch = typeof fetch;
type Value = { value?: string; microsValue?: string | number; integerValue?: string | number; doubleValue?: number };
type Msg = {
  header?: { localizationSettings?: { currencyCode?: string } };
  row?: { dimensionValues?: Record<string, Value>; metricValues?: Record<string, Value> };
  footer?: unknown;
};

export interface AdmobRow {
  day: string;
  country: string;
  format: string;
  platform: string;
  currency: string;
  earningsMicros: bigint;
  impressions: number;
  requests: number;
  matched: number;
  clicks: number;
}

const ymd = (d: Date) => ({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() });
const num = (v: Value | undefined) => Number(v?.microsValue ?? v?.integerValue ?? v?.doubleValue ?? 0) || 0;

/** Odgovor AdMob API-ja (niz poruka: header, redovi, footer) → redovi za bazu. Ponovljen ključ se sabere. */
export function parseAdmobReport(messages: Msg[]): AdmobRow[] {
  const currency = messages.find((m) => m.header)?.header?.localizationSettings?.currencyCode ?? 'USD';
  const out = new Map<string, AdmobRow>();
  for (const m of messages) {
    const d = m.row?.dimensionValues;
    const v = m.row?.metricValues;
    if (!d || !v) continue;
    const raw = d.DATE?.value ?? '';
    if (!/^\d{8}$/.test(raw)) continue;
    const row: AdmobRow = {
      day: `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`,
      country: normCountry(d.COUNTRY?.value) ?? '',
      format: (d.FORMAT?.value ?? '').toLowerCase().replace(/[^a-z_]/g, '').slice(0, 30),
      platform: (d.PLATFORM?.value ?? '').toLowerCase().replace(/[^a-z]/g, '').slice(0, 20),
      currency,
      earningsMicros: BigInt(Math.round(num(v.ESTIMATED_EARNINGS))),
      impressions: num(v.IMPRESSIONS),
      requests: num(v.AD_REQUESTS),
      matched: num(v.MATCHED_REQUESTS),
      clicks: num(v.CLICKS),
    };
    const key = `${row.day}|${row.country}|${row.format}|${row.platform}`;
    const prev = out.get(key);
    if (prev) {
      prev.earningsMicros += row.earningsMicros;
      prev.impressions += row.impressions;
      prev.requests += row.requests;
      prev.matched += row.matched;
      prev.clicks += row.clicks;
    } else out.set(key, row);
  }
  return [...out.values()];
}

export class AdmobReportService {
  private last: { at: string; ok: boolean; rows?: number; error?: string } | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running: Promise<unknown> | null = null;

  constructor(
    private readonly db: Db,
    private readonly cfg: ServerConfig['admobReport'],
    private readonly fetcher: Fetch = fetch,
  ) {}

  status() {
    return { connected: !!this.cfg, last: this.last };
  }

  /** Svakih 6 sati (prvi put minut poslije starta). Bez podešavanja ne radi ništa. */
  start(everyMs = 6 * 3_600_000) {
    if (!this.cfg || this.timer) return;
    const run = () => void this.sync().catch(() => {});
    setTimeout(run, 60_000).unref?.();
    this.timer = setInterval(run, everyMs);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async accessToken() {
    const c = this.cfg!;
    const res = await this.fetcher(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', client_id: c.clientId, client_secret: c.clientSecret, refresh_token: c.refreshToken }),
    });
    const j = (await res.json().catch(() => ({}))) as { access_token?: string; error?: string };
    if (!res.ok || !j.access_token) throw new Error(`OAuth: ${j.error ?? res.status}`);
    return j.access_token;
  }

  /** Pročitaj zadnjih `days` dana i prepiši ih u bazi. Dva poziva u isto vrijeme dijele isti rad. */
  sync(days = 7, now = new Date()) {
    if (!this.running)
      this.running = this.doSync(days, now).finally(() => {
        this.running = null;
      });
    return this.running as Promise<{ ok: boolean; rows?: number; error?: string }>;
  }

  private async doSync(days: number, now: Date) {
    if (!this.cfg) return { ok: false, error: 'NOT_CONFIGURED' };
    try {
      const end = new Date(now.getTime());
      const start = new Date(now.getTime() - (days - 1) * 86_400_000);
      const token = await this.accessToken();
      const res = await this.fetcher(reportUrl(this.cfg.publisherId), {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          reportSpec: {
            dateRange: { startDate: ymd(start), endDate: ymd(end) },
            dimensions: ['DATE', 'COUNTRY', 'FORMAT', 'PLATFORM'],
            metrics: ['ESTIMATED_EARNINGS', 'IMPRESSIONS', 'AD_REQUESTS', 'MATCHED_REQUESTS', 'CLICKS'],
          },
        }),
      });
      const body = (await res.json().catch(() => null)) as Msg[] | { error?: { message?: string } } | null;
      if (!res.ok || !Array.isArray(body)) throw new Error(`AdMob API: ${(body as { error?: { message?: string } } | null)?.error?.message ?? res.status}`);
      const rows = parseAdmobReport(body);
      const from = start.toISOString().slice(0, 10);
      const to = end.toISOString().slice(0, 10);
      await this.db.$transaction([
        this.db.admobReportDay.deleteMany({ where: { day: { gte: from, lte: to } } }),
        this.db.admobReportDay.createMany({ data: rows }),
      ]);
      this.last = { at: new Date().toISOString(), ok: true, rows: rows.length };
      return { ok: true, rows: rows.length };
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      console.error('[admob] izvještaj', error);
      this.last = { at: new Date().toISOString(), ok: false, error };
      return { ok: false, error };
    }
  }
}
