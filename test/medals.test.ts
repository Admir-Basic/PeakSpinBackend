import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_REWARD_RULES } from '@peakspin/rules-schema';
import { createServer } from '../src/app';
import { counterKey } from '../src/progress';
import { testDatabase } from './db';

const HTTP = 'http://127.0.0.1:25972';
const codes = new Map<string, string>();
let server: Awaited<ReturnType<typeof createServer>>;

before(async () => {
  const { db } = await testDatabase('medals');
  server = await createServer({ gamePort: 25971, httpPort: 25972, host: '127.0.0.1', adminToken: 'test-token' }, { db, mailer: { sendLoginCode: async (e, c) => void codes.set(e, c) } });
  await server.listen();
});
after(async () => {
  await server.close();
  await server.db.$disconnect();
});

const call = async (method: string, path: string, body?: unknown, token?: string, admin = false) => {
  const res = await fetch(`${HTTP}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(admin ? { 'x-admin-token': 'test-token' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
};

/** Registrovan igrač bez nadimka. */
async function registered(email: string) {
  const g = (await call('POST', '/auth/guest', {})).body;
  await call('POST', '/auth/email/start', { email });
  const s = (await call('POST', '/auth/email/verify', { email, code: codes.get(email) }, g.accessToken)).body;
  return { id: s.player.id as string, token: s.accessToken as string };
}

test('promjena imena: prva besplatna, druga traži kupovinu u prodavnici', async () => {
  const p = await registered('ime@example.com');
  const first = await call('PATCH', '/me', { nickname: 'Prvo' }, p.token);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.wallet.nameChanges, 0);
  // isti nadimak ne troši
  assert.equal((await call('PATCH', '/me', { nickname: 'Prvo' }, p.token)).status, 200);
  const again = await call('PATCH', '/me', { nickname: 'Drugo' }, p.token);
  assert.equal(again.status, 409);
  assert.equal(again.body.error, 'NO_NAME_CHANGE');

  // bez coinsa nema kupovine; poklon coinsa, pa "Promjena imena"
  const price = DEFAULT_REWARD_RULES.economy.shop.nameChange.coins;
  assert.equal((await call('POST', '/shop/buy', { item: 'nameChange', requestId: 'ime-kupovina-1' }, p.token)).body.error, 'NOT_ENOUGH_COINS');
  assert.equal((await call('POST', `/admin/players/${p.id}/gift`, { coins: price, reason: 'test' }, undefined, true)).status, 200);
  const buy = await call('POST', '/shop/buy', { item: 'nameChange', requestId: 'ime-kupovina-2' }, p.token);
  assert.equal(buy.status, 200, JSON.stringify(buy.body));
  assert.equal(buy.body.wallet.nameChanges, 1);
  assert.equal(buy.body.wallet.coins, 0);
  const second = await call('PATCH', '/me', { nickname: 'Drugo' }, p.token);
  assert.equal(second.status, 200);
  assert.equal(second.body.nickname, 'Drugo');
  assert.equal(second.body.wallet.nameChanges, 0);
});

test('medalje: lista po težini, dodjela i za brojač koji je već bio iznad cilja, izbor medalje za prikaz', async () => {
  const p = await registered('medalje@example.com');
  const before = (await call('GET', '/medals', undefined, p.token)).body;
  assert.ok(before.medals.length >= 16);
  assert.ok(before.medals.every((m: any) => m.earnedAt === null && ['bronze', 'silver', 'gold', 'platinum'].includes(m.tier) && m.icon));
  assert.equal(before.featured, null);
  assert.equal(await server.progress.badge(p.id), null);

  // brojači već na cilju (npr. medalja dodana poslije): GET /medals ih dodijeli
  const rules = server.progress.current.achievements;
  const games10 = rules.find((a) => a.id === 'a-games10')!;
  const race1 = rules.find((a) => a.id === 'a-race1')!;
  for (const [g, v] of [[games10, 12], [race1, 1]] as const)
    await server.db.statCounter.create({ data: { playerId: p.id, periodKey: 'all', key: counterKey(g), value: v } });
  const now = (await call('GET', '/medals', undefined, p.token)).body;
  const earned = now.medals.filter((m: any) => m.earnedAt).map((m: any) => m.id).sort();
  assert.deepEqual(earned, ['a-games10', 'a-race1']);
  assert.ok(['a-games10', 'a-race1'].includes(now.featured));
  const games100 = now.medals.find((m: any) => m.id === 'a-games100');
  assert.equal(games100.progress, 12, 'napredak ka sljedećoj medalji');
  // nagrada je stigla jednom
  const ledger = await server.db.rewardLedger.count({ where: { playerId: p.id, source: 'achievement' } });
  assert.equal(ledger, 2);
  await call('GET', '/medals', undefined, p.token);
  assert.equal(await server.db.rewardLedger.count({ where: { playerId: p.id, source: 'achievement' } }), 2);

  // izbor: samo osvojena
  assert.equal((await call('POST', '/medals/featured', { id: 'a-games100' }, p.token)).status, 409);
  const set = await call('POST', '/medals/featured', { id: 'a-race1' }, p.token);
  assert.equal(set.body.featured, 'a-race1');
  assert.deepEqual(await server.progress.badge(p.id), { id: 'a-race1', icon: race1.icon, tier: 'bronze' });
  // null = opet najbolja
  assert.equal((await call('POST', '/medals/featured', { id: null }, p.token)).body.chosen, null);

  // partija koja pređe cilj dodijeli medalju odmah (record)
  await server.progress.record(p.id, { gameId: 'peaks', score: 100, cleared: true });
  const clear5 = rules.find((a) => a.id === 'a-clear5')!;
  await server.db.statCounter.update({ where: { playerId_periodKey_key: { playerId: p.id, periodKey: 'all', key: counterKey(clear5) } }, data: { value: 4 } });
  const done = await server.progress.record(p.id, { gameId: 'peaks', score: 100, cleared: true });
  assert.ok(done.some((d) => d.id === 'a-clear5'));
});
