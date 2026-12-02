import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
