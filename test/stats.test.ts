import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_ECONOMY_RULES as E } from '@peakspin/rules-schema';
import { createServer } from '../src/app';
import { ActivityService, normalizePath, playGame, wonOf } from '../src/activity';
import { testDatabase } from './db';

const HTTP = 'http://127.0.0.1:25932';
let server: Awaited<ReturnType<typeof createServer>>;

before(async () => {
  const { db } = await testDatabase('stats');
  server = await createServer({ gamePort: 25931, httpPort: 25932, host: '127.0.0.1', adminToken: 'test-token', devRewards: true, revenueCatWebhookAuth: 'test-webhook' }, { db });
  await server.listen();
});
after(async () => {
  await server.close();
  await server.db.$disconnect();
});

const call = async (method: string, path: string, body?: unknown, token?: string, headers: Record<string, string> = {}) => {
  const res = await fetch(`${HTTP}${path}`, {
    method,
    headers: { ...(body !== undefined && typeof body !== 'string' ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as any };
};
const admin = (path: string) => call('GET', `/admin${path}`, undefined, undefined, { 'x-admin-token': 'test-token' });
const guest = async () => {
  const g = (await call('POST', '/auth/guest', {})).body;
  const me = (await call('GET', '/me', undefined, g.accessToken)).body;
  return { token: g.accessToken as string, id: (me.player?.id ?? me.id) as string };
};

test('pomoćne: put stranice, igra po načinu, pobjeda', () => {
  assert.equal(normalizePath('/bs/games/peaks?x=1#a'), '/bs/games/peaks/');
  assert.equal(normalizePath('/bs/'), '/bs/');
  assert.equal(normalizePath('https://evil/'), null);
  assert.equal(normalizePath('/<script>'), null);
  assert.equal(playGame('mahjong'), 'peaks-mahjong');
  assert.equal(playGame('peaks', 'golf'), 'peaks-golf');
  assert.equal(playGame('peaks', 'tripeaks'), 'peaks');
  assert.equal(playGame('freecell'), 'freecell');
  assert.equal(wonOf({ cleared: false }), false);
  assert.equal(wonOf({ solved: true }), true);
  assert.equal(wonOf({}), null);
});

test('hello: platforma, ulasci po danu i puls; bez tokena 401', async () => {
  const g = await guest();
  assert.equal((await call('POST', '/hello', { platform: 'android' })).status, 401);
  assert.equal((await call('POST', '/hello', { platform: 'android', appVersion: '1.2.0', open: true }, g.token)).status, 200);
  await call('POST', '/hello', { platform: 'android' }, g.token); // puls: ne broji se kao ulazak
  await call('POST', '/hello', { open: true }, g.token);
  const p = await server.db.player.findUniqueOrThrow({ where: { id: g.id } });
  assert.equal(p.platform, 'android');
  assert.equal(p.appVersion, '1.2.0');
  const d = await server.db.playerDay.findMany({ where: { playerId: g.id } });
  assert.equal(d.length, 1);
  assert.equal(d[0]!.opens, 2);
  assert.equal(d[0]!.platform, 'android');
  // nepoznata platforma se ne upisuje
  await call('POST', '/hello', { platform: 'windows', open: true }, g.token);
  assert.equal((await server.db.player.findUniqueOrThrow({ where: { id: g.id } })).platform, 'android');
});

test('web: pregledi, jedinstveni posjetioci i izvori; botovi se ne broje; IP se ne čuva', async () => {
  const ua = { 'user-agent': 'Mozilla/5.0 (Test) Chrome/130' };
  // sendBeacon šalje text/plain
  assert.equal((await call('POST', '/web/hit', JSON.stringify({ path: '/bs/', ref: 'https://www.google.com/search?q=peakspin' }), undefined, { ...ua, 'content-type': 'text/plain' })).status, 204);
  await call('POST', '/web/hit', { path: '/bs/' }, undefined, ua);
  await call('POST', '/web/hit', { path: '/bs/games/peaks/', ref: 'http://localhost:3200/bs/' }, undefined, { ...ua, origin: 'http://localhost:3200' });
  await call('POST', '/web/hit', { path: '/bs/' }, undefined, { 'user-agent': 'Googlebot/2.1' });
  assert.equal((await call('POST', '/web/hit', { path: 'javascript:alert(1)' }, undefined, ua)).status, 204);

  const rows = await server.db.webDay.findMany();
  const all = rows.find((r) => r.path === '*')!;
  assert.equal(all.views, 3);
  assert.equal(all.visitors, 1, 'isti IP + UA = jedan posjetilac');
  assert.equal(rows.find((r) => r.path === '/bs/')!.views, 2);
  assert.equal(rows.find((r) => r.path === '/bs/')!.visitors, 1);
  const refs = await server.db.webReferrer.findMany();
  assert.equal(refs.find((r) => r.host === 'google.com')?.views, 1);
  assert.equal(refs.find((r) => r.host === 'direct')?.views, 1);
  assert.ok(!refs.some((r) => r.host === 'localhost'), 'klik unutar stranice nije izvor');
  // istovremene posjete istog posjetioca (bez greške, jedan posjetilac)
  const ua2 = { 'user-agent': 'Mozilla/5.0 (Drugi) Firefox/140' };
  const res = await Promise.all([0, 1, 2, 3].map(() => call('POST', '/web/hit', { path: '/en/' }, undefined, ua2)));
  assert.ok(res.every((r) => r.status === 204));
  const en = (await server.db.webDay.findMany()).find((r) => r.path === '/en/')!;
  assert.deepEqual([en.views, en.visitors], [4, 1]);
  const v = await server.db.webVisitor.findMany();
  assert.ok(v.every((x) => !x.hash.includes('127.0.0.1')));
});

test('novac i prodavnica: reklame, kupovine sa cijenom, povrat, pritisci dugmadi', async () => {
  const g = await guest();
  await call('POST', '/hello', { platform: 'ios', open: true }, g.token);
  assert.equal((await call('POST', '/ads/shown', { kind: 'interstitial' }, g.token)).status, 200);
  await call('POST', '/ads/dev-reward', { kind: 'hints' }, g.token);
  // pritisci: dva puta noAds, jednom energija za coinse; otvaranje iz kampanje
  assert.equal((await call('POST', '/shop/events', { events: [{ key: 'open:campaign', n: 1 }, { key: 'tap:store:noAds', n: 2 }, { key: 'tap:coins:energy1', n: 1 }] }, g.token)).status, 200);
  assert.equal((await call('POST', '/shop/events', { events: [{ key: 'tap:<x>', n: 1 }] }, g.token)).status, 400);
  // prava kupovina (webhook sa cijenom) i povrat druge
  const buy = (tx: string, type = 'NON_RENEWING_PURCHASE') =>
    call('POST', '/iap/webhook', { event: { type, app_user_id: g.id, product_id: E.store.noAds.productId, transaction_id: tx, price: 2.99, price_in_purchased_currency: 2.79, currency: 'EUR', store: 'APP_STORE', environment: 'PRODUCTION' } }, undefined, { authorization: 'test-webhook' });
  assert.equal((await buy('tx-a')).status, 200);
  await call('POST', '/iap/webhook', { event: { type: 'NON_RENEWING_PURCHASE', app_user_id: g.id, product_id: E.store.hints5.productId, transaction_id: 'tx-b', price: 0.99, store: 'APP_STORE' } }, undefined, { authorization: 'test-webhook' });
  await buy('tx-b', 'REFUND');
  await call('POST', '/iap/dev-purchase', { productId: E.store.energy10.productId }, g.token);

  const ov = (await admin('/stats/overview?days=7')).body;
  assert.equal(ov.money.iap.usd, 2.99, 'vraćena kupovina se ne računa');
  assert.equal(ov.money.iap.refunds, 1);
  assert.equal(ov.money.iap.test, 1);
  assert.equal(ov.money.iap.payers, 1);
  assert.equal(ov.money.ads.interstitials, 1);
  assert.equal(ov.money.ads.rewarded.hints, 1);
  assert.equal(ov.shop.opens[0].from, 'campaign');
  const noAds = ov.shop.taps.find((t: any) => t.key === 'store:noAds');
  assert.deepEqual([noAds.n, noAds.players, noAds.done], [2, 1, 1]);
  assert.equal(ov.shop.taps.find((t: any) => t.key === 'coins:energy1').done, 0);
  assert.ok(ov.platforms.all.ios >= 1);

  const p = (await admin(`/stats/players/${g.id}`)).body;
  assert.equal(p.platform, 'ios');
  assert.equal(p.money.allTime.iap.usd, 2.99);
  assert.equal(p.money.purchases.length, 3);
  assert.ok(p.money.purchases.find((x: any) => x.transactionId === 'tx-b').refundedAt);
  assert.equal(p.money.shop.taps.find((t: any) => t.key === 'store:noAds').n, 2);
  assert.equal(p.activity.days[0].interstitials, 1);

  const list = (await admin('/stats/players?sort=spent')).body;
  assert.equal(list.rows[0].id, g.id);
  assert.equal(list.rows[0].spentUsd, 2.99);
});

test('partije: broje se jednom po otisku; pregled po igri i najaktivniji igrači; igrač i kampanje', async () => {
  const g = await guest();
  const a = new ActivityService(server.db, 'x');
  await a.played(g.id, { game: 'freecell', mode: 'solo', won: true, score: 900, ref: 'r1' });
  await a.played(g.id, { game: 'freecell', mode: 'solo', won: true, score: 900, ref: 'r1' }); // isti rezultat poslan ponovo
  await a.played(g.id, { game: 'peaks-golf', mode: 'race', won: false, score: 120, ref: 'r2' });
  const ov = (await admin('/stats/overview?days=30')).body;
  const fc = ov.games.find((x: any) => x.game === 'freecell');
  assert.equal(fc.plays, 1);
  assert.equal(fc.wins, 1);
  assert.equal(ov.series.at(-1).games >= 2, true);
  assert.equal(ov.hoursUtc.length, 24);
  assert.ok(ov.topPlayers.some((p: any) => p.id === g.id));
  assert.ok(ov.active.today >= 1);

  const p = (await admin(`/stats/players/${g.id}`)).body;
  assert.equal(p.games.length, 2);
  assert.equal(p.recent[0].game, 'peaks-golf');
  assert.equal(p.campaigns.length, 12); // sve igre sa kampanjom, i Slagalica, Ne ljuti se, Saće, Pet u nizu i Iks-oks
  assert.ok(p.campaigns.every((c: any) => c.cleared === 0 && c.levels > 0));

  const search = (await admin(`/stats/players?q=guest${p.guestNumber}`)).body;
  assert.equal(search.total, 1);
  assert.equal(search.rows[0].games, 2);
  assert.equal((await admin('/stats/players/nije-id')).status, 404);
  assert.equal((await call('GET', '/admin/stats/overview')).status, 401);
});
