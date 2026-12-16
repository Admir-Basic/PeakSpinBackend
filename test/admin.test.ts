import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { SPINYAMB_MULTIPLAYER_RULES, applyGoalPreset } from '@peakspin/rules-schema';
import { createServer } from '../src/app';
import { testDatabase } from './db';

const HTTP = 'http://127.0.0.1:25682';
let server: Awaited<ReturnType<typeof createServer>>;

before(async () => {
  const { db } = await testDatabase('admin');
  server = await createServer({ gamePort: 25681, httpPort: 25682, host: '127.0.0.1', adminToken: 'test-token' }, { db });
  await server.listen();
});
after(async () => {
  await server.close();
  await server.db.$disconnect();
});

const api = async (method: string, path: string, body?: unknown, token = 'test-token') => {
  const res = await fetch(`${HTTP}${path}`, {
    method,
    headers: { 'x-admin-token': token, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as any };
};

test('admin: bez tokena 401; početni objavljeni RuleSetovi postoje', async () => {
  assert.equal((await api('GET', '/admin/rulesets', undefined, 'pogresan')).status, 401);
  const list = await api('GET', '/admin/rulesets');
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.map((r: any) => `${r.id}:${r.status}`).sort(), ['blockfit-default:published', 'blockfit-race:published', 'blocks-default:published', 'blocks-race:published', 'five-default:published', 'freecell-default:published', 'freecell-multiplayer:published', 'hexa-default:published', 'hexa-race:published', 'kockice-default:published', 'ludo-default:published', 'peaks-default:published', 'spider-default:published', 'spider-multiplayer:published', 'spinyamb-default:published', 'tictac-default:published']);
});

test('admin: nacrt → objava → server koristi nova pravila; izmjena objavljenog pravi novu verziju', async () => {
  const medium = applyGoalPreset(SPINYAMB_MULTIPLAYER_RULES, 'medium');
  const created = await api('POST', '/admin/rulesets', { game: 'spinyamb', name: 'Utrka srednje', target: { type: 'modes', modes: ['race'] }, rules: medium });
  assert.equal(created.status, 200);
  assert.equal(created.body.status, 'draft');
  const id = created.body.id as string;

  // nacrt ne utiče na mečeve
  assert.equal((await api('GET', '/admin/resolve?game=spinyamb&mode=race')).body.id, 'spinyamb-default');

  // neispravna pravila se odbijaju sa listom grešaka
  const bad = await api('PUT', `/admin/rulesets/${id}`, { name: 'x', target: { type: 'global' }, rules: { ...medium, reels: { ...medium.reels, count: 99 } } });
  assert.equal(bad.status, 422);
  assert.ok(Array.isArray(bad.body.issues) && bad.body.issues.length > 0);

  const pub = await api('POST', `/admin/rulesets/${id}/publish`);
  assert.equal(pub.body.status, 'published');
  // "modes: race" je specifičnije od "global"
  const resolved = await api('GET', '/admin/resolve?game=spinyamb&mode=race');
  assert.deepEqual([resolved.body.id, resolved.body.version], [id, 1]);
  const pub2 = await fetch(`${HTTP}/rules/spinyamb?mode=race`).then((r) => r.json() as any);
  assert.equal(pub2.rules.timer.roundSec, 40);

  // izmjena objavljenog: nova verzija kao nacrt, objavljena v1 i dalje važi
  const edit = await api('PUT', `/admin/rulesets/${id}`, { name: 'Utrka srednje', target: { type: 'modes', modes: ['race'] }, rules: { ...medium, timer: { ...medium.timer, roundSec: 45 } } });
  assert.deepEqual([edit.body.version, edit.body.status], [2, 'draft']);
  assert.equal((await api('GET', '/admin/resolve?game=spinyamb&mode=race')).body.version, 1);
  await api('POST', `/admin/rulesets/${id}/publish`);
  const detail = await api('GET', `/admin/rulesets/${id}`);
  assert.deepEqual(detail.body.versions.map((v: any) => `${v.version}:${v.status}`), ['2:published', '1:archived']);
});

test('admin: nivo se snima kroz compileLayout (coveredBy), neispravan se odbija', async () => {
  const draft = {
    id: 'test-mini',
    name: { bs: 'Mini', en: 'Mini' },
    version: 1,
    pools: ['quick'],
    tags: [],
    tiles: [
      { id: 'a', kind: 'card', x: 0, y: 1, z: 0 },
      { id: 'b', kind: 'card', x: 1, y: 1, z: 0 },
      { id: 'c', kind: 'card', x: 0.5, y: 1.5, z: 1 },
    ],
  };
  const saved = await api('PUT', '/admin/layouts/test-mini', draft);
  assert.equal(saved.status, 200);
  const tiles = Object.fromEntries(saved.body.layout.tiles.map((t: any) => [t.id, t.coveredBy]));
  assert.deepEqual(tiles, { a: ['c'], b: ['c'], c: [] });
  assert.ok((await fetch(`${HTTP}/layouts`).then((r) => r.json() as any)).some((l: any) => l.id === 'test-mini'), 'u skupu za utrku');

  const lockedByMissing = { ...draft, tiles: [...draft.tiles.slice(0, 2), { id: 'c', kind: 'card', x: 0.5, y: 1.5, z: 1, lockedByKey: 'nema' }] };
  assert.equal((await api('PUT', '/admin/layouts/test-mini', lockedByMissing)).status, 422);
  assert.equal((await api('DELETE', '/admin/layouts/test-mini')).status, 200);
});

test('GET /content: pravila po modu + nivoi, ETag/304, objava mijenja sadržaj', async () => {
  const first = await fetch(`${HTTP}/content`);
  assert.equal(first.status, 200);
  const etag = first.headers.get('etag')!;
  const body = (await first.json()) as any;
  assert.equal(body.rules.spinyamb.quick.rules.timer.startsOn, 'firstSpin', 'solo default: tajmer na prvu vrtnju');
  assert.ok(body.rules.peaks.race.rules.deck);
  assert.ok(body.layouts.length >= 3);

  const again = await fetch(`${HTTP}/content`, { headers: { 'if-none-match': etag } });
  assert.equal(again.status, 304, 'ništa novo');

  const rs = await api('POST', '/admin/rulesets', { game: 'peaks', name: 'Brza igra 90 s', target: { type: 'modes', modes: ['quick'] }, rules: { ...body.rules.peaks.quick.rules, time: { limitSec: 90 } } });
  await api('POST', `/admin/rulesets/${rs.body.id}/publish`);
  const changed = await fetch(`${HTTP}/content`, { headers: { 'if-none-match': etag } });
  assert.equal(changed.status, 200);
  const nb = (await changed.json()) as any;
  assert.equal(nb.rules.peaks.quick.rules.time.limitSec, 90);
  assert.equal(nb.rules.peaks.quick.id, rs.body.id);
  assert.notEqual(changed.headers.get('etag'), etag);
});

test('admin: pravila nagrada (verzije, provjera šemom, važe odmah)', async () => {
  const cur = await api('GET', '/admin/rewards');
  assert.equal(cur.body.version, 0, 'bez izmjena važi default');
  assert.equal(cur.body.rules.soloFinished.coins, 20);
  const bad = await api('PUT', '/admin/rewards', { ...cur.body.rules, soloFinished: { coins: -5, xp: 1 } });
  assert.equal(bad.status, 422);
  const ok = await api('PUT', '/admin/rewards', { ...cur.body.rules, soloFinished: { coins: 25, xp: 12 } });
  assert.equal(ok.body.version, 1);
  assert.equal(server.rewards.rules.soloFinished.coins, 25, 'server odmah koristi nova pravila');
  assert.equal((await api('GET', '/admin/rewards')).body.rules.soloFinished.xp, 12);
});
