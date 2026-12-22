import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { DEFAULT_ECONOMY_RULES as E, isUnlimitedForever } from '@peakspin/rules-schema';
import { createServer } from '../src/app';
import { testDatabase } from './db';

const HTTP = 'http://127.0.0.1:25922';
let server: Awaited<ReturnType<typeof createServer>>;
// lažni AdMob ključ: server ga dobije umjesto Googleovih javnih ključeva
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const KEY_ID = '3335741209';

before(async () => {
  const { db } = await testDatabase('monetization');
  server = await createServer(
    { gamePort: 25921, httpPort: 25922, host: '127.0.0.1', adminToken: 'test-token', devRewards: true, revenueCatWebhookAuth: 'test-webhook' },
    { db, admobKeys: async () => new Map<string, KeyObject>([[KEY_ID, publicKey]]) },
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
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as any };
};
const guest = async () => {
  const g = (await call('POST', '/auth/guest', {})).body;
  const me = (await call('GET', '/me', undefined, g.accessToken)).body;
  return { token: g.accessToken as string, id: (me.player?.id ?? me.id) as string, wallet: me.wallet };
};
const ssv = (userId: string, kind: string, tx: string) => {
  const msg = `ad_network=5450213213286189855&ad_unit=1234567890&custom_data=${kind}&reward_amount=1&reward_item=Reward&timestamp=1700000000000&transaction_id=${tx}&user_id=${userId}`;
  const sig = sign('sha256', Buffer.from(msg), { key: privateKey, dsaEncoding: 'der' }).toString('base64url');
  return `/ads/ssv?${msg}&signature=${sig}&key_id=${KEY_ID}`;
};

test('reklame: SSV sa ispravnim potpisom daje ⚡ (ads.energyAmount) jednom po transakciji; lažan potpis 400', async () => {
  const g = await guest();
  await server.db.player.update({ where: { id: g.id }, data: { energy: 1, energyAt: new Date() } });
  const ok = await call('GET', ssv(g.id, 'energy', 'tx-1'));
  assert.equal(ok.status, 200);
  assert.equal(ok.body.granted, true);
  const again = await call('GET', ssv(g.id, 'energy', 'tx-1'));
  assert.equal(again.body.granted, false, 'AdMob ponovi poziv: ništa novo');
  const me = (await call('GET', '/me', undefined, g.token)).body;
  assert.equal(me.wallet.energy, 1 + E.ads.energyAmount);

  const forged = ssv(g.id, 'energy', 'tx-2').replace('custom_data=energy', 'custom_data=hints');
  assert.equal((await call('GET', forged)).status, 400, 'izmijenjen query = pogrešan potpis');
  assert.equal((await call('GET', '/ads/ssv?user_id=x&signature=abc&key_id=1')).status, 400);
  const st = (await call('GET', '/ads/status', undefined, g.token)).body;
  assert.equal(st.remaining.energy, E.ads.energyPerDay - 1);
});

test('reklame: dnevni limit pomoći i udvostručeni coinsi zadnje partije (jednom po partiji)', async () => {
  const g = await guest();
  for (let i = 0; i < E.ads.hintsPerDay; i++) assert.equal((await call('POST', '/ads/dev-reward', { kind: 'hints' }, g.token)).body.granted, true);
  const over = await call('POST', '/ads/dev-reward', { kind: 'hints' }, g.token);
  assert.equal(over.body.granted, false, 'limit');
  assert.equal(over.body.wallet.hints, g.wallet.hints + E.ads.hintsPerDay);

  assert.equal((await call('POST', '/ads/dev-reward', { kind: 'coins2x' }, g.token)).body.granted, false, 'nema partije za udvostručiti');
  await server.db.rewardLedger.create({ data: { playerId: g.id, source: 'solo', sourceId: 'seed-x', coins: 50, xp: 10, reason: 'finished' } });
  await server.db.player.update({ where: { id: g.id }, data: { coins: 50 } });
  const d = await call('POST', '/ads/dev-reward', { kind: 'coins2x' }, g.token);
  assert.equal(d.body.granted, true);
  assert.equal(d.body.wallet.coins, 100);
  assert.equal((await call('POST', '/ads/dev-reward', { kind: 'coins2x' }, g.token)).body.granted, false, 'ista partija samo jednom');
});

test('IAP: webhook upiše proizvod iz kataloga jednom; Bez reklama i povrat novca', async () => {
  const g = await guest();
  const hook = (type: string, product: string, tx: string, auth = 'test-webhook') => call('POST', '/iap/webhook', { api_version: '1.0', event: { type, app_user_id: g.id, product_id: product, transaction_id: tx } }, undefined, { authorization: auth });
  assert.equal((await hook('INITIAL_PURCHASE', 'peakspin_hints_5', 'gp-1', 'pogresno')).status, 401);
  assert.equal((await hook('NON_RENEWING_PURCHASE', 'peakspin_hints_5', 'gp-1')).body.done, 'granted');
  assert.equal((await hook('NON_RENEWING_PURCHASE', 'peakspin_hints_5', 'gp-1')).body.done, 'ignored', 'ista transakcija');
  assert.equal((await hook('INITIAL_PURCHASE', 'nepoznat', 'gp-x')).body.done, 'ignored');
  let me = (await call('GET', '/me', undefined, g.token)).body;
  assert.equal(me.wallet.hints, g.wallet.hints + 5);
  assert.equal(me.wallet.noAds, false);

  assert.equal((await hook('INITIAL_PURCHASE', 'peakspin_no_ads', 'gp-2')).body.done, 'granted');
  me = (await call('GET', '/me', undefined, g.token)).body;
  assert.equal(me.wallet.noAds, true);
  assert.equal((await hook('CANCELLATION', 'peakspin_no_ads', 'gp-2')).body.done, 'refunded');
  me = (await call('GET', '/me', undefined, g.token)).body;
  assert.equal(me.wallet.noAds, false, 'povrat ukine Bez reklama');

  // početni paket: jednom po nalogu, daje i Bez reklama
  assert.equal((await hook('INITIAL_PURCHASE', 'peakspin_starter', 'gp-3')).body.done, 'granted');
  assert.equal((await hook('INITIAL_PURCHASE', 'peakspin_starter', 'gp-4')).body.done, 'ignored', 'drugi put ne');
  me = (await call('GET', '/me', undefined, g.token)).body;
  assert.equal(me.wallet.noAds, true);
  assert.equal(me.wallet.energy, E.energyMax + E.store.starter.energy);
  // povrat 5 💡 ne dira Bez reklama iz početnog paketa
  assert.equal((await hook('CANCELLATION', 'peakspin_hints_5', 'gp-1')).body.done, 'refunded');
  me = (await call('GET', '/me', undefined, g.token)).body;
  assert.equal(me.wallet.noAds, true);
  assert.equal(me.wallet.hints, g.wallet.hints + E.store.starter.hints);
});

test('neograničena energija: kampanja i online ne troše dok traje', async () => {
  const g = await guest();
  const r = await call('POST', '/iap/dev-purchase', { productId: 'peakspin_unlimited_1h' }, g.token);
  assert.equal(r.body.granted, true);
  assert.ok(r.body.wallet.energyUnlimitedMs > 59 * 60_000);
  const s = await call('POST', '/energy/spend', { kind: 'campaign', game: 'peaks', levelId: 'proto-1' }, g.token);
  assert.equal(s.body.ticket, null);
  assert.equal(s.body.wallet.energy, E.energyMax, 'ništa skinuto');
  // za coinse: dodaje se na preostalo
  await server.db.player.update({ where: { id: g.id }, data: { coins: 5000 } });
  const b = await call('POST', '/shop/buy', { item: 'unlimited1h', requestId: 'req-unlimited-1' }, g.token);
  assert.ok(b.body.wallet.energyUnlimitedMs > 119 * 60_000);
});

test('admin: pretraga igrača, istorija, poklon i statistika ekonomije', async () => {
  const g = await guest();
  const admin = { 'x-admin-token': 'test-token' };
  const me = (await call('GET', '/me', undefined, g.token)).body;
  const found = await call('GET', `/admin/players?q=guest${me.player?.guestNumber ?? me.guestNumber}`, undefined, undefined, admin);
  assert.equal(found.status, 200);
  assert.equal(found.body[0].id, g.id);
  assert.equal((await call('GET', '/admin/players?q=x')).status, 401, 'bez admin tokena');

  const gift = await call('POST', `/admin/players/${g.id}/gift`, { coins: 500, hints: 2, energy: 3, reason: 'podrška: izgubljen napredak' }, undefined, admin);
  assert.equal(gift.body.wallet.coins, 500);
  assert.equal(gift.body.wallet.energy, E.energyMax + 3);
  const eco = await call('GET', `/admin/players/${g.id}/economy`, undefined, undefined, admin);
  assert.equal(eco.body.ledger[0].source, 'admin-gift');
  assert.equal(eco.body.ads.remaining.energy, E.ads.energyPerDay);

  const stats = await call('GET', '/admin/economy/stats?days=7', undefined, undefined, admin);
  assert.ok(stats.body.rows.some((r: any) => r.source === 'iap' && r.count > 0), 'kupovine iz prethodnih testova');
  assert.ok(stats.body.rows.some((r: any) => r.source === 'admin-gift' && r.reason === 'admin'));
  assert.ok(stats.body.payingPlayers >= 1);
});

test('IAP status: kupljeno jednom po nalogu i test kupovina u razvoju', async () => {
  const g = await guest();
  let st = (await call('GET', '/iap/status', undefined, g.token)).body;
  assert.deepEqual(st, { owned: [], devPurchases: true });
  await call('POST', '/iap/dev-purchase', { productId: 'peakspin_starter' }, g.token);
  await call('POST', '/iap/dev-purchase', { productId: 'peakspin_hints_5' }, g.token);
  st = (await call('GET', '/iap/status', undefined, g.token)).body;
  assert.deepEqual(st.owned, ['starter']);
});

test('neograničena energija: 1 dan, 30 dana i zauvijek; povrat novca je ukine', async () => {
  const g = await guest();
  const hook = (type: string, product: string, tx: string) =>
    call('POST', '/iap/webhook', { api_version: '1.0', event: { type, app_user_id: g.id, product_id: product, transaction_id: tx } }, undefined, { authorization: 'test-webhook' });
  const left = async () => (await call('GET', '/me', undefined, g.token)).body.wallet.energyUnlimitedMs as number | null;
  const DAY = 24 * 3600_000;
  assert.equal((await hook('NON_RENEWING_PURCHASE', E.store.unlimited1d.productId, 'u-1d')).body.done, 'granted');
  assert.ok((await left())! > DAY - 60_000);
  await hook('NON_RENEWING_PURCHASE', E.store.unlimited30d.productId, 'u-30d');
  assert.ok((await left())! > 31 * DAY - 60_000, '30 dana se dodaju na preostali dan');
  // povrat 30 dana skine 30 dana, dan ostaje
  await hook('REFUND', E.store.unlimited30d.productId, 'u-30d');
  const afterRefund = (await left())!;
  assert.ok(afterRefund > DAY - 120_000 && afterRefund <= DAY, String(afterRefund));
  // zauvijek
  await hook('NON_RENEWING_PURCHASE', E.store.unlimitedForever.productId, 'u-forever');
  assert.ok(isUnlimitedForever(await left()));
  const s = await call('POST', '/energy/spend', { kind: 'campaign', game: 'peaks', levelId: 'proto-1' }, g.token);
  assert.equal(s.body.ticket, null, 'ništa se ne skida');
  assert.ok((await call('GET', '/iap/status', undefined, g.token)).body.owned.includes('unlimitedForever'), 'jednom po nalogu');
  await hook('REFUND', E.store.unlimitedForever.productId, 'u-forever');
  assert.equal(await left(), null, 'vraćen novac: zauvijek ukinuto');
});

test('paketi coinsa: kupovina doda coinse, povrat skine (ne ispod 0)', async () => {
  const g = await guest();
  const hook = (type: string, product: string, tx: string) =>
    call('POST', '/iap/webhook', { api_version: '1.0', event: { type, app_user_id: g.id, product_id: product, transaction_id: tx } }, undefined, { authorization: 'test-webhook' });
  const coins = async () => (await call('GET', '/me', undefined, g.token)).body.wallet.coins as number;
  const before = await coins();
  assert.equal((await hook('NON_RENEWING_PURCHASE', E.store.coinsMedium.productId, 'c-1')).body.done, 'granted');
  assert.equal(await coins(), before + E.store.coinsMedium.coins);
  assert.equal((await hook('NON_RENEWING_PURCHASE', E.store.coinsMedium.productId, 'c-1')).body.done, 'ignored', 'ista transakcija jednom');
  await server.db.player.update({ where: { id: g.id }, data: { coins: 500 } }); // dio je potrošen
  await hook('REFUND', E.store.coinsMedium.productId, 'c-1');
  assert.equal(await coins(), 0, 'povrat skine koliko ima');
});

test('paket teme (A12): kupovina da temu i izabere je, jednom po nalogu; povrat je skine osim ako je kupljena i za coinse', async () => {
  const g = await guest();
  const hook = (type: string, product: string, tx: string) =>
    call('POST', '/iap/webhook', { api_version: '1.0', event: { type, app_user_id: g.id, product_id: product, transaction_id: tx } }, undefined, { authorization: 'test-webhook' });
  const pid = E.store.themeIce.productId;
  assert.equal((await hook('NON_RENEWING_PURCHASE', pid, 't-1')).body.done, 'granted');
  let me = (await call('GET', '/me', undefined, g.token)).body;
  assert.deepEqual(me.wallet.themes, ['ice']);
  assert.equal(me.wallet.theme, 'ice');
  assert.deepEqual((await call('GET', '/iap/status', undefined, g.token)).body.owned, ['themeIce']);
  assert.equal((await hook('NON_RENEWING_PURCHASE', pid, 't-2')).body.done, 'ignored', 'jednom po nalogu');
  // povrat: tema nestane, izabrana se vrati na osnovnu
  assert.equal((await hook('REFUND', pid, 't-1')).body.done, 'refunded');
  me = (await call('GET', '/me', undefined, g.token)).body;
  assert.deepEqual(me.wallet.themes, []);
  assert.equal(me.wallet.theme, 'classic');

  // kupljena i za coinse: povrat store kupovine je ne skida
  const h = await guest();
  await server.db.player.update({ where: { id: h.id }, data: { coins: 5000 } });
  assert.equal((await call('POST', '/shop/theme', { theme: 'ice', requestId: 'req-theme-iap-1' }, h.token)).status, 200);
  const hook2 = (type: string, tx: string) => call('POST', '/iap/webhook', { api_version: '1.0', event: { type, app_user_id: h.id, product_id: pid, transaction_id: tx } }, undefined, { authorization: 'test-webhook' });
  assert.equal((await hook2('NON_RENEWING_PURCHASE', 't-3')).body.done, 'granted');
  await hook2('REFUND', 't-3');
  me = (await call('GET', '/me', undefined, h.token)).body;
  assert.deepEqual(me.wallet.themes, ['ice']);
  assert.equal(me.wallet.theme, 'ice');

  // osvojena (nagrada, npr. sezona) pa kupljena u storu: povrat je ne skida
  const k = await guest();
  await server.rewards.grant(k.id, 'season-prize', '2027-01:peaks', [{ coins: 0, xp: 0, themes: ['ice'], reason: 'season:test' }]);
  const hook3 = (type: string, tx: string) => call('POST', '/iap/webhook', { api_version: '1.0', event: { type, app_user_id: k.id, product_id: pid, transaction_id: tx } }, undefined, { authorization: 'test-webhook' });
  assert.equal((await hook3('NON_RENEWING_PURCHASE', 't-4')).body.done, 'granted');
  await hook3('REFUND', 't-4');
  assert.deepEqual((await call('GET', '/me', undefined, k.token)).body.wallet.themes, ['ice']);
});

test('paket više tema (A12.5): da sve teme iz paketa, izabrana ostaje; povrat skine samo teme koje nije dobio drugačije', async () => {
  const g = await guest();
  await server.db.player.update({ where: { id: g.id }, data: { coins: 10_000 } });
  // jednu temu iz paketa već ima (kupljena za coinse)
  assert.equal((await call('POST', '/shop/theme', { theme: 'autumn', requestId: 'req-pack-1' }, g.token)).status, 200);
  const hook = (type: string, tx: string) =>
    call('POST', '/iap/webhook', { api_version: '1.0', event: { type, app_user_id: g.id, product_id: E.store.themePackSeasons.productId, transaction_id: tx } }, undefined, { authorization: 'test-webhook' });
  assert.equal((await hook('NON_RENEWING_PURCHASE', 'p-1')).body.done, 'granted');
  let me = (await call('GET', '/me', undefined, g.token)).body;
  assert.deepEqual([...me.wallet.themes].sort(), ['autumn', 'ice', 'spring', 'storm']);
  assert.equal(me.wallet.theme, 'autumn', 'više novih tema: izabrana ostaje');
  assert.equal((await hook('NON_RENEWING_PURCHASE', 'p-2')).body.done, 'ignored', 'jednom po nalogu');
  // povrat: kupljena za coinse ostaje
  assert.equal((await hook('REFUND', 'p-1')).body.done, 'refunded');
  me = (await call('GET', '/me', undefined, g.token)).body;
  assert.deepEqual(me.wallet.themes, ['autumn']);
});

test('više nagrada za reklame (2026-12-21): coinsi, dupli dnevni poklon, proba teme; kupovina za novac isključena', async () => {
  const g = await guest();
  const ad = async (kind: string) => (await call('POST', '/ads/dev-reward', { kind }, g.token)).body;
  const c0 = (await call('GET', '/me', undefined, g.token)).body.wallet.coins;
  for (let i = 0; i < E.ads.coinsPerDay; i++) assert.equal((await ad('coins')).granted, true);
  const over = await ad('coins');
  assert.deepEqual([over.granted, over.wallet.coins], [false, c0 + E.ads.coinsPerDay * E.ads.coinsAmount]);

  assert.equal((await ad('gift2x')).granted, false, 'poklon još nije preuzet');
  const claimed = (await call('POST', '/gift/claim', {}, g.token)).body;
  const before = claimed.wallet;
  const twice = await ad('gift2x');
  assert.equal(twice.granted, true);
  const day1 = E.dailyGift.days[0]!;
  assert.equal(twice.wallet.coins - before.coins, day1.coins);
  assert.equal(twice.wallet.hints - before.hints, day1.hints);
  assert.equal((await ad('gift2x')).granted, false, 'jednom dnevno');

  assert.equal((await ad('theme:ice')).granted, true);
  const me = (await call('GET', '/me', undefined, g.token)).body.wallet;
  assert.ok(me.themeTrialMs.ice > 23 * 3_600_000);
  assert.equal((await ad('theme:gold')).granted, false, 'dnevni limit važi za sve teme');
  assert.equal((await call('POST', '/ads/dev-reward', { kind: 'theme:nema' }, g.token)).status, 400);
  assert.equal((await call('POST', '/ads/dev-reward', { kind: 'theme' }, g.token)).status, 400);
  assert.equal(E.storeEnabled, false);
});
