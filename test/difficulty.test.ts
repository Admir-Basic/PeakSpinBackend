import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { playFreeCell, playSpider, playSpinYamb } from '@peakspin/bots';
import { DEFAULT_REWARD_RULES as R, FREECELL_DEFAULT_RULES, SPIDER_DEFAULT_RULES, SPINYAMB_DEFAULT_RULES, withFreeCellDifficulty, withSpiderDifficulty, withSpinYambMode, type Difficulty, type SpinYambPlayMode } from '@peakspin/rules-schema';
import { createServer } from '../src/app';
import { testDatabase } from './db';

const HTTP = 'http://127.0.0.1:25942';
let server: Awaited<ReturnType<typeof createServer>>;

before(async () => {
  const { db } = await testDatabase('difficulty');
  server = await createServer({ gamePort: 25941, httpPort: 25942, host: '127.0.0.1', adminToken: 'test-token' }, { db });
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

/** Brza partija sa izabranom težinom; bot igra do kraja. `playAs` = težina koju bot stvarno igra (za lažnu prijavu). */
async function play(game: 'spider' | 'freecell', token: string, difficulty?: Difficulty, playAs: Difficulty = difficulty ?? 'medium') {
  const st = (await call('POST', '/solo/start', { gameId: game }, token)).body;
  const run = game === 'spider' ? playSpider(withSpiderDifficulty(SPIDER_DEFAULT_RULES, playAs), st.seed) : playFreeCell(withFreeCellDifficulty(FREECELL_DEFAULT_RULES, playAs), st.seed);
  const res = await call('POST', '/solo/results', { token: st.token, gameId: game, ruleSetId: 'builtin', rulesVersion: 0, seed: st.seed, actions: run.actions, ...(difficulty ? { difficulty } : {}) }, token);
  return { solved: !!run.result?.solved, res };
}

test('težina: svaka na svoju rang listu, nagrada po težini, lažna težina odbijena', async () => {
  const g = (await call('POST', '/auth/guest', {})).body.accessToken as string;

  for (const game of ['spider', 'freecell'] as const) {
    // lako; FreeCell bot rješava skoro svaku, pa se provjeri i nagrada
    let easy = await play(game, g, 'easy');
    for (let i = 0; i < 4 && !easy.solved; i++) easy = await play(game, g, 'easy');
    assert.equal(easy.res.status, 200, JSON.stringify(easy.res.body));
    assert.equal(easy.res.body.leaderboard, true);
    const easyReward = game === 'spider' ? R.spiderSolvedEasy : R.freecellSolvedEasy;
    if (easy.solved) assert.equal(easy.res.body.granted.coins, R.soloFinished.coins + easyReward.coins, `${game}: manja nagrada za lako`);
    else assert.equal(game, 'spider', 'FreeCell bot treba riješiti lako dijeljenje');

    const hard = await play(game, g, 'hard');
    assert.equal(hard.res.status, 200);
    const hardReward = game === 'spider' ? R.spiderSolvedHard : R.freecellSolvedHard;
    if (hard.solved) assert.equal(hard.res.body.granted.coins, R.soloFinished.coins + hardReward.coins, `${game}: veća nagrada za teško`);
    // bez polja = stara aplikacija, srednja lista
    assert.equal((await play(game, g)).res.status, 200);
    // partija odigrana lako a prijavljena kao teško se ne slaže sa replayem
    assert.equal((await play(game, g, 'hard', 'easy')).res.status, 422, `${game}: lažna težina`);
  }

  const boards = new Set((await server.db.scoreEntry.findMany()).map((e) => e.gameId));
  for (const b of ['spider', 'spider-easy', 'spider-hard', 'freecell', 'freecell-easy', 'freecell-hard']) assert.ok(boards.has(b), b);
  assert.equal((await call('GET', '/leaderboard?game=freecell-easy&period=all&scope=global')).status, 200);
  assert.equal((await call('POST', '/solo/results', { gameId: 'spider', ruleSetId: 'builtin', rulesVersion: 0, seed: 'x', actions: [{ type: 'start', at: 0 }], difficulty: 'insane' }, g)).status, 400);

  // izazov dana: nema liste za lako i teško
  assert.equal((await call('POST', '/daily/start', { board: 'spider-easy' }, g)).status, 400);
  assert.equal((await call('GET', '/daily/leaderboard?board=freecell-hard')).status, 400);
  const daily = JSON.stringify((await call('GET', '/daily', undefined, g)).body);
  assert.ok(!daily.includes('-easy') && !daily.includes('-hard'));
});

test('Spin Yamb način: Sprint i Klasik na svoje liste, bez polja = Sprint, izazov dana samo Sprint', async () => {
  const g = (await call('POST', '/auth/guest', {})).body.accessToken as string;
  const play = async (mode?: SpinYambPlayMode) => {
    const st = (await call('POST', '/solo/start', { gameId: 'spinyamb' }, g)).body;
    const run = playSpinYamb(withSpinYambMode(SPINYAMB_DEFAULT_RULES, mode ?? 'sprint'), st.seed, { streamKey: 'solo' });
    return call('POST', '/solo/results', { token: st.token, gameId: 'spinyamb', ruleSetId: 'builtin', rulesVersion: 0, seed: st.seed, actions: run.actions, ...(mode ? { playMode: mode } : {}) }, g);
  };
  // bot igra brže od čovjeka (vremena poteza su "sumnjiva"), pa se rang lista provjerava kroz zapis partije (ista lista)
  assert.equal((await play('classic')).status, 200);
  assert.equal((await play('sprint')).status, 200);
  assert.equal((await play()).status, 200);
  const games = (await server.db.gamePlay.findMany({ where: { game: { startsWith: 'spinyamb' } } })).map((e) => e.game);
  assert.deepEqual(games.filter((b) => b === 'spinyamb-classic').length, 1);
  assert.equal(games.filter((b) => b === 'spinyamb').length, 2, 'Sprint i stara aplikacija');
  assert.equal((await call('POST', '/daily/start', { board: 'spinyamb-classic' }, g)).status, 400);
});
