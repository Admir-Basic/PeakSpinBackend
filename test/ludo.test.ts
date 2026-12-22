import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { ludoBotAction, type LudoBotLevel } from '@peakspin/bots';
import { LudoEngine, type LudoAction } from '@peakspin/engine-ludo';
import { DEFAULT_REWARD_RULES as R, LUDO_SOLO_RULES, ludoColors, ludoPoints, withLudoPowers, withLudoGrowOff, withLudoSixLimit3, withLudoTraps } from '@peakspin/rules-schema';
import { createServer } from '../src/app';
import { testDatabase } from './db';

/** Ne ljuti se, rang lista i provjera botova (PLAN A16.8 faza 5). */
const HTTP = 'http://127.0.0.1:26042';
let server: Awaited<ReturnType<typeof createServer>>;

before(async () => {
  const { db } = await testDatabase('ludo');
  server = await createServer({ gamePort: 26041, httpPort: 26042, host: '127.0.0.1', adminToken: 'test-token' }, { db });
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

/**
 * Partija kao na telefonu: igrač (mjesto 0) igra kao bot `me`, botovi sa seedom `${seed}/bot`.
 * `early` = kao nova aplikacija (botovi u `setup.bots`, kraj čim igrač završi); false = starija aplikacija (do kraja).
 */
function playLudo(seed: string, bots: number, level: LudoBotLevel, fun = false, me: LudoBotLevel = 'hard', early = true) {
  const botSeats = early ? Array.from({ length: bots }, (_, i) => i + 1) : [];
  // starija aplikacija (`early` = false) nije imala ni zamke, a šestica je bacala ponovo najviše 3 puta zaredom
  const base = early ? LUDO_SOLO_RULES : withLudoSixLimit3(withLudoTraps(withLudoGrowOff(LUDO_SOLO_RULES), false));
  let s = LudoEngine.createGame({ rules: fun ? withLudoPowers(base) : base, seed, setup: { colors: ludoColors(bots + 1), bots: botSeats } });
  const actions: LudoAction[] = [{ type: 'start', at: 0 }];
  let r = LudoEngine.applyAction(s, actions[0]!);
  assert.ok(r.ok);
  s = r.state;
  let at = 0;
  while (s.status === 'playing') {
    at += 700;
    const a = s.current === 0 ? ludoBotAction(s, me, at, 'me') : ludoBotAction(s, level, at, `${seed}/bot`);
    r = LudoEngine.applyAction(s, a);
    assert.ok(r.ok, JSON.stringify(a));
    s = r.state;
    actions.push(a);
    assert.ok(actions.length < 5000);
  }
  return { actions, result: LudoEngine.getResult(s)! };
}

test('Ne ljuti se: solo protiv botova ide na rang listu sa zbirom bodova, lažan potez bota odbijen', async () => {
  const g = (await call('POST', '/auth/guest', {})).body.accessToken as string;
  await call('POST', '/me/rank-listed', { listed: true }, g);
  let total = 0;
  for (const [bots, level] of [[3, 'hard'], [1, 'easy']] as const) {
    const st = (await call('POST', '/solo/start', { gameId: 'ludo' }, g)).body;
    assert.ok(st.token && st.seed);
    const run = playLudo(st.seed, bots, level);
    // igrač je završio: partija je gotova, botovi ne igraju do kraja
    assert.equal(run.result.order.filter((x) => x !== 0).length, bots);
    const points = ludoPoints(run.result.places, run.result.places.map((_, i) => (i === 0 ? 'human' : level)), 0);
    total += points;
    const res = await call('POST', '/solo/results', { token: st.token, gameId: 'ludo', ruleSetId: 'builtin', rulesVersion: 0, seed: st.seed, actions: run.actions, ludo: { bots, level } }, g);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.leaderboard, true);
    const won = run.result.places[0] === 1;
    assert.equal(res.body.granted.coins, R.soloFinished.coins + (won ? R.ludoWin.coins : 0));
  }
  const board = (await call('GET', '/leaderboard?game=ludo&period=all&scope=global', undefined, g)).body;
  assert.equal(board.rows.length, 1);
  assert.equal(board.rows[0].score, total, 'zbir bodova obje partije');

  // telefon tvrdi da su botovi lakši nego što jesu: potezi se ne slažu
  const st = (await call('POST', '/solo/start', { gameId: 'ludo' }, g)).body;
  const hard = playLudo(st.seed, 3, 'easy');
  const lie = await call('POST', '/solo/results', { token: st.token, gameId: 'ludo', ruleSetId: 'builtin', rulesVersion: 0, seed: st.seed, actions: hard.actions, ludo: { bots: 3, level: 'hard' } }, g);
  assert.equal(lie.status, 422, JSON.stringify(lie.body));

  // Zabava: nagrada da, rang lista ne
  const fs = (await call('POST', '/solo/start', { gameId: 'ludo' }, g)).body;
  const fun = playLudo(fs.seed, 2, 'medium', true);
  const fr = await call('POST', '/solo/results', { token: fs.token, gameId: 'ludo', ruleSetId: 'builtin', rulesVersion: 0, seed: fs.seed, actions: fun.actions, ludo: { bots: 2, level: 'medium', fun: true } }, g);
  assert.equal(fr.status, 200, JSON.stringify(fr.body));
  assert.equal(fr.body.leaderboard, false);

  // drugi igrač sa jednom partijom: `me` i redoslijed po zbiru; starija aplikacija (botovi igraju do kraja) i dalje prolazi
  const g2 = (await call('POST', '/auth/guest', {})).body.accessToken as string;
  await call('POST', '/me/rank-listed', { listed: true }, g2);
  const s2 = (await call('POST', '/solo/start', { gameId: 'ludo' }, g2)).body;
  const r2 = playLudo(s2.seed, 3, 'medium', false, 'easy', false);
  const p2 = await call('POST', '/solo/results', { token: s2.token, gameId: 'ludo', ruleSetId: 'builtin', rulesVersion: 0, seed: s2.seed, actions: r2.actions, ludo: { bots: 3, level: 'medium' } }, g2);
  assert.equal(p2.status, 200, JSON.stringify(p2.body));
  const b2 = (await call('GET', '/leaderboard?game=ludo&period=week&scope=global', undefined, g2)).body;
  assert.equal(b2.rows.length, 2);
  assert.ok(b2.rows[0].score >= b2.rows[1].score);
  assert.equal(b2.me.playerId !== undefined, true);
});

test('ludoPoints: po protivniku iza tebe, po težini', () => {
  assert.equal(ludoPoints([1, 2, 3, 4], ['human', 'hard', 'hard', 'hard'], 0), 45);
  assert.equal(ludoPoints([2, 1, 3, 4], ['human', 'easy', 'medium', 'hard'], 0), 25);
  assert.equal(ludoPoints([4, 1, 2, 3], ['human', 'hard', 'hard', 'hard'], 0), 0);
  assert.equal(ludoPoints([1, 2], ['human', 'human'], 0), 15);
});
