import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../src/app';
import { EventService } from '../src/events';
import { testDatabase } from './db';

/** PLAN A21: analitika korištenja: prijem paketa, bez duplih, ispravka sata, dnevni zbirovi, izvještaji, isključenje. */

const HTTP = 'http://127.0.0.1:26082';
let server: Awaited<ReturnType<typeof createServer>>;
before(async () => {
  const { db } = await testDatabase('events');
  server = await createServer({ gamePort: 26081, httpPort: 26082, host: '127.0.0.1', adminToken: 'test-token' }, { db });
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
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as any };
};
const admin = (path: string) => call('GET', `/admin/analytics${path}`, undefined, undefined, { 'x-admin-token': 'test-token' });
const guest = async () => {
  const r = await call('POST', '/auth/guest', {});
  return { id: r.body.player.id as string, token: r.body.accessToken as string };
};
type E = Record<string, unknown>;
/** paket: redni brojevi i vrijeme se dopune sami */
const send = (token: string, sid: string, events: E[], extra: E = {}, from = 0) => {
  const now = Date.now();
  return call('POST', '/events', { sentAt: now, platform: 'android', appVersion: '1.2', events: events.map((e, i) => ({ q: from + i, sid, at: now - 60_000 + i, ...e })), ...extra }, token);
};
const play = (k: string, c: string, o: string, lv?: string): E[] => [
  { n: 'game_start', k, c, ...(lv ? { lv } : {}) },
  { n: 'game_end', k, c, o, ms: 30_000, ...(lv ? { lv } : {}) },
];

test('prijem: traži prijavu, ponovljen paket ne broji dvaput, neispravan event se preskoči', async () => {
  const g = await guest();
  const batch: E[] = [
    { n: 'session', k: 'start', c: 'bs' },
    { n: 'tap', k: 'campaign', c: 'home' },
    { n: 'tap', k: 'neko@primjer.ba', c: 'home' },
    { n: 'buduci', k: 'x' },
    { n: 'screen', k: 'home', ms: 4000 },
    { n: 'screen', k: 'home', ms: 1000, r: true },
  ];
  assert.equal((await call('POST', '/events', { sentAt: 1, events: batch })).status, 401);
  assert.equal((await call('POST', '/events', { events: [] }, g.token)).status, 400);
  assert.deepEqual((await send(g.token, 'sesija0001', batch)).body, { ok: true, saved: 4 });
  assert.equal((await send(g.token, 'sesija0001', batch)).body.saved, 0);
  // isti event dva puta u jednom paketu
  const twice = { n: 'tap', k: 'shop', c: 'home', q: 90 };
  assert.equal((await send(g.token, 'sesija0001', [twice, twice])).body.saved, 1);
  // dva ista paketa u isto vrijeme
  const both = await Promise.all([send(g.token, 'sesija0002', batch), send(g.token, 'sesija0002', batch)]);
  assert.equal(both[0]!.body.saved + both[1]!.body.saved, 4);
  const rows = await server.db.eventDay.findMany({ where: { playerId: g.id }, orderBy: [{ name: 'asc' }, { key: 'asc' }] });
  assert.deepEqual(rows.map((r) => [r.name, r.key, r.ctx, r.n, Number(r.ms)]), [
    ['screen', 'home', '', 2, 10_000],
    ['session', 'start', 'bs', 2, 0],
    ['tap', 'campaign', 'home', 2, 0],
    ['tap', 'shop', 'home', 1, 0],
  ]);
});

test('pogrešan sat telefona se ispravi; prestari eventi se odbace', async () => {
  const g = await guest();
  const wrong = Date.parse('2031-05-05T10:00:00Z');
  await call('POST', '/events', { sentAt: wrong, events: [
    { q: 0, sid: 'sesija0003', at: wrong - 5000, n: 'tap', k: 'a' },
    { q: 1, sid: 'sesija0003', at: wrong - 20 * 86_400_000, n: 'tap', k: 'b' },
    { q: 2, sid: 'sesija0003', at: wrong + 60_000, n: 'tap', k: 'c' },
  ] }, g.token);
  const rows = await server.db.appEvent.findMany({ where: { playerId: g.id }, orderBy: { seq: 'asc' } });
  assert.deepEqual(rows.map((r) => r.key), ['a', 'c']);
  for (const r of rows) assert.ok(Math.abs(Date.now() - r.at.getTime()) < 30_000, r.at.toISOString());
});

test('izvještaj: igre, reklame, nivoi gdje zapinju, novi igrači i filteri', async () => {
  await server.db.appEvent.deleteMany();
  await server.db.eventDay.deleteMany();
  const [a, b] = [await guest(), await guest()];
  const levels = server.content.campaign('peaks')!.chapters[0]!.levels;
  const [l1, l2] = [levels[0]!.id, levels[1]!.id];
  await send(a.token, 'sesijaA001', [
    { n: 'session', k: 'start', c: 'bs' },
    { n: 'screen', k: 'home', ms: 10_000 },
    { n: 'screen', k: 'game:peaks', c: 'home', ms: 5000 },
    { n: 'leave', k: 'game:peaks' },
    ...play('peaks', 'campaign', 'won', l1),
    ...play('peaks', 'campaign', 'lost', l2),
    ...play('peaks', 'campaign', 'left', l2),
    { n: 'ad', k: 'energy', c: 'offer', sc: 'shop' },
    { n: 'ad', k: 'energy', c: 'tap', sc: 'shop' },
    { n: 'ad', k: 'energy', c: 'watched', sc: 'shop' },
  ]);
  await send(b.token, 'sesijaB001', [{ n: 'session', k: 'start', c: 'en' }, ...play('peaks', 'campaign', 'won', l2), ...play('hexa', 'solo', 'done'), ...play('peaks', 'lesson', 'done')], { platform: 'ios', appVersion: '1.3' });

  const r = (await admin('/report?days=7')).body;
  assert.deepEqual([r.summary.players, r.summary.sessions, r.summary.avgSessionMs, r.summary.gamesStarted, r.summary.gamesLeft], [2, 2, 7500, 6, 1]);
  assert.equal(r.series.length, 7);
  assert.equal(r.series.reduce((n: number, d: any) => n + d.games, 0), 6);
  assert.deepEqual(r.filters.versions, ['1.3', '1.2']);
  const hub = r.screens.find((s: any) => s.screen === 'game:peaks');
  assert.deepEqual([hub.visits, hub.avgMs, hub.leaves], [1, 5000, 1]);
  assert.deepEqual(r.flows, [{ from: 'home', to: 'game:peaks', n: 1 }]);
  const camp = r.games.find((g: any) => g.game === 'peaks' && g.mode === 'campaign');
  assert.deepEqual([camp.starts, camp.players, camp.won, camp.lost, camp.left, camp.avgMs, camp.leftMs], [4, 2, 2, 1, 1, 30_000, 30_000]);
  assert.deepEqual(r.ads.map((x: any) => [x.kind, x.screen, x.step, x.n]).sort(), [['energy', 'shop', 'offer', 1], ['energy', 'shop', 'tap', 1], ['energy', 'shop', 'watched', 1]]);
  // gosti iz ovog testa: lekcija se ne broji kao partija; povratak tek od sutra
  assert.deepEqual(r.onboarding, { players: 2, played: 2, finished: 2, three: 0, campaign: 2, ad: 1, registered: 0, eligible: 0, returned: 0 });

  const lv = (await admin('/levels?days=7')).body.levels;
  assert.deepEqual(lv.map((x: any) => [x.level, x.label, x.players, x.starts, x.won, x.lost, x.left, x.stuck]), [
    [l1, '1-1', 1, 1, 1, 0, 0, 0],
    [l2, '1-2', 2, 3, 1, 1, 1, 1],
  ]);

  assert.equal((await admin('/report?days=7&platform=ios')).body.summary.players, 1);
  assert.equal((await admin('/report?days=7&version=1.2')).body.summary.gamesStarted, 3);
  await server.db.player.update({ where: { id: b.id }, data: { country: 'DE' } });
  const de = (await admin('/report?days=7&country=DE')).body;
  assert.deepEqual([de.summary.players, de.summary.gamesStarted, de.onboarding.players], [1, 3, 1]);
  assert.equal((await admin('/levels?days=7&country=DE')).body.levels.length, 1);
  // neispravan filter se zanemari, 365 dana radi
  assert.equal((await admin("/report?days=365&platform=x'")).body.series.length, 365);
  assert.equal((await call('GET', '/admin/analytics/report')).status, 401);

  // povratak: nalog od prekjučer, a event danas
  await server.db.player.update({ where: { id: a.id }, data: { createdAt: new Date(Date.now() - 2 * 86_400_000) } });
  const back = (await admin('/report?days=7')).body.onboarding;
  assert.deepEqual([back.eligible, back.returned], [1, 1]);
});

test('vremenska linija igrača: od najnovijeg, po stranicama', async () => {
  const g = await guest();
  await send(g.token, 'sesijaC001', Array.from({ length: 150 }, (_, i) => ({ n: 'tap', k: `t${i}`, c: 'home' })));
  await send(g.token, 'sesijaC001', Array.from({ length: 100 }, (_, i) => ({ n: 'tap', k: `u${i}`, c: 'home' })), {}, 150);
  const p1 = (await admin(`/players/${g.id}`)).body;
  assert.equal(p1.events.length, 200);
  assert.equal(p1.events[0].key, 'u99');
  assert.equal(p1.top.taps.length, 10);
  const p2 = (await admin(`/players/${g.id}?before=${p1.next}`)).body;
  assert.equal(p2.events.length, 50);
  assert.equal(p2.next, null);
  assert.equal(p2.events.at(-1).key, 't0');
  assert.equal((await admin('/players/nije-uuid')).status, 404);
});

test('isključenje statistike briše sve; stari eventi se brišu poslije 90 dana, zbirovi ostaju; nalog briše oba', async () => {
  const [g, h] = [await guest(), await guest()];
  await send(g.token, 'sesijaD001', [{ n: 'tap', k: 'a' }]);
  assert.equal((await call('DELETE', '/events', undefined, g.token)).status, 200);
  assert.equal((await server.db.appEvent.count({ where: { playerId: g.id } })) + (await server.db.eventDay.count({ where: { playerId: g.id } })), 0);

  await send(h.token, 'sesijaD002', [{ n: 'tap', k: 'a' }]);
  const later = new Date(Date.now() + 91 * 86_400_000);
  await new EventService(server.db).ingest(h.id, { sentAt: later.getTime(), events: [{ q: 0, sid: 'sesijaD003', at: later.getTime(), n: 'tap', k: 'b' }] }, later);
  assert.deepEqual((await server.db.appEvent.findMany({ where: { playerId: h.id } })).map((e) => e.key), ['b']);
  assert.equal(await server.db.eventDay.count({ where: { playerId: h.id } }), 2);

  assert.equal((await call('DELETE', '/me', undefined, h.token)).status, 200);
  assert.equal((await server.db.appEvent.count({ where: { playerId: h.id } })) + (await server.db.eventDay.count({ where: { playerId: h.id } })), 0);
});
