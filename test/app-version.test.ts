import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { compareVersions } from '../src/app-version';
import { createServer } from '../src/app';
import { testDatabase } from './db';

const HTTP = 'http://127.0.0.1:26032';
let server: Awaited<ReturnType<typeof createServer>>;

before(async () => {
  const { db } = await testDatabase('app_version');
  server = await createServer({ gamePort: 26031, httpPort: 26032, host: '127.0.0.1', adminToken: 'test-token' }, { db });
  await server.listen();
});
after(async () => {
  await server.close();
  await server.db.$disconnect();
});

const admin = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${HTTP}/admin${path}`, {
    method,
    headers: { 'x-admin-token': 'test-token', ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as any };
};
const check = async (platform: string, version: string) => (await fetch(`${HTTP}/app/version?platform=${platform}&version=${version}`).then((r) => r.json())) as any;

test('verzije: poređenje po brojevima', () => {
  assert.equal(compareVersions('1.2', '1.2.0'), 0);
  assert.equal(compareVersions('1.2', '1.10'), -1);
  assert.equal(compareVersions('2.0', '1.99.9'), 1);
});

test('verzija aplikacije: bez postavke sve radi, pa ažuriranje i blokada po platformi', async () => {
  assert.equal((await check('android', '1.0')).status, 'ok');

  const bad = await admin('PUT', '/app-version', { android: { latest: '1.2', minimum: '1.3', storeUrl: '' }, ios: {}, message: { bs: '', en: '' } });
  assert.equal(bad.status, 422, 'minimalna veća od najnovije');
  assert.equal((await admin('PUT', '/app-version', { android: { latest: 'abc' } })).status, 422);

  const ok = await admin('PUT', '/app-version', {
    android: { latest: '1.3', minimum: '1.2', storeUrl: 'https://play.google.com/store/apps/details?id=com.peakspin' },
    ios: { latest: '1.2.1', minimum: '', storeUrl: '' },
    message: { bs: 'Nove igre', en: 'New games' },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.version, 1);

  assert.equal((await check('android', '1.1.9')).status, 'required');
  const upd = await check('android', '1.2');
  assert.equal(upd.status, 'update');
  assert.equal(upd.latest, '1.3');
  assert.equal(upd.storeUrl, 'https://play.google.com/store/apps/details?id=com.peakspin');
  assert.equal(upd.message.bs, 'Nove igre');
  assert.equal((await check('android', '1.3.0')).status, 'ok');
  // iOS ima svoje verzije; prazna minimalna = nema blokade, prazan link = null
  assert.equal((await check('ios', '1.0')).status, 'update');
  assert.equal((await check('ios', '1.0')).storeUrl, null);
  assert.equal((await check('ios', '1.2.1')).status, 'ok');
  // neispravna verzija sa telefona se ne blokira
  assert.equal((await check('android', 'dev')).status, 'ok');

  // dashboard: postavke i koje verzije igrači koriste
  await server.db.player.create({ data: { platform: 'android', appVersion: '1.1', lastSeenAt: new Date() } });
  await server.db.player.create({ data: { platform: 'android', appVersion: '1.3', lastSeenAt: new Date() } });
  await server.db.player.create({ data: { platform: 'ios', appVersion: '1.2', lastSeenAt: new Date(Date.now() - 90 * 86400000) } });
  const got = await admin('GET', '/app-version');
  assert.equal(got.body.settings.android.minimum, '1.2');
  assert.deepEqual(got.body.usage, [
    { platform: 'android', appVersion: '1.3', players: 1 },
    { platform: 'android', appVersion: '1.1', players: 1 },
  ]);
});
