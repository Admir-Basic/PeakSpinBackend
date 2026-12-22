import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { playBlockFitBot, playHexaBot, playBlocks, playFreeCell, playPeaks, playSpinYamb } from '@peakspin/bots';
import { HEXA_DEFAULT_RULES, BLOCKFIT_DEFAULT_RULES, BLOCKS_DEFAULT_RULES, DEFAULT_REWARD_RULES, FREECELL_DEFAULT_RULES, PEAKS_DEFAULT_RULES, SPINYAMB_DEFAULT_RULES, withBoosters } from '@peakspin/rules-schema';
import { createServer } from '../src/app';
import { periodStart } from '../src/rewards';
import { testDatabase } from './db';

const HTTP = 'http://127.0.0.1:25722';
const codes = new Map<string, string>();
let server: Awaited<ReturnType<typeof createServer>>;
let content: any;

before(async () => {
  const { db } = await testDatabase('rewards');
  server = await createServer({ gamePort: 25721, httpPort: 25722, host: '127.0.0.1' }, { db, mailer: { sendLoginCode: async (e, c) => void codes.set(e, c) } });
  await server.listen();
  content = await fetch(`${HTTP}/content`).then((r) => r.json());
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
  const s = (await call('POST', '/auth/guest', {})).body as { accessToken: string; player: { id: string } };
  await call('POST', '/me/rank-listed', { listed: true }, s.accessToken); // na rang listi su samo oni koji to izaberu
  return s;
};

/** Odigraj solo partiju kao telefon: server daje seed (i nivo), bot igra, replay ide nazad. */
async function playSolo(token: string, gameId: 'peaks' | 'spinyamb', offline = false) {
  const start = offline ? { seed: `off-${Math.random()}`, layoutId: 'proto-1', layoutVersion: 1, token: undefined } : (await call('POST', '/solo/start', { gameId }, token)).body;
  if (gameId === 'peaks') {
    const layout = content.layouts.find((l: any) => l.id === start.layoutId);
    const run = playPeaks(PEAKS_DEFAULT_RULES, layout, start.seed, { mistakeRate: 0.02 });
    const body = { token: start.token, gameId, ruleSetId: 'builtin', rulesVersion: 0, seed: start.seed, layoutId: layout.id, layoutVersion: layout.version, actions: run.actions };
    return { run, body, res: await call('POST', '/solo/results', body, token) };
  }
  const run = playSpinYamb(SPINYAMB_DEFAULT_RULES, start.seed, { streamKey: 'solo' });
  const body = { token: start.token, gameId, ruleSetId: 'builtin', rulesVersion: 0, seed: start.seed, actions: run.actions };
  return { run, body, res: await call('POST', '/solo/results', body, token) };
}

test('solo: server daje seed i nivo; replay daje nagrade i rang listu; isti replay drugi put ne daje ništa', async () => {
  const g = await guest();
  const { run, body, res } = await playSolo(g.accessToken, 'peaks');
  assert.equal(res.status, 200);
  const pr = run.result as { score: number; cleared: boolean };
  assert.equal(res.body.score, pr.score);
  const expected = DEFAULT_REWARD_RULES.soloFinished.coins + (pr.cleared ? DEFAULT_REWARD_RULES.peaksCleared.coins : 0);
  assert.equal(res.body.granted.coins, expected);
  assert.equal(res.body.leaderboard, false, 'jedna partija Solitairea je za zabavu; na listu ide takmičenje');
  // novčanik = nagrada za partiju + misije/dostignuća koje je ta partija završila (npr. "Očisti sto")
  const missions = (res.body.completed as { coins: number }[]).reduce((s, c) => s + c.coins, 0);
  assert.equal(res.body.wallet.coins, expected + missions);

  const again = await call('POST', '/solo/results', body, g.accessToken);
  assert.equal(again.body.granted.coins, 0, 'ista partija ne daje dvaput');
  // tuđi token
  const other = await guest();
  assert.equal((await call('POST', '/solo/results', body, other.accessToken)).body.error, 'BAD_TOKEN');
  // promijenjen seed uz token
  assert.equal((await call('POST', '/solo/results', { ...body, seed: 'drugi' }, g.accessToken)).body.error, 'BAD_TOKEN');

  const me = (await call('GET', '/me', undefined, g.accessToken)).body;
  assert.equal(me.wallet.coins, expected + missions);
  assert.ok(me.wallet.level >= 1);
});

test('solo Spin Yamb: nagrada po dostignutom cilju runde', async () => {
  const g = await guest();
  const { run, res } = await playSolo(g.accessToken, 'spinyamb');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const sr = run.result as { totalScore: number; goalsReached: number };
  assert.equal(res.body.score, sr.totalScore);
  const R = DEFAULT_REWARD_RULES;
  assert.equal(res.body.granted.coins, R.soloFinished.coins + R.spinGoalReached.coins * sr.goalsReached);
});

test('offline (bez serverskog seeda): nagrade do dnevnog limita, bez rang liste', async () => {
  const g = await guest();
  let total = 0;
  for (let i = 0; i < 12; i++) {
    const { res } = await playSolo(g.accessToken, 'peaks', true);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.leaderboard, false);
    total += res.body.granted.coins;
  }
  assert.equal(total, DEFAULT_REWARD_RULES.offlineDailyCapCoins, 'limit je zaustavio farmanje');
});

test('rang lista: najbolji po igraču, isto mjesto za isti rezultat, moje mjesto, prijatelji', async () => {
  // direktno u bazu (rezultati su već provjereni gore): tri igrača sa poznatim bodovima
  const db = server.db;
  const mk = async (nick: string) => {
    const p = await db.player.create({ data: { nickname: nick, nicknameKey: nick.toLowerCase(), rankListed: true } });
    await db.identity.create({ data: { playerId: p.id, provider: 'email', subject: `${nick}@x.com` } });
    return p;
  };
  const [a, b, c] = [await mk('Lb_A'), await mk('Lb_B'), await mk('Lb_C')];
  const add = (p: { id: string }, score: number, daysAgo = 0) =>
    db.scoreEntry.create({ data: { playerId: p.id, gameId: 'peaks', score, seed: `lb-${p.id}-${score}-${daysAgo}`, createdAt: new Date(Date.now() - daysAgo * 86_400_000) } });
  await add(a, 900_000);
  await add(a, 100_000);
  await add(b, 900_000);
  await add(c, 950_000, 40); // davno: samo u "svih vremena"

  const week = (await call('GET', '/leaderboard?game=peaks&period=week')).body;
  const top = week.rows.filter((r: any) => r.name.startsWith('Lb_'));
  assert.deepEqual(top.map((r: any) => [r.name, r.score]), [['Lb_A', 900000], ['Lb_B', 900000]]);
  assert.equal(top[0].rank, top[1].rank, 'isti rezultat = isto mjesto');
  const all = (await call('GET', '/leaderboard?game=peaks&period=all')).body;
  assert.equal(all.rows[0].name, 'Lb_C');

  // prijatelji: A i B prijatelji; A vidi samo sebe i B
  await db.friendship.create({ data: { requesterId: a.id, addresseeId: b.id, status: 'accepted' } });
  const tokenA = await server.tokens.signAccess({ sub: a.id, gn: a.guestNumber, reg: true, nick: 'Lb_A' });
  const fr = (await call('GET', '/leaderboard?game=peaks&period=all&scope=friends', undefined, tokenA)).body;
  assert.deepEqual(fr.rows.map((r: any) => r.name).sort(), ['Lb_A', 'Lb_B']);
  assert.equal(fr.me.name, 'Lb_A');
  assert.equal((await call('GET', '/leaderboard?game=peaks&scope=friends')).status, 401);
});

test('načini Peaksa: tiket iz skupa izabranog načina, rezultat na rang listi tog načina', async () => {
  const g = await guest();
  for (const variant of ['golf', 'pyramid', 'mahjong'] as const) {
    const start = (await call('POST', '/solo/start', { gameId: 'peaks', variant }, g.accessToken)).body;
    const layout = content.layouts.find((l: any) => l.id === start.layoutId);
    assert.equal(layout.variant, variant);
    const run = playPeaks(PEAKS_DEFAULT_RULES, layout, start.seed, { mistakeRate: 0.02 });
    const body = { token: start.token, gameId: 'peaks', ruleSetId: 'builtin', rulesVersion: 0, seed: start.seed, layoutId: layout.id, layoutVersion: layout.version, actions: run.actions };
    const res = await call('POST', '/solo/results', body, g.accessToken);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    // na listu od jedne partije ide samo Mahjong; Golf i Piramida kroz takmičenje od 10 rundi (competition.test.ts)
    assert.equal(res.body.leaderboard, variant === 'mahjong');
    const board = (await call('GET', `/leaderboard?game=peaks-${variant}&period=all`)).body;
    assert.equal(variant === 'mahjong', board.rows.some((r: any) => r.playerId === g.player.id && r.score === run.result.score));
  }
  // na TriPeaks listi ovaj igrač nema rezultata
  const tri = (await call('GET', '/leaderboard?game=peaks&period=all')).body;
  assert.ok(!tri.rows.some((r: any) => r.playerId === g.player.id));
  assert.equal((await call('POST', '/solo/start', { gameId: 'peaks', variant: 'nema' }, g.accessToken)).status, 400);
});

test('FreeCell: karta sa servera, replay, nagrada za riješenu partiju i rang lista freecell', async () => {
  const g = await guest();
  assert.equal(content.rules.freecell.race.rules.play.undos, 0);
  const start = (await call('POST', '/solo/start', { gameId: 'freecell' }, g.accessToken)).body;
  assert.equal(start.layoutId, undefined);
  const rs = content.rules.freecell.quick;
  const run = playFreeCell(FREECELL_DEFAULT_RULES, start.seed, { msPerMove: 1500 });
  const body = { token: start.token, gameId: 'freecell', ruleSetId: rs.id, rulesVersion: rs.version, seed: start.seed, actions: run.actions };
  const res = await call('POST', '/solo/results', body, g.accessToken);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.score, run.result.score);
  assert.equal(res.body.granted.reasons.includes('solved'), run.result.solved);
  const board = (await call('GET', '/leaderboard?game=freecell&period=all')).body;
  assert.ok(board.rows.some((r: any) => r.playerId === g.player.id && r.score === run.result.score));
  // podmetnut potez se odbija
  const bad = { ...body, token: undefined, actions: [...run.actions.slice(0, 2), { type: 'move', at: run.actions[1]!.at + 10, from: { kind: 'cell', i: 3 }, to: { kind: 'home' } }] };
  assert.equal((await call('POST', '/solo/results', bad, g.accessToken)).status, 422);
});

test('Blokovi (PLAN A16 faza 5): karta, replay, nagrada po 10 redova, rang lista blocks, misija redova', async () => {
  const g = await guest();
  const start = (await call('POST', '/solo/start', { gameId: 'blocks' }, g.accessToken)).body;
  assert.ok(start.token && start.seed);
  const rs = content.rules.blocks.quick;
  const run = playBlocks(BLOCKS_DEFAULT_RULES, start.seed, { msPerPiece: 1800 });
  assert.ok(run.result.lines >= 10, `bot obrisao ${run.result.lines}`);
  const body = { token: start.token, gameId: 'blocks', ruleSetId: rs.id, rulesVersion: rs.version, seed: start.seed, actions: run.actions };
  const res = await call('POST', '/solo/results', body, g.accessToken);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.score, run.result.score);
  assert.equal(res.body.leaderboard, true);
  assert.ok(res.body.granted.reasons.includes(`lines×${Math.floor(run.result.lines / 10) * 10}`), JSON.stringify(res.body.granted));
  const board = (await call('GET', '/leaderboard?game=blocks&period=all')).body;
  assert.ok(board.rows.some((r: any) => r.playerId === g.player.id && r.score === run.result.score));
  const prog = await server.db.statCounter.findMany({ where: { playerId: g.player.id, periodKey: 'all' } });
  assert.ok(prog.some((p: any) => p.key.startsWith('blocksLines') && p.value === run.result.lines), JSON.stringify(prog));
  // nedovršena partija se odbija
  assert.equal((await call('POST', '/solo/results', { ...body, token: undefined, actions: run.actions.slice(0, -1) }, g.accessToken)).body.error, 'NOT_FINISHED');
});

test('Saće (PLAN A18.2): karta, replay, nagrada po 10 redova, rang lista hexa, misija redova', async () => {
  const g = await guest();
  const rs = content.rules.hexa.quick;
  let start: { token: string; seed: string } = { token: '', seed: '' };
  let run: ReturnType<typeof playHexaBot> | undefined;
  for (let i = 0; i < 6 && !(run?.result && run.result.lines >= 10); i++) {
    start = (await call('POST', '/solo/start', { gameId: 'hexa' }, g.accessToken)).body;
    assert.ok(start.token && start.seed);
    run = playHexaBot(withBoosters(HEXA_DEFAULT_RULES, 'quick'), start.seed, { stepMs: 900, maxMoves: 300 });
  }
  assert.ok(run?.result && run.result.lines >= 10, `bot očistio ${run?.result?.lines}`);
  const body = { token: start.token, gameId: 'hexa', ruleSetId: rs.id, rulesVersion: rs.version, seed: start.seed, actions: run.actions };
  const res = await call('POST', '/solo/results', body, g.accessToken);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.score, run.result.score);
  assert.equal(res.body.leaderboard, true);
  assert.ok(res.body.granted.reasons.includes(`lines×${Math.floor(run.result.lines / 10) * 10}`), JSON.stringify(res.body.granted));
  const board = (await call('GET', '/leaderboard?game=hexa&period=all')).body;
  assert.ok(board.rows.some((r: any) => r.playerId === g.player.id && r.score === run.result!.score));
  const prog = await server.db.statCounter.findMany({ where: { playerId: g.player.id, periodKey: 'all' } });
  assert.ok(prog.some((p: any) => p.key.startsWith('hexaLines') && p.value === run.result!.lines), JSON.stringify(prog));
});

test('Slagalica (PLAN A17 faza 3): karta, replay, nagrada po 10 linija, rang lista blockfit, misija linija', async () => {
  const g = await guest();
  const rs = content.rules.blockfit.quick;
  // server igra brzu igru sa boosterima: bez mjesta, a booster bi pomogao = `stuck`, bot tada šalje `finish`.
  // Seed je slučajan, pa nova karta dok bot ne očisti bar 10 linija (nagrada po 10).
  let start: { token: string; seed: string } = { token: '', seed: '' };
  let run: ReturnType<typeof playBlockFitBot> | undefined;
  for (let i = 0; i < 6 && !(run?.result && run.result.lines >= 10); i++) {
    start = (await call('POST', '/solo/start', { gameId: 'blockfit' }, g.accessToken)).body;
    assert.ok(start.token && start.seed);
    run = playBlockFitBot(withBoosters(BLOCKFIT_DEFAULT_RULES, 'quick'), start.seed, { stepMs: 900, maxMoves: 300 });
  }
  assert.ok(run?.result && run.result.lines >= 10, `bot očistio ${run?.result?.lines}`);
  const body = { token: start.token, gameId: 'blockfit', ruleSetId: rs.id, rulesVersion: rs.version, seed: start.seed, actions: run.actions };
  const res = await call('POST', '/solo/results', body, g.accessToken);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.score, run.result.score);
  assert.equal(res.body.leaderboard, true);
  assert.ok(res.body.granted.reasons.includes(`lines×${Math.floor(run.result.lines / 10) * 10}`), JSON.stringify(res.body.granted));
  const board = (await call('GET', '/leaderboard?game=blockfit&period=all')).body;
  assert.ok(board.rows.some((r: any) => r.playerId === g.player.id && r.score === run.result!.score));
  const prog = await server.db.statCounter.findMany({ where: { playerId: g.player.id, periodKey: 'all' } });
  assert.ok(prog.some((p: any) => p.key.startsWith('blockfitLines') && p.value === run.result!.lines), JSON.stringify(prog));
  // nedovršena partija se odbija
  assert.equal((await call('POST', '/solo/results', { ...body, token: undefined, actions: run.actions.slice(0, -1) }, g.accessToken)).body.error, 'NOT_FINISHED');
});

test('periodStart: dan i sedmica (ponedjeljak) u UTC', () => {
  const wed = new Date(Date.UTC(2026, 10, 25, 15, 30));
  assert.equal(periodStart('day', wed)!.toISOString(), '2026-11-25T00:00:00.000Z');
  assert.equal(periodStart('week', wed)!.toISOString(), '2026-11-23T00:00:00.000Z');
  assert.equal(periodStart('all', wed), null);
});
