import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import type { PeaksLayout } from '@peakspin/rules-schema';
import { loadLayouts } from '../src/config';
import { ContentStore } from '../src/content';
import { testDatabase } from './db';

let db: Awaited<ReturnType<typeof testDatabase>>['db'];
before(async () => {
  ({ db } = await testDatabase('content_seed'));
});
after(async () => {
  await db.$disconnect();
});

test('nivo iz primjera sa većom verzijom zamijeni stari u bazi, manja verzija ga ne dira', async () => {
  const seed = loadLayouts();
  // proto-3 bez lanca (2026-12-04): t32 je obična karta, t44 nije zaključana
  const p3 = seed.find((l) => l.id === 'proto-3')!;
  assert.ok(p3.version >= 3);
  assert.ok(p3.tiles.every((t) => t.kind === 'card' && !t.lockedByKey));
  await ContentStore.load(db, seed);
  // stara verzija u bazi (sa lancem, kao prije), i proto-1 izmijenjen u dashboardu (veća verzija od fajla)
  const old: PeaksLayout = { ...p3, version: 2, tiles: p3.tiles.map((t) => (t.id === 't32' ? { ...t, kind: 'key' } : t.id === 't44' ? { ...t, lockedByKey: 't32' } : t)) };
  await db.layout.update({ where: { id: 'proto-3' }, data: { version: 2, data: old as object } });
  const p1 = seed.find((l) => l.id === 'proto-1')!;
  await db.layout.update({ where: { id: 'proto-1' }, data: { version: p1.version + 1, data: { ...p1, version: p1.version + 1, name: { bs: 'Iz dashboarda', en: 'From dashboard' } } } });
  const store = await ContentStore.load(db, seed);
  const got = store.getLayout('proto-3')!;
  assert.equal(got.version, p3.version);
  assert.ok(!got.tiles.some((t) => t.lockedByKey));
  assert.equal(store.getLayout('proto-1')!.name.bs, 'Iz dashboarda');
});
