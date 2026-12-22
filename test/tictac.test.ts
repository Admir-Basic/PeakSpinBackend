import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { tictacBotAction, tictacForcedWin, type TictacBotLevel } from '@peakspin/bots';
import { TictacEngine, type TictacAction } from '@peakspin/engine-tictac';
import { DEFAULT_REWARD_RULES as R, STARTER_CAMPAIGNS, TICTAC_DEFAULT_RULES, TICTAC_SOLO_RULES, TictacRulesSchema, campaignBoss, mergeRules, tictacPoints, withTictacMode, type TictacMode } from '@peakspin/rules-schema';
import { TICTAC_PUZZLES, tictacChapters } from '../packages/scripts/tictac-campaign';
import { createServer } from '../src/app';
import { testDatabase } from './db';

/** Iks-oks: solo protiv bota, rang lista (zbir), kampanja (PLAN A18.4). */
const HTTP = 'http://127.0.0.1:26062';
let server: Awaited<ReturnType<typeof createServer>>;

before(async () => {
  const { db } = await testDatabase('tictac');
  server = await createServer({ gamePort: 26061, httpPort: 26062, host: '127.0.0.1', adminToken: 'test-token' }, { db });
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

/** Partija kao na telefonu: igrač (X) igra kao bot `me`, protivnik sa seedom `${seed}/bot`. */
function playTictac(rules: typeof TICTAC_SOLO_RULES, seed: string, level: TictacBotLevel, me: TictacBotLevel = 'hard') {
  let s = TictacEngine.createGame({ rules, seed, setup: { colors: [0, 1] } });
  const actions: TictacAction[] = [{ type: 'start', at: 0 }];
  let r = TictacEngine.applyAction(s, actions[0]!);
  assert.ok(r.ok);
  s = r.state;
  let at = 0;
  while (s.status === 'playing') {
    at += 900;
    const a = s.current === 0 ? tictacBotAction(s, me, at, 'me') : tictacBotAction(s, level, at, `${seed}/bot`);
    r = TictacEngine.applyAction(s, a);
    assert.ok(r.ok, JSON.stringify(a));
    s = r.state;
    actions.push(a);
  }
  return { actions, result: TictacEngine.getResult(s)! };
}

test('Iks-oks: solo u sva tri načina ide na rang listu sa zbirom bodova, lažan potez bota odbijen', async () => {
  const g = (await call('POST', '/auth/guest', {})).body.accessToken as string;
  await call('POST', '/me/rank-listed', { listed: true }, g);
  let total = 0;
  for (const mode of ['classic', 'nesting', 'ultimate'] as TictacMode[]) {
    const st = (await call('POST', '/solo/start', { gameId: 'tictac' }, g)).body;
    assert.ok(st.token && st.seed);
    const run = playTictac(withTictacMode(TICTAC_SOLO_RULES, mode), st.seed, 'easy');
    total += tictacPoints(run.result, 'easy', 0, mode);
    const res = await call('POST', '/solo/results', { token: st.token, gameId: 'tictac', ruleSetId: 'builtin', rulesVersion: 0, seed: st.seed, actions: run.actions, tictac: { level: 'easy', mode } }, g);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.leaderboard, true);
    const won = !run.result.draw && run.result.winner === 0;
    assert.equal(res.body.granted.coins, R.soloFinished.coins + (won ? R.tictacWin.coins : 0));
  }
  const board = (await call('GET', '/leaderboard?game=tictac&period=all&scope=global', undefined, g)).body;
  assert.equal(board.rows.length, 1);
  assert.equal(board.rows[0].score, total, 'zbir bodova sve tri partije');

  // telefon tvrdi drugi način: potezi ne prolaze ili se bot ne slaže
  const st = (await call('POST', '/solo/start', { gameId: 'tictac' }, g)).body;
  const easy = playTictac(withTictacMode(TICTAC_SOLO_RULES, 'nesting'), st.seed, 'easy');
  const lie = await call('POST', '/solo/results', { token: st.token, gameId: 'tictac', ruleSetId: 'builtin', rulesVersion: 0, seed: st.seed, actions: easy.actions, tictac: { level: 'hard', mode: 'nesting' } }, g);
  assert.equal(lie.status, 422, JSON.stringify(lie.body));
});

test('Iks-oks: kampanja, prvi nivo i zagonetka sa ugrađenim pravilima', async () => {
  const g = (await call('POST', '/auth/guest', {})).body.accessToken as string;
  await call('POST', '/me/rank-listed', { listed: true }, g);
  const content = (await call('GET', '/content', undefined, g)).body;
  const camp = content.campaigns.find((c: { game: string }) => c.game === 'tictac');
  assert.ok(camp, 'kampanja Iks-oks postoji');
  for (const k of [0, 5]) {
    const level = camp.chapters[0].levels[k];
    assert.equal(level.id, STARTER_CAMPAIGNS.tictac.chapters[0]!.levels[k]!.id);
    const rules = TictacRulesSchema.parse(mergeRules(TICTAC_DEFAULT_RULES, level.rules));
    const seed = `kamp-tt-${k}`;
    const run = playTictac(rules, seed, rules.opponents.level);
    const res = await call('POST', '/campaign/results', { game: 'tictac', levelId: level.id, levelVersion: level.version, ruleSetId: 'builtin', rulesVersion: 0, seed, actions: run.actions }, g);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.won, !run.result.draw && run.result.winner === 0);
    if (k === 5) assert.equal(res.body.won, true, 'zagonetka: težak igrač je riješi');
  }
});

test('Iks-oks: zagonetke kampanje su rješive u zadanom broju poteza (i ne brže)', () => {
  const all = [...TICTAC_PUZZLES, ...STARTER_CAMPAIGNS.tictac.chapters[0]!.levels.flatMap((l) => {
    const r = l.rules as { preset?: { cell: number; seat: number }[]; opponents?: { level?: string } };
    return r.preset?.length ? [{ n: Number(l.goals.at(-1)!.value), preset: r.preset }] : [];
  })];
  assert.equal(all.length, 11);
  for (const p of all) {
    let s = TictacEngine.createGame({ rules: { ...TICTAC_SOLO_RULES, preset: p.preset }, seed: 'p', setup: { colors: [0, 1] } });
    const r = TictacEngine.applyAction(s, { type: 'start', at: 0 });
    assert.ok(r.ok);
    s = r.state;
    assert.equal(tictacForcedWin(s, p.n), true, JSON.stringify(p));
    if (p.n > 1) assert.equal(tictacForcedWin(s, p.n - 1), false, JSON.stringify(p));
  }
});

test('Iks-oks: boss svakog poglavlja od drugog i bodovi', () => {
  for (const ch of tictacChapters()) {
    const last = ch.levels.at(-1)!;
    assert.ok(campaignBoss('tictac', last), `${ch.id}: zadnji nivo ima boss pravilo`);
  }
  assert.equal(tictacPoints({ places: [1, 2], draw: false }, 'hard', 0, 'classic'), 15);
  assert.equal(tictacPoints({ places: [1, 2], draw: false }, 'medium', 0, 'ultimate'), 20);
  assert.equal(tictacPoints({ places: [1, 1], draw: true }, 'hard', 0, 'classic'), 0);
  assert.equal(tictacPoints({ places: [1, 1], draw: true }, 'hard', 0, 'nesting'), 7);
});
