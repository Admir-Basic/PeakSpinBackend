import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../src/app';
import { AdmobReportService, parseAdmobReport } from '../src/admob-report';
import { parseTrustProxy } from '../src/config';
import { normCountry } from '../src/geo';
import { testDatabase } from './db';

/** PLAN A14: država igrača (IP iza proxyja, regija telefona), zarada po prikazu reklame, AdMob izvještaj, mapa po državama. */

const HTTP = 'http://127.0.0.1:26002';
let server: Awaited<ReturnType<typeof createServer>>;

// lažni IP → država (umjesto MMDB fajla); server vjeruje samo X-Forwarded-For od 127.0.0.1 (nginx)
const GEO: Record<string, string> = { '77.77.208.1': 'BA', '8.8.8.8': 'US', '91.185.0.1': 'RS' };

// lažni Google: OAuth token i AdMob izvještaj
const admobCalls: { url: string; body: string }[] = [];
const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
  const u = String(url);
  admobCalls.push({ url: u, body: String(init?.body ?? '') });
  if (u.startsWith('https://oauth2.googleapis.com/token')) return new Response(JSON.stringify({ access_token: 'at-1' }), { status: 200 });
  if (u.includes('networkReport:generate')) {
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    return new Response(
      JSON.stringify([
        { header: { localizationSettings: { currencyCode: 'EUR' } } },
        { row: { dimensionValues: { DATE: { value: today }, COUNTRY: { value: 'BA' }, FORMAT: { value: 'REWARDED' }, PLATFORM: { value: 'Android' } }, metricValues: { ESTIMATED_EARNINGS: { microsValue: '2500000' }, IMPRESSIONS: { integerValue: '500' }, AD_REQUESTS: { integerValue: '600' }, MATCHED_REQUESTS: { integerValue: '550' }, CLICKS: { integerValue: '7' } } } },
        { row: { dimensionValues: { DATE: { value: today }, COUNTRY: { value: 'DE' }, FORMAT: { value: 'INTERSTITIAL' }, PLATFORM: { value: 'iOS' } }, metricValues: { ESTIMATED_EARNINGS: { microsValue: '1000000' }, IMPRESSIONS: { integerValue: '100' }, AD_REQUESTS: { integerValue: '100' }, MATCHED_REQUESTS: { integerValue: '90' }, CLICKS: { integerValue: '1' } } } },
        { footer: { matchingRowCount: '2' } },
      ]),
      { status: 200 },
    );
  }
  return new Response('{}', { status: 404 });
}) as typeof fetch;

before(async () => {
  const { db } = await testDatabase('countries');
  server = await createServer(
    {
      gamePort: 26001,
      httpPort: 26002,
      host: '127.0.0.1',
      adminToken: 'test-token',
      devRewards: true,
      revenueCatWebhookAuth: 'test-webhook',
      trustProxy: '127.0.0.1',
      admobReport: { publisherId: 'pub-123', clientId: 'cid', clientSecret: 'secret', refreshToken: 'rt' },
    },
    { db, geo: (ip) => GEO[ip] ?? null, admobFetch: fakeFetch },
  );
  await server.listen();
});
after(async () => {
  await server.close();
  await server.db.$disconnect();
});

const call = async (method: string, path: string, body?: unknown, token?: string, headers: Record<string, string> = {}) => {
  const res = await fetch(`${HTTP}${path}`, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as any };
};
const admin = (method: string, path: string) => call(method, `/admin${path}`, undefined, undefined, { 'x-admin-token': 'test-token' });
const guest = async () => {
  const g = (await call('POST', '/auth/guest', {})).body;
  const me = (await call('GET', '/me', undefined, g.accessToken)).body;
  return { token: g.accessToken as string, id: (me.player?.id ?? me.id) as string };
};

test('pomoćne: država, trust proxy, AdMob odgovor', () => {
  assert.equal(normCountry('ba'), 'BA');
  assert.equal(normCountry('ZZ'), null);
  assert.equal(normCountry('EU'), null);
  assert.equal(normCountry('BIH'), null);
  assert.equal(normCountry(undefined), null);
  assert.equal(parseTrustProxy(''), false);
  assert.equal(parseTrustProxy('true'), true);
  assert.equal(parseTrustProxy('loopback'), 'loopback');
  const hops = parseTrustProxy('2') as (a: string, i: number) => boolean;
  assert.equal(hops('x', 0), true);
  assert.equal(hops('x', 1), true);
  assert.equal(hops('x', 2), false);
  assert.equal(parseTrustProxy('1'), true);
  const rows = parseAdmobReport([
    { header: { localizationSettings: { currencyCode: 'USD' } } },
    { row: { dimensionValues: { DATE: { value: '20261201' }, COUNTRY: { value: 'US' }, FORMAT: { value: 'Rewarded' }, PLATFORM: { value: 'iOS' } }, metricValues: { ESTIMATED_EARNINGS: { microsValue: '1500' }, IMPRESSIONS: { integerValue: '3' } } } },
    { row: { dimensionValues: { DATE: { value: '20261201' }, COUNTRY: { value: 'US' }, FORMAT: { value: 'Rewarded' }, PLATFORM: { value: 'iOS' } }, metricValues: { ESTIMATED_EARNINGS: { microsValue: 500 }, IMPRESSIONS: { integerValue: 1 } } } },
    { row: { dimensionValues: { DATE: { value: 'nije' } }, metricValues: {} } },
    { footer: {} },
  ]);
  assert.equal(rows.length, 1);
  assert.deepEqual({ ...rows[0], earningsMicros: Number(rows[0]!.earningsMicros) }, { day: '2026-12-01', country: 'US', format: 'rewarded', platform: 'ios', currency: 'USD', earningsMicros: 2000, impressions: 4, requests: 0, matched: 0, clicks: 0 });
});

test('hello: država iz IP-a iza proxyja, inače regija telefona; IP se ne čuva', async () => {
  const a = await guest();
  await call('POST', '/hello', { platform: 'android', open: true, region: 'DE' }, a.token, { 'x-forwarded-for': '77.77.208.1' });
  let p = await server.db.player.findUniqueOrThrow({ where: { id: a.id } });
  assert.equal(p.country, 'BA'); // IP ima prednost pred regijom telefona
  assert.equal((await server.db.playerDay.findFirstOrThrow({ where: { playerId: a.id } })).country, 'BA');
  assert.ok(!JSON.stringify(p).includes('77.77.208.1'));

  // nepoznat IP (lokalna mreža): regija telefona
  const b = await guest();
  await call('POST', '/hello', { platform: 'ios', open: true, region: 'at' }, b.token);
  assert.equal((await server.db.player.findUniqueOrThrow({ where: { id: b.id } })).country, 'AT');

  // ništa poznato: ostaje zadnja država
  await call('POST', '/hello', { open: true, region: 'ZZ' }, a.token);
  p = await server.db.player.findUniqueOrThrow({ where: { id: a.id } });
  assert.equal(p.country, 'BA');
});

test('zarada po prikazu reklame: sabira se po igraču, danu i vrsti; loše vrijednosti odbijene', async () => {
  const g = await guest();
  await call('POST', '/hello', { platform: 'android', open: true }, g.token, { 'x-forwarded-for': '91.185.0.1' });
  assert.equal((await call('POST', '/ads/paid', { format: 'rewarded', currency: 'EUR', micros: 12000, precision: 1 })).status, 401);
  assert.equal((await call('POST', '/ads/paid', { format: 'rewarded', currency: 'EUR', micros: 12000, precision: 1 }, g.token)).status, 200);
  assert.equal((await call('POST', '/ads/paid', { format: 'rewarded', currency: 'EUR', micros: 8000 }, g.token)).status, 200);
  assert.equal((await call('POST', '/ads/paid', { format: 'interstitial', currency: 'EUR', micros: 3000 }, g.token)).status, 200);
  assert.equal((await call('POST', '/ads/paid', { format: 'banner', currency: 'EUR', micros: 1 }, g.token)).status, 400);
  assert.equal((await call('POST', '/ads/paid', { format: 'rewarded', currency: 'eur', micros: 1 }, g.token)).status, 400);
  assert.equal((await call('POST', '/ads/paid', { format: 'rewarded', currency: 'EUR', micros: 50_000_000 }, g.token)).status, 400);
  const rows = await server.db.adRevenueDay.findMany({ where: { playerId: g.id }, orderBy: { format: 'asc' } });
  assert.deepEqual(rows.map((r) => [r.format, Number(r.micros), r.impressions]), [['interstitial', 3000, 1], ['rewarded', 20000, 2]]);

  const pl = (await admin('GET', `/stats/players/${g.id}`)).body;
  assert.equal(pl.country, 'RS');
  assert.equal(pl.money.allTime.ads.revenue.currency, 'EUR');
  assert.equal(pl.money.allTime.ads.revenue.impressions, 3);
  assert.equal(pl.money.allTime.ads.revenue.earnings, 0.02); // 0,023 € zaokruženo
  assert.equal(pl.money.allTime.ads.admob, null); // AdMob izvještaj nije po igraču
});

test('kupovina: država iz RevenueCata, inače država igrača', async () => {
  const g = await guest();
  await call('POST', '/hello', { open: true }, g.token, { 'x-forwarded-for': '8.8.8.8' });
  const hook = (event: object) => call('POST', '/iap/webhook', { event }, undefined, { authorization: 'test-webhook' });
  await hook({ type: 'NON_RENEWING_PURCHASE', app_user_id: g.id, product_id: 'peakspin_coins_1000', transaction_id: 'tx-country-1', price: 0.99, currency: 'EUR', price_in_purchased_currency: 0.99, store: 'PLAY_STORE', environment: 'PRODUCTION', country_code: 'FR' });
  await hook({ type: 'NON_RENEWING_PURCHASE', app_user_id: g.id, product_id: 'peakspin_coins_1000', transaction_id: 'tx-country-2', price: 1.5, store: 'APP_STORE', environment: 'PRODUCTION' });
  const buys = await server.db.purchase.findMany({ where: { playerId: g.id }, orderBy: { transactionId: 'asc' } });
  assert.deepEqual(buys.map((b) => b.country), ['FR', 'US']);
});

test('AdMob izvještaj: sinhronizacija upiše redove; statistika po državama i pregled', async () => {
  const r = (await admin('POST', '/stats/admob/sync')).body;
  assert.equal(r.ok, true);
  assert.equal(r.rows, 2);
  const tokenCall = admobCalls.find((c) => c.url.startsWith('https://oauth2.googleapis.com/token'))!;
  assert.match(tokenCall.body, /grant_type=refresh_token/);
  const report = admobCalls.find((c) => c.url.includes('networkReport'))!;
  assert.match(report.url, /accounts\/pub-123\/networkReport:generate/);
  assert.deepEqual(JSON.parse(report.body).reportSpec.dimensions, ['DATE', 'COUNTRY', 'FORMAT', 'PLATFORM']);
  // ponovo: prepiše iste dane (ne duplira)
  await admin('POST', '/stats/admob/sync');
  assert.equal(await server.db.admobReportDay.count(), 2);

  const c = (await admin('GET', '/stats/countries?days=7')).body;
  assert.equal(c.adCurrency, 'EUR');
  assert.equal(c.hasAdmob, true);
  assert.equal(c.admob.connected, true);
  const by = (k: string | null) => c.countries.find((x: any) => x.country === k);
  assert.equal(by('BA').players, 1);
  assert.equal(by('BA').activeToday, 1);
  assert.equal(by('BA').admobEarnings, 2.5);
  assert.equal(by('BA').admobImpressions, 500);
  assert.equal(by('RS').adEarnings, 0.023); // 4 decimale po državi
  assert.equal(by('RS').adImpressions, 3);
  assert.equal(by('FR').iapUsd, 0.99); // država kupca, iako igrač igra iz US
  assert.equal(by('US').iapUsd, 1.5);
  assert.equal(by('US').payers, 1);
  assert.equal(by('DE').admobEarnings, 1);
  assert.equal(by('DE').players, 0);
  assert.equal(by('AT').players, 1);

  const o = (await admin('GET', '/stats/overview?days=7')).body;
  assert.equal(o.money.ads.admob.earnings, 3.5);
  assert.equal(o.money.ads.admob.impressions, 600);
  assert.equal(o.money.ads.admob.ecpm, 5.83);
  assert.equal(o.money.ads.admob.matchRate, 91.4);
  assert.equal(o.money.ads.revenue.impressions, 3);
  assert.equal(o.adCurrency, 'EUR');
  assert.equal(o.series.at(-1).admobEarnings, 3.5);
  assert.ok(o.countries.top.some((t: any) => t.country === 'BA'));

  // filter igrača po državi
  const list = (await admin('GET', '/stats/players?country=BA')).body;
  assert.equal(list.total, 1);
  assert.equal(list.rows[0].country, 'BA');
});

test('AdMob bez podešavanja: ne radi ništa, status nije povezan', async () => {
  // drugi server u istom procesu ne ide (Colyseus matchMaker je jedan po procesu), pa direktno servis
  const svc = new AdmobReportService(server.db, undefined, fakeFetch);
  const before = admobCalls.length;
  assert.deepEqual(svc.status(), { connected: false, last: null });
  assert.deepEqual(await svc.sync(), { ok: false, error: 'NOT_CONFIGURED' });
  svc.start();
  assert.equal(admobCalls.length, before);
});
