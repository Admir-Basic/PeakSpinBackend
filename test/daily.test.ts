import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { playBlockFitBot, playFreeCell, playKockice, playPeaks, playSpider } from '@peakspin/bots';
import { BlockFitRulesSchema, DEFAULT_REWARD_RULES, FreeCellRulesSchema, KockiceRulesSchema, PeaksRulesSchema, SpiderRulesSchema } from '@peakspin/rules-schema';
import { createServer } from '../src/app';
import { boardGame, dayKey } from '../src/daily';
import { testDatabase } from './db';

// Dnevni izazov (PLAN A5.3): isti seed i nivo za sve, jedan pokušaj, dnevna rang lista, nagrada.

const HTTP = 'http://127.0.0.1:25772';
let server: Awaited<ReturnType<typeof createServer>>;

before(async () => {
  const { db } = await testDatabase('daily');
  server = await createServer({ gamePort: 25771, httpPort: 25772, host: '127.0.0.1' }, { db, mailer: { sendLoginCode: async () => {} } });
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
const guest = async () => (await call('POST', '/auth/guest', {})).body as { accessToken: string; player: { id: string } };

test('boardGame: rang lista → igra i način', () => {
  assert.deepEqual(boardGame('peaks'), { gameId: 'peaks', variant: 'tripeaks' });
  assert.deepEqual(boardGame('peaks-mahjong'), { gameId: 'peaks', variant: 'mahjong' });
  assert.deepEqual(boardGame('freecell'), { gameId: 'freecell' });
  assert.deepEqual(boardGame('blockfit'), { gameId: 'blockfit' });
});

test('dnevni izazov: isti seed i nivo za sve, jedan pokušaj, rang lista i nagrada', async () => {
  const a = await guest();
  const b = await guest();
  const sa = await call('POST', '/daily/start', { board: 'peaks' }, a.accessToken);
  assert.equal(sa.status, 200, JSON.stringify(sa.body));
  const sb = await call('POST', '/daily/start', { board: 'peaks' }, b.accessToken);
  assert.equal(sa.body.seed, sb.body.seed, 'isti seed za sve');
  assert.equal(sa.body.layout.id, sb.body.layout.id, 'isti nivo za sve');
  assert.equal(sa.body.day, dayKey());
  // drugi pokušaj istog dana
  assert.equal((await call('POST', '/daily/start', { board: 'peaks' }, a.accessToken)).status, 409);

  const ov = await call('GET', '/daily', undefined, a.accessToken);
  assert.equal(ov.body.items.find((i: any) => i.board === 'peaks').status, 'started');
  assert.equal(ov.body.items.length, 10); // sve rang liste, i Kockice, Spider, Slagalica i Saće

  const rules = PeaksRulesSchema.parse(sa.body.ruleSet.rules);
  const runA = playPeaks(rules, sa.body.layout, sa.body.seed, { mistakeRate: 0 });
  const runB = playPeaks(rules, sb.body.layout, sb.body.seed, { mistakeRate: 0.3, botSeed: 'b' });
  const ra = await call('POST', '/daily/results', { token: sa.body.token, actions: runA.actions }, a.accessToken);
  assert.equal(ra.status, 200, JSON.stringify(ra.body));
  assert.equal(ra.body.score, runA.result.score);
  assert.ok(ra.body.granted.coins >= DEFAULT_REWARD_RULES.soloFinished.coins + DEFAULT_REWARD_RULES.dailyPlayed.coins);
  // isti rezultat drugi put
  assert.equal((await call('POST', '/daily/results', { token: sa.body.token, actions: runA.actions }, a.accessToken)).body.error, 'ALREADY_PLAYED');
  // tuđi token
  assert.equal((await call('POST', '/daily/results', { token: sa.body.token, actions: runA.actions }, b.accessToken)).body.error, 'BAD_TOKEN');

  const rb = await call('POST', '/daily/results', { token: sb.body.token, actions: runB.actions }, b.accessToken);
  assert.equal(rb.status, 200, JSON.stringify(rb.body));
  assert.equal(rb.body.players, 2);

  const lb = await call('GET', '/daily/leaderboard?board=peaks', undefined, b.accessToken);
  assert.equal(lb.body.rows.length, 2);
  assert.ok(lb.body.rows[0].score >= lb.body.rows[1].score);
  assert.equal(lb.body.me.playerId, b.player.id);
  const ov2 = await call('GET', '/daily', undefined, a.accessToken);
  const item = ov2.body.items.find((i: any) => i.board === 'peaks');
  assert.equal(item.status, 'played');
  assert.equal(item.players, 2);
});

test('dnevni izazov Kockice: bot igra, replay verifikovan', async () => {
  const g = await guest();
  const s = await call('POST', '/daily/start', { board: 'kockice' }, g.accessToken);
  assert.equal(s.status, 200, JSON.stringify(s.body));
  const run = playKockice(KockiceRulesSchema.parse(s.body.ruleSet.rules), s.body.seed);
  const r = await call('POST', '/daily/results', { token: s.body.token, actions: run.actions }, g.accessToken);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.score, run.result.score);
});

test('dnevni izazov Slagalice: pravila brze igre bez boostera, bot igra, replay verifikovan', async () => {
  const g = await guest();
  const s = await call('POST', '/daily/start', { board: 'blockfit' }, g.accessToken);
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal(s.body.gameId, 'blockfit');
  const rules = BlockFitRulesSchema.parse(s.body.ruleSet.rules);
  assert.equal(rules.boosters.enabled, false);
  const run = playBlockFitBot(rules, s.body.seed, { maxMoves: 60, stepMs: 300 });
  // bot ne mora napuniti tablu: odustajanje se isto šalje (pokušaj je potrošen)
  const actions = run.result ? run.actions : [...run.actions, { type: 'forfeit', at: run.state.nowMs + 100 }];
  const r = await call('POST', '/daily/results', { token: s.body.token, actions }, g.accessToken);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.score, run.state.score);
  // useBooster u izazovu dana ne prolazi
  const g2 = await guest();
  const s2 = await call('POST', '/daily/start', { board: 'blockfit' }, g2.accessToken);
  const cheat = [{ type: 'start', at: 0 }, { type: 'useBooster', at: 10, booster: 'shuffle' }, { type: 'forfeit', at: 20 }];
  assert.equal((await call('POST', '/daily/results', { token: s2.body.token, actions: cheat }, g2.accessToken)).status, 422);
});

test('dnevni izazov Spider: bot igra, replay verifikovan', async () => {
  const g = await guest();
  const s = await call('POST', '/daily/start', { board: 'spider' }, g.accessToken);
  assert.equal(s.status, 200, JSON.stringify(s.body));
  const run = playSpider(SpiderRulesSchema.parse(s.body.ruleSet.rules), s.body.seed, { maxMoves: 200 });
  const r = await call('POST', '/daily/results', { token: s.body.token, actions: run.actions }, g.accessToken);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.score, run.result.score);
});

test('dnevni izazov FreeCell: pravila iz odgovora, replay verifikovan', async () => {
  const g = await guest();
  const s = await call('POST', '/daily/start', { board: 'freecell' }, g.accessToken);
  assert.equal(s.status, 200);
  assert.equal(s.body.layout, null);
  const run = playFreeCell(FreeCellRulesSchema.parse(s.body.ruleSet.rules), s.body.seed, { maxMoves: 200 });
  const r = await call('POST', '/daily/results', { token: s.body.token, actions: run.actions }, g.accessToken);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.rank, 1);
});
