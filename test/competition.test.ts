import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { playPeaks } from '@peakspin/bots';
import { seriesLayout } from '@peakspin/engine-peaks';
import { PEAKS_DEFAULT_RULES, applyRoomSettings, competitionSettings, seriesGameSettings, seriesSeed, type RoomSettings } from '@peakspin/rules-schema';
import { createServer } from '../src/app';
import { testDatabase } from './db';

const HTTP = 'http://127.0.0.1:26012';
let server: Awaited<ReturnType<typeof createServer>>;

before(async () => {
  const { db } = await testDatabase('competition');
  server = await createServer({ gamePort: 26011, httpPort: 26012, host: '127.0.0.1' }, { db, mailer: { sendLoginCode: async () => {} } });
  await server.listen();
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
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
};
const guest = async () => {
  const s = (await call('POST', '/auth/guest', {})).body;
  return { id: s.player.id as string, token: s.accessToken as string };
};

/** Odigraj seriju kao telefon: raspored i pravila svake runde iz seeda karte. */
function play(settings: RoomSettings, seed: string, rules = PEAKS_DEFAULT_RULES, count = settings.series!.games) {
  const of = settings.series!.games;
  const runs = Array.from({ length: count }, (_, i) => {
    const s = seriesSeed(seed, i);
    const layout = seriesLayout({ variant: settings.sub as 'golf', seed: s, index: i, of, obstacles: settings.series!.obstacles, keys: settings.series!.keys, keyFrom: settings.series!.keyFrom });
    return playPeaks(applyRoomSettings('peaks', rules, seriesGameSettings(settings, i, 'peaks', of)), layout, s, { msPerMove: 600 });
  });
  return { games: runs.map((r) => ({ actions: r.actions })), total: runs.reduce((n, r) => n + (r.result as { score: number }).score, 0) };
}
const LATER = () => Date.now() + 15 * 60_000;

test('takmičenje: 10 rundi sa kartom daju zbir na rang listi, drugi put ništa novo', async () => {
  const g = await guest();
  for (const variant of ['tripeaks', 'golf', 'pyramid'] as const) {
    const st = (await call('POST', '/competition/start', { variant }, g.token)).body;
    const run = play(competitionSettings(variant), st.seed, st.rules);
    const body = { ticket: st.ticket, ruleSetId: st.ruleSetId, rulesVersion: st.rulesVersion, seed: st.seed, games: run.games } as any;
    const r = await server.competition.submit(g.id, body, LATER());
    assert.deepEqual([r.score, r.leaderboard], [run.total, true]);
    assert.ok(r.granted.coins > 0);
    const again = await server.competition.submit(g.id, body, LATER());
    assert.deepEqual([again.granted.coins, await server.db.scoreEntry.count({ where: { playerId: g.id, gameId: r.board } })], [0, 1]);
    const s = (await call('GET', `/season?game=${r.board}`, undefined, g.token)).body;
    assert.deepEqual([s.me.points, s.me.rank, s.listed], [run.total, 1, null], 'mjesto koje bi imao');
  }
});

test('takmičenje: prekinuta serija, prebrzo poslana i tuđa karta ne idu na listu', async () => {
  const [g, h] = [await guest(), await guest()];
  const st = (await call('POST', '/competition/start', { variant: 'golf' }, g.token)).body;
  const settings = competitionSettings('golf');
  const base = { ticket: st.ticket, ruleSetId: st.ruleSetId, rulesVersion: st.rulesVersion, seed: st.seed };
  const part = await server.competition.submit(g.id, { ...base, games: play(settings, st.seed, st.rules, 4).games } as any, LATER());
  assert.equal(part.leaderboard, false);
  const st2 = (await call('POST', '/competition/start', { variant: 'golf' }, g.token)).body;
  const full = { ticket: st2.ticket, ruleSetId: st2.ruleSetId, rulesVersion: st2.rulesVersion, seed: st2.seed, games: play(settings, st2.seed, st2.rules).games };
  assert.equal((await call('POST', '/competition/results', full, h.token)).body.error, 'BAD_TOKEN');
  const fast = await call('POST', '/competition/results', full, g.token);
  assert.deepEqual([fast.status, fast.body.leaderboard], [200, false], 'odigrano brže od stvarnog vremena');
  // tuđe runde (drugi seed) ne prolaze
  assert.equal((await call('POST', '/competition/results', { ...full, games: play(settings, 'drugi', st2.rules).games }, g.token)).status, 422);
  assert.equal(await server.db.scoreEntry.count({ where: { gameId: 'peaks-golf' , playerId: { in: [g.id, h.id] } } }), 0);
});

test('takmičenje na LAN-u: grupna karta važi za svakoga u sobi, jednom', async () => {
  const [a, b] = [await guest(), await guest()];
  const st = (await call('POST', '/competition/start', { variant: 'tripeaks', group: true }, a.token)).body;
  const run = play(competitionSettings('tripeaks'), st.seed, st.rules);
  const body = { ticket: st.ticket, ruleSetId: st.ruleSetId, rulesVersion: st.rulesVersion, seed: st.seed, games: run.games } as any;
  for (const p of [a, b, b]) assert.equal((await server.competition.submit(p.id, body, LATER())).leaderboard, true);
  assert.equal(await server.db.scoreEntry.count({ where: { playerId: { in: [a.id, b.id] } } }), 2);
});

test('za zabavu: izmijenjene postavke, nagrada bez rang liste', async () => {
  const g = await guest();
  const settings: RoomSettings = { ...competitionSettings('golf', false), timeSec: 180, series: { games: 3, timeStepSec: 0, obstacles: ['keys'], keys: 3 } };
  const run = play(settings, 'zabava-1');
  const r = await call('POST', '/competition/results', { settings, ruleSetId: 'builtin', rulesVersion: 0, seed: 'zabava-1', games: run.games }, g.token);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.score, r.body.leaderboard], [run.total, false]);
  assert.ok(r.body.granted.coins > 0);
});
