import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_ECONOMY_RULES as E, chapterStars, levelFromXp, passMonth, storeValueEur } from '@peakspin/rules-schema';
import { createServer } from '../src/app';
import { GiftService } from '../src/gifts';
import { RewardService } from '../src/rewards';
import { testDatabase } from './db';

/** PLAN A19: besplatan pokušaj, puna ⚡ na novom nivou, dnevni poklon, početni paket na rok, sezonska propusnica. */
const HTTP = 'http://127.0.0.1:26072';
let server: Awaited<ReturnType<typeof createServer>>;
let rewards: RewardService;

before(async () => {
  const { db } = await testDatabase('a19');
  server = await createServer({ gamePort: 26071, httpPort: 26072, host: '127.0.0.1', adminToken: 'test-token' }, { db });
  await server.listen();
  rewards = new RewardService(server.db);
});
after(async () => {
  await server.close();
  await server.db.$disconnect();
});

const call = async (method: string, path: string, body?: unknown, token?: string) => {
  const res = await fetch(`${HTTP}${path}`, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as any };
};
const guest = async () => {
  const g = (await call('POST', '/auth/guest', {})).body;
  const me = (await call('GET', '/me', undefined, g.accessToken)).body;
  return { token: g.accessToken as string, id: (me.player?.id ?? me.id) as string, wallet: me.wallet };
};
const spend = (token: string, levelId: string) => call('POST', '/energy/spend', { kind: 'campaign', game: 'peaks', levelId }, token);

test('A19.1: poslije 3 neuspjeha zaredom pokušaj je besplatan, pa brojanje kreće ispočetka', async () => {
  const g = await guest();
  for (let i = 0; i < E.freeRetryAfterFails; i++) {
    assert.equal((await call('GET', '/energy/free?game=peaks&levelId=lv-a', undefined, g.token)).body.free, false);
    assert.ok((await spend(g.token, 'lv-a')).body.ticket);
  }
  // drugi nivo se ne miješa
  assert.equal((await call('GET', '/energy/free?game=peaks&levelId=lv-b', undefined, g.token)).body.free, false);
  assert.equal((await call('GET', '/energy/free?game=peaks&levelId=lv-a', undefined, g.token)).body.free, true);
  const before = (await call('GET', '/me', undefined, g.token)).body.wallet.energy;
  const free = await spend(g.token, 'lv-a');
  assert.equal(free.status, 200);
  assert.equal(free.body.free, true);
  assert.equal(free.body.ticket, null);
  assert.equal(free.body.wallet.energy, before, 'besplatan pokušaj ne skida ⚡');
  // poslije besplatnog opet se plaća
  const paid = await spend(g.token, 'lv-a');
  assert.ok(paid.body.ticket);
  assert.equal(paid.body.free, undefined);
});

test('A19.2: novi nivo igrača napuni energiju do maksimuma (jednom po nivou)', async () => {
  const g = await guest();
  for (let i = 0; i < 4; i++) await spend(g.token, `lvl-${i}`);
  const low = (await call('GET', '/me', undefined, g.token)).body.wallet.energy;
  assert.ok(low < E.energyMax);
  const r = await rewards.grant(g.id, 'solo', 'xp-test-1', [{ coins: 0, xp: 99, reason: 'test' }]);
  assert.equal(r.wallet.level, 1);
  assert.equal(r.wallet.energy, low, 'bez novog nivoa nema punjenja');
  const up = await rewards.grant(g.id, 'solo', 'xp-test-2', [{ coins: 0, xp: 1, reason: 'test' }]);
  assert.equal(up.wallet.level, 2);
  assert.equal(levelFromXp(100).level, 2);
  assert.equal(up.wallet.energy, E.energyMax);
});

test('A19.4: dnevni poklon jednom dnevno, preskočen dan ne briše niz', async () => {
  const g = await guest();
  const s0 = (await call('GET', '/gift', undefined, g.token)).body;
  assert.equal(s0.enabled, true);
  assert.equal(s0.day, 0);
  assert.equal(s0.claimedToday, false);
  assert.equal(s0.days.length, 7);
  const c = await call('POST', '/gift/claim', undefined, g.token);
  assert.equal(c.status, 200);
  assert.equal(c.body.day, 0);
  assert.equal(c.body.wallet.coins, g.wallet.coins + E.dailyGift.days[0]!.coins);
  const again = await call('POST', '/gift/claim', undefined, g.token);
  assert.equal(again.status, 409);
  assert.equal(again.body.error, 'ALREADY_CLAIMED');
  const s1 = (await call('GET', '/gift', undefined, g.token)).body;
  assert.equal(s1.claimedToday, true);
  assert.equal(s1.day, 0);
  // tri dana kasnije (preskočena dva): sljedeći dan u kalendaru je drugi, ne prvi
  const svc = new GiftService(server.db, rewards);
  const later = Date.now() + 3 * 86_400_000;
  assert.equal((await svc.giftStatus(g.id, later)).day, 1);
  const d2 = await svc.claimGift(g.id, later);
  assert.equal(d2.day, 1);
  assert.equal(d2.gift.energy, E.dailyGift.days[1]!.energy);
});

test('A19.5: početni paket ima rok od naloga i stvaran popust', async () => {
  const g = await guest();
  assert.ok(g.wallet.starterMs > (E.starterHours - 1) * 3_600_000 && g.wallet.starterMs <= E.starterHours * 3_600_000);
  const value = storeValueEur(E.store.starter);
  assert.ok(value > 9, `vrijednost ${value} €`);
});

test('A19.6: propusnica: XP u mjesecu otvara stepenice, plaćeni red za coinse', async () => {
  const g = await guest();
  const s0 = (await call('GET', '/pass', undefined, g.token)).body;
  assert.equal(s0.month, passMonth(Date.now()).month);
  assert.equal(s0.reached, 0);
  assert.equal(s0.premium, false);
  assert.equal(s0.tiers.length, E.pass.tiers.length);
  assert.equal((await call('POST', '/pass/claim', { tier: 0, track: 'free' }, g.token)).body.error, 'NOT_REACHED');

  await rewards.grant(g.id, 'solo', 'pass-xp', [{ coins: 0, xp: E.pass.xpPerTier * 2 + 10, reason: 'test' }]);
  const all = await call('POST', '/pass/claim', {}, g.token);
  assert.equal(all.status, 200);
  assert.equal(all.body.gifts.length, 2, 'dvije besplatne stepenice');
  assert.deepEqual(all.body.status.claimed.free.sort(), [0, 1]);
  assert.equal((await call('POST', '/pass/claim', { tier: 0, track: 'premium' }, g.token)).body.error, 'NOT_PREMIUM');

  assert.equal((await call('POST', '/pass/buy', { requestId: 'pass-buy-01' }, g.token)).body.error, 'NOT_ENOUGH_COINS');
  await rewards.grant(g.id, 'admin-gift' as never, 'coins-for-pass', [{ coins: E.pass.coins, xp: 0, reason: 'test' }]);
  const coins = (await call('GET', '/me', undefined, g.token)).body.wallet.coins;
  const buy = await call('POST', '/pass/buy', { requestId: 'pass-buy-02' }, g.token);
  assert.equal(buy.status, 200);
  assert.equal(buy.body.wallet.coins, coins - E.pass.coins);
  assert.equal((await call('POST', '/pass/buy', { requestId: 'pass-buy-03' }, g.token)).body.error, 'ALREADY_OWNED');

  const prem = await call('POST', '/pass/claim', { tier: 1, track: 'premium' }, g.token);
  assert.equal(prem.status, 200);
  assert.equal(prem.body.gifts.length, 1);
  const st = (await call('GET', '/pass', undefined, g.token)).body;
  assert.equal(st.premium, true);
  assert.deepEqual(st.claimed.premium, [1]);
  assert.equal((await call('POST', '/pass/claim', { tier: 1, track: 'premium' }, g.token)).body.error, 'ALREADY_CLAIMED');
});

test('A19.3: zvjezdice poglavlja (najviše onoliko ★ koliko nivo ima ciljeva)', () => {
  const goal = { metric: 'score', op: 'gte', value: 1 } as never;
  const ch = { levels: [{ id: 'a', goals: [goal, goal, goal] }, { id: 'b', goals: [goal] }] } as never;
  assert.deepEqual(chapterStars(ch, {}), { have: 0, max: 4 });
  assert.deepEqual(chapterStars(ch, { a: { levelId: 'a', levelVersion: 1, stars: 3, bestScore: 1 }, b: { levelId: 'b', levelVersion: 1, stars: 1, bestScore: 1 } }), { have: 4, max: 4 });
});
