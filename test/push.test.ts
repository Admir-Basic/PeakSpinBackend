import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../src/app';
import { currentRewardRules } from '../src/rewards';
import type { PushMessage, PushPlatform, SendResult } from '../src/push';
import { testDatabase } from './db';

const HTTP = 'http://127.0.0.1:26022';
const codes = new Map<string, string>();
/** poslano: platforma, token, poruka */
const sent: { platform: PushPlatform; token: string; msg: PushMessage }[] = [];
/** token koji "store" odbija (aplikacija obrisana) */
const dead = new Set<string>();
let server: Awaited<ReturnType<typeof createServer>>;

before(async () => {
  const { db } = await testDatabase('push');
  server = await createServer(
    { gamePort: 26021, httpPort: 26022, host: '127.0.0.1', adminToken: 'test-token' },
    {
      db,
      mailer: { sendLoginCode: async (e, c) => void codes.set(e, c) },
      pushTransport: {
        configured: { android: true, ios: true },
        async send(platform, token, msg): Promise<SendResult> {
          if (dead.has(token)) return 'invalid';
          sent.push({ platform, token, msg });
          return 'ok';
        },
      },
    },
  );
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

async function user(nick: string) {
  const g = (await call('POST', '/auth/guest', {})).body;
  const email = `${nick.toLowerCase()}@example.com`;
  await call('POST', '/auth/email/start', { email });
  const s = (await call('POST', '/auth/email/verify', { email, code: codes.get(email) }, g.accessToken)).body;
  await call('PATCH', '/me', { nickname: nick }, s.accessToken);
  const r = (await call('POST', '/auth/refresh', { refreshToken: s.refreshToken })).body;
  return { id: r.player.id as string, token: r.accessToken as string };
}
const tok = (s: string) => s.padEnd(40, 'x');
/** obavijesti idu bez čekanja odgovora: sačekaj da stignu */
const settle = () => new Promise((r) => setTimeout(r, 300));

test('push: token, prijatelji, poziv u sobu na jeziku igrača, obrisan token', async () => {
  const [ana, bob] = [await user('Ana'), await user('Bob')];
  assert.equal((await call('POST', '/push/token', { platform: 'android', token: tok('ana') })).status, 401);
  assert.equal((await call('POST', '/push/token', { platform: 'web', token: tok('ana') }, ana.token)).status, 400);
  assert.equal((await call('POST', '/push/token', { platform: 'android', token: tok('ana'), lang: 'bs' }, ana.token)).status, 200);
  assert.equal((await call('POST', '/push/token', { platform: 'ios', token: tok('bob'), lang: 'en' }, bob.token)).status, 200);

  sent.length = 0;
  await call('POST', '/friends', { nickname: 'Bob' }, ana.token);
  await settle();
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.platform, 'ios');
  assert.equal(sent[0]!.msg.title, 'New friend request');
  assert.match(sent[0]!.msg.body, /Ana/);

  sent.length = 0;
  await call('POST', `/friends/${ana.id}/accept`, {}, bob.token);
  await settle();
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.token, tok('ana'));
  assert.equal(sent[0]!.msg.body, 'Bob i ti ste sada prijatelji.');

  sent.length = 0;
  assert.equal((await call('POST', `/friends/${bob.id}/invite`, { gameId: 'blockfit', roomCode: 'ABCD' }, ana.token)).status, 200);
  await settle();
  assert.equal(sent[0]?.msg.body, 'Ana invites you to play Block Fit.');
  assert.equal(sent[0]?.msg.data?.route, 'social');

  // store odbije token: briše se
  dead.add(tok('bob'));
  await call('POST', `/friends/${bob.id}/invite`, { gameId: 'peaks', roomCode: 'ABCD' }, ana.token);
  await settle();
  assert.equal(await server.db.pushToken.count({ where: { playerId: bob.id } }), 0);

  // isključene obavijesti: token se briše samo za svog igrača
  assert.equal((await call('DELETE', '/push/token', { token: tok('ana') }, bob.token)).status, 200);
  assert.equal(await server.db.pushToken.count({ where: { playerId: ana.id } }), 1);
  await call('DELETE', '/push/token', { token: tok('ana') }, ana.token);
  assert.equal(await server.db.pushToken.count({ where: { playerId: ana.id } }), 0);
});

test('push: puna energija jednom po punjenju, ne dok je igrač u aplikaciji', async () => {
  const cid = await user('Cid');
  await call('POST', '/push/token', { platform: 'android', token: tok('cid') }, cid.token);
  const e = currentRewardRules().economy;
  const period = e.energyRegenMinutes * 60_000;
  const now = Date.now();
  // potrošio 2 ⚡ i napunila se prije 5 min; u aplikaciji nije 10 min
  await server.db.player.update({ where: { id: cid.id }, data: { energy: e.energyMax - 2, energyAt: new Date(now - 2 * period - 5 * 60_000), lastSeenAt: new Date(now - 10 * 60_000) } });
  sent.length = 0;
  assert.equal(await server.push.energyTick(now), 1);
  assert.equal(sent[0]?.msg.title, 'Energija je puna ⚡');
  assert.equal(await server.push.energyTick(now + 60_000), 0, 'isto punjenje ne šalje dvaput');

  // još se puni: ništa
  await server.db.player.update({ where: { id: cid.id }, data: { energy: e.energyMax - 3, energyAt: new Date(now - 2 * period) } });
  assert.equal(await server.push.energyTick(now), 0);
  // napunila se, ali igrač je upravo u aplikaciji
  await server.db.player.update({ where: { id: cid.id }, data: { energyAt: new Date(now - 3 * period - 60_000), lastSeenAt: new Date(now - 30_000) } });
  assert.equal(await server.push.energyTick(now), 0);
});

test('push: dashboard stanje i slanje', async () => {
  const dan = await user('Dan');
  await call('POST', '/push/token', { platform: 'android', token: tok('dan1'), lang: 'en' }, dan.token);
  await call('POST', '/push/token', { platform: 'ios', token: tok('dan2') }, dan.token);
  const st = (await call('GET', '/admin/push', undefined, undefined, true)).body;
  assert.deepEqual(st.configured, { android: true, ios: true });
  assert.ok(st.tokens.android >= 1 && st.tokens.ios >= 1);

  assert.equal((await call('POST', '/admin/push/send', { target: 'all', title: { bs: '' }, body: { bs: 'x' } }, undefined, true)).status, 422);
  assert.equal((await call('POST', '/admin/push/send', { target: 'player', title: { bs: 'a' }, body: { bs: 'b' } }, undefined, true)).status, 422);

  sent.length = 0;
  const r = (await call('POST', '/admin/push/send', { target: 'player', playerId: dan.id, title: { bs: 'Novo', en: 'New' }, body: { bs: 'Stigla je Slagalica', en: '' } }, undefined, true)).body;
  assert.equal(r.sent, 2);
  const en = sent.find((s) => s.token === tok('dan1'));
  assert.equal(en?.msg.title, 'New');
  assert.equal(en?.msg.body, 'Stigla je Slagalica', 'prazan en tekst = bs');

  sent.length = 0;
  const ios = (await call('POST', '/admin/push/send', { target: 'ios', title: { bs: 'a' }, body: { bs: 'b' } }, undefined, true)).body;
  assert.ok(ios.sent >= 1);
  assert.ok(sent.every((s) => s.platform === 'ios'));
});
