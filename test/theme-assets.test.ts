import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from '../src/app';
import { testDatabase } from './db';

// slike tema sa servera (PLAN A12.4): GET /themes/:dizajn/:slika
const HTTP = 'http://127.0.0.1:25992';
const dir = mkdtempSync(join(tmpdir(), 'peakspin-themes-'));
let server: Awaited<ReturnType<typeof createServer>>;

before(async () => {
  mkdirSync(join(dir, 'proba'), { recursive: true });
  writeFileSync(join(dir, 'proba', 'c51.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  writeFileSync(join(dir, 'tajna.txt'), 'ne');
  const { db } = await testDatabase('theme_assets');
  server = await createServer({ gamePort: 25991, httpPort: 25992, host: '127.0.0.1' }, { db, themeAssetsDir: dir });
  await server.listen();
});
after(async () => {
  await server.close();
  await server.db.$disconnect();
  rmSync(dir, { recursive: true, force: true });
});

test('slike tema: postojeća slika sa dugim kešom, ostalo 404 (i pokušaj izlaska iz foldera)', async () => {
  const ok = await fetch(`${HTTP}/themes/proba/c51.png?v=abc`);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('content-type'), 'image/png');
  assert.match(ok.headers.get('cache-control') ?? '', /immutable/);
  assert.deepEqual([...new Uint8Array(await ok.arrayBuffer())], [0x89, 0x50, 0x4e, 0x47]);
  for (const path of ['/themes/proba/c52.png', '/themes/proba/back.png', '/themes/nema/c0.png', '/themes/proba/tajna.txt', '/themes/..%2F/tajna.txt', '/themes/proba/..%2Ftajna.txt']) {
    assert.equal((await fetch(`${HTTP}${path}`)).status, 404, path);
  }
});

const call = async (method: string, path: string, body?: unknown, token?: string) => {
  const r = await fetch(`${HTTP}${path}`, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: r.status === 304 ? null : await r.json() };
};

test('teme iz kataloga: sadržaj nosi verziju slika iz manifest.json; kupovina za coinse, izbor, nagrada; isključena tema ne važi', async () => {
  mkdirSync(join(dir, 'meadow'), { recursive: true });
  writeFileSync(join(dir, 'meadow', 'manifest.json'), JSON.stringify({ version: 'v1hash' }));
  const meadow = {
    id: 'meadow',
    enabled: true,
    name: { bs: 'Livada', en: 'Meadow' },
    price: 3000,
    table: { top: '#3f7a46', bottom: '#122317', glow: '#9ccc6544', particles: 'petals' },
    dice: { body: '#ffffff', edge: '#3f7a46', pip: '#1b1b1b', pipRed: '#d32f2f', sel: '#eefbe8' },
    reel: { bg: '#183020', border: '#9ccc65' },
    tile: { body: '#6f8f4e', face: '#faf7ec', edge: '#d9d3b5' },
  };
  const rules = server.rewards.rules;
  await server.rewards.update({ ...rules, economy: { ...rules.economy, catalogThemes: [meadow] } });
  try {
    const content = (await call('GET', '/content')).body;
    assert.equal(content.economy.catalogThemes[0].version, 'v1hash');
    // nova slika = nova verzija u sadržaju
    writeFileSync(join(dir, 'meadow', 'manifest.json'), JSON.stringify({ version: 'v2hash' }));
    const later = new Date(Date.now() + 5000);
    utimesSync(join(dir, 'meadow', 'manifest.json'), later, later);
    assert.equal((await call('GET', '/content')).body.economy.catalogThemes[0].version, 'v2hash');

    const g = (await call('POST', '/auth/guest', {})).body;
    const token = g.accessToken as string;
    const me = (await call('GET', '/me', undefined, token)).body;
    assert.equal((await call('POST', '/shop/theme', { theme: 'meadow', requestId: 'req-cat-1' }, token)).body.error, 'NOT_ENOUGH_COINS');
    await server.db.player.update({ where: { id: me.player?.id ?? me.id }, data: { coins: 5000 } });
    const buy = await call('POST', '/shop/theme', { theme: 'meadow', requestId: 'req-cat-2' }, token);
    assert.equal(buy.status, 200);
    assert.deepEqual(buy.body.wallet.themes, ['meadow']);
    assert.equal(buy.body.wallet.theme, 'meadow');
    assert.equal(buy.body.wallet.coins, 2000);
    assert.equal((await call('POST', '/me/theme', { theme: 'classic' }, token)).status, 200);
    assert.equal((await call('POST', '/me/theme', { theme: 'meadow' }, token)).body.wallet.theme, 'meadow');
    assert.equal((await call('POST', '/shop/theme', { theme: 'nema-je', requestId: 'req-cat-3' }, token)).body.error, 'UNKNOWN_ITEM');

    // nagrada: tema iz kataloga se daje, nepoznata ne
    const h = (await call('POST', '/auth/guest', {})).body;
    const hid = ((await call('GET', '/me', undefined, h.accessToken)).body.player?.id ?? (await call('GET', '/me', undefined, h.accessToken)).body.id) as string;
    const r = await server.rewards.grant(hid, 'season-prize', 'cat-test', [{ coins: 0, xp: 0, themes: ['meadow', 'nema-je'], reason: 'season:test' }]);
    assert.deepEqual(r.granted.themes, ['meadow']);

    // isključena tema: ne prodaje se
    await server.rewards.update({ ...rules, economy: { ...rules.economy, catalogThemes: [{ ...meadow, enabled: false }] } });
    const k = (await call('POST', '/auth/guest', {})).body;
    const kid = ((await call('GET', '/me', undefined, k.accessToken)).body.player?.id ?? (await call('GET', '/me', undefined, k.accessToken)).body.id) as string;
    await server.db.player.update({ where: { id: kid }, data: { coins: 5000 } });
    assert.equal((await call('POST', '/shop/theme', { theme: 'meadow', requestId: 'req-cat-4' }, k.accessToken)).body.error, 'UNKNOWN_ITEM');
  } finally {
    await server.rewards.update(rules);
  }
});
