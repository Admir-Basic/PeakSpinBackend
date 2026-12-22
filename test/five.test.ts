import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { fiveBotAction, type FiveBotLevel } from '@peakspin/bots';
import { FiveEngine, type FiveAction } from '@peakspin/engine-five';
import { DEFAULT_REWARD_RULES as R, FIVE_SOLO_RULES, STARTER_CAMPAIGNS, fiveLevelRules, fivePoints, mergeRules, FiveRulesSchema, FIVE_DEFAULT_RULES } from '@peakspin/rules-schema';
import { createServer } from '../src/app';
import { testDatabase } from './db';

/** Pet u nizu: solo protiv botova, rang lista (zbir), kampanja (PLAN A18.3). */
const HTTP = 'http://127.0.0.1:26052';
let server: Awaited<ReturnType<typeof createServer>>;

before(async () => {
  const { db } = await testDatabase('five');
  server = await createServer({ gamePort: 26051, httpPort: 26052, host: '127.0.0.1', adminToken: 'test-token' }, { db });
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

/** Partija kao na telefonu: igrač (mjesto 0) igra kao bot `me`, botovi sa seedom `${seed}/bot`. */
function playFive(rules: typeof FIVE_SOLO_RULES, seed: string, bots: number, level: FiveBotLevel, me: FiveBotLevel = 'hard') {
  let s = FiveEngine.createGame({ rules, seed, setup: { colors: Array.from({ length: bots + 1 }, (_, i) => i) } });
  const actions: FiveAction[] = [{ type: 'start', at: 0 }];
  let r = FiveEngine.applyAction(s, actions[0]!);
  assert.ok(r.ok);
  s = r.state;
  let at = 0;
  while (s.status === 'playing') {
    at += 900;
    const a = s.current === 0 ? fiveBotAction(s, me, at, 'me') : fiveBotAction(s, level, at, `${seed}/bot`);
    r = FiveEngine.applyAction(s, a);
    assert.ok(r.ok, JSON.stringify(a));
    s = r.state;
    actions.push(a);
  }
  return { actions, result: FiveEngine.getResult(s)! };
}

test('Pet u nizu: solo protiv botova ide na rang listu sa zbirom bodova, lažan potez bota odbijen', async () => {
  const g = (await call('POST', '/auth/guest', {})).body.accessToken as string;
  await call('POST', '/me/rank-listed', { listed: true }, g);
  let total = 0;
  for (const [bots, level] of [[1, 'easy'], [2, 'easy']] as const) {
    const st = (await call('POST', '/solo/start', { gameId: 'five' }, g)).body;
    assert.ok(st.token && st.seed);
    const run = playFive(FIVE_SOLO_RULES, st.seed, bots, level);
    const points = fivePoints(run.result.places, run.result.places.map((_, i) => (i === 0 ? 'human' : level)), 0, run.result.draw);
    total += points;
    const res = await call('POST', '/solo/results', { token: st.token, gameId: 'five', ruleSetId: 'builtin', rulesVersion: 0, seed: st.seed, actions: run.actions, five: { bots, level } }, g);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.leaderboard, true);
    const won = !run.result.draw && run.result.winner === 0;
    assert.equal(res.body.granted.coins, R.soloFinished.coins + (won ? R.fiveWin.coins : 0));
  }
  const board = (await call('GET', '/leaderboard?game=five&period=all&scope=global', undefined, g)).body;
  assert.equal(board.rows.length, 1);
  assert.equal(board.rows[0].score, total, 'zbir bodova obje partije');

  // telefon tvrdi da je bot težak, a igrao je lak: potezi se ne slažu
  const st = (await call('POST', '/solo/start', { gameId: 'five' }, g)).body;
  const easy = playFive(FIVE_SOLO_RULES, st.seed, 1, 'easy');
  const lie = await call('POST', '/solo/results', { token: st.token, gameId: 'five', ruleSetId: 'builtin', rulesVersion: 0, seed: st.seed, actions: easy.actions, five: { bots: 1, level: 'hard' } }, g);
  assert.equal(lie.status, 422, JSON.stringify(lie.body));
});

test('Pet u nizu: kampanja, prvi nivo sa ugrađenim pravilima', async () => {
  const g = (await call('POST', '/auth/guest', {})).body.accessToken as string;
  await call('POST', '/me/rank-listed', { listed: true }, g);
  const content = (await call('GET', '/content', undefined, g)).body;
  const camp = content.campaigns.find((c: { game: string }) => c.game === 'five');
  assert.ok(camp, 'kampanja Pet u nizu postoji');
  const level = camp.chapters[0].levels[0];
  assert.equal(level.id, STARTER_CAMPAIGNS.five.chapters[0]!.levels[0]!.id);
  const rules = FiveRulesSchema.parse(mergeRules(FIVE_DEFAULT_RULES, level.rules));
  assert.deepEqual(rules.opponents, fiveLevelRules({ level: 'easy' }).opponents);
  const seed = 'kamp-five-1';
  const run = playFive(rules, seed, 1, 'easy');
  const res = await call('POST', '/campaign/results', { game: 'five', levelId: level.id, levelVersion: level.version, ruleSetId: 'builtin', rulesVersion: 0, seed, actions: run.actions }, g);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.won, !run.result.draw && run.result.winner === 0);
});

test('fivePoints: po protivniku iza tebe, neriješeno pola', () => {
  assert.equal(fivePoints([1, 2], ['human', 'hard'], 0, false), 15);
  assert.equal(fivePoints([2, 1], ['human', 'hard'], 0, false), 0);
  assert.equal(fivePoints([1, 2, 3], ['human', 'easy', 'medium'], 0, false), 15);
});
