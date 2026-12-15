import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { playBlockFitBot, playPeaks, playSpinYamb } from '@peakspin/bots';
import { BlockFitRulesSchema, DEFAULT_MISSION_RULES, PEAKS_DEFAULT_RULES, SPINYAMB_DEFAULT_RULES, periodKey } from '@peakspin/rules-schema';
import { createServer } from '../src/app';
import { contribution, counterKey } from '../src/progress';
import { testDatabase } from './db';

const HTTP = 'http://127.0.0.1:25732';
let server: Awaited<ReturnType<typeof createServer>>;
let content: any;

before(async () => {
  const { db } = await testDatabase('progression');
  server = await createServer({ gamePort: 25731, httpPort: 25732, host: '127.0.0.1', adminToken: 'test-token' }, { db });
  await server.listen();
  content = await fetch(`${HTTP}/content`).then((r) => r.json());
});
after(async () => {
  await server.close();
  await server.db.$disconnect();
});

const call = async (method: string, path: string, body?: unknown, token?: string, admin = false) => {
  const res = await fetch(`${HTTP}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(admin ? { 'x-admin-token': 'test-token' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
};

/** Registrovan igrač direktno u bazi (brže od email koda) + access token. */
async function user(nick: string) {
  const db = server.db;
  const p = await db.player.create({ data: { nickname: nick, nicknameKey: nick.toLowerCase() } });
  await db.identity.create({ data: { playerId: p.id, provider: 'email', subject: `${nick}@x.com` } });
  return { id: p.id, token: await server.tokens.signAccess({ sub: p.id, gn: p.guestNumber, reg: true, nick }) };
}

async function playPeaksSolo(token: string, mistakeRate = 0.02) {
  const st = (await call('POST', '/solo/start', { gameId: 'peaks' }, token)).body;
  const layout = content.layouts.find((l: any) => l.id === st.layoutId);
  const run = playPeaks(PEAKS_DEFAULT_RULES, layout, st.seed, { mistakeRate });
  return call('POST', '/solo/results', { token: st.token, gameId: 'peaks', ruleSetId: 'builtin', rulesVersion: 0, seed: st.seed, layoutId: layout.id, layoutVersion: layout.version, actions: run.actions }, token);
}

test('misije: doprinos partije po metrici (prag, igra)', () => {
  assert.equal(contribution({ metric: 'peaksStreak', param: 8 }, { gameId: 'peaks', maxStreak: 9 }), 1);
  assert.equal(contribution({ metric: 'peaksStreak', param: 8 }, { gameId: 'peaks', maxStreak: 7 }), 0);
  assert.equal(contribution({ metric: 'score', param: 100, gameId: 'spinyamb' }, { gameId: 'peaks', score: 500 }), 0);
  assert.equal(contribution({ metric: 'spinGoals' }, { gameId: 'spinyamb', goalsReached: 3 }), 3);
  // Slagalica: niz (combo) i prazne table; niz u Peaksu se ne broji
  assert.equal(contribution({ metric: 'blockfitCombo', param: 5 }, { gameId: 'blockfit', maxStreak: 6 }), 1);
  assert.equal(contribution({ metric: 'blockfitCombo', param: 5 }, { gameId: 'blockfit', maxStreak: 4 }), 0);
  assert.equal(contribution({ metric: 'blockfitCombo', param: 5 }, { gameId: 'peaks', maxStreak: 9 }), 0);
  assert.equal(contribution({ metric: 'blockfitPerfect' }, { gameId: 'blockfit', perfectClears: 2 }), 2);
  assert.equal(contribution({ metric: 'gamesPlayed' }, { gameId: 'peaks', countsAsGame: false, newStars: 1 }), 0);
  assert.equal(contribution({ metric: 'campaignChapters' }, { gameId: 'freecell', countsAsGame: false, chaptersCompleted: 1 }), 1);
  assert.equal(contribution({ metric: 'campaignPerfect', gameId: 'spider' }, { gameId: 'freecell', perfectLevels: 1 }), 0, 'misija samo za Spider');
  assert.equal(counterKey({ metric: 'peaksStreak', param: 8 }), 'peaksStreak:8:');
});

test('misije: 3 partije završe dnevnu misiju (nagrada jednom), napredak u /missions', async () => {
  const u = await user('Mis1');
  const results = [];
  for (let i = 0; i < 3; i++) results.push((await playPeaksSolo(u.token)).body);
  const done = results.flatMap((r) => r.completed.map((c: any) => c.id));
  assert.ok(done.includes('d-play3'), JSON.stringify(done));
  assert.equal(done.filter((d) => d === 'd-play3').length, 1);
  const ov = (await call('GET', '/missions', undefined, u.token)).body;
  const play3 = ov.daily.items.find((x: any) => x.id === 'd-play3');
  assert.deepEqual([play3.progress, play3.done], [3, true]);
  const games10 = ov.achievements.find((x: any) => x.id === 'a-games10');
  assert.equal(games10.progress, 3);
  // četvrta partija: misija ostaje završena, bez nove nagrade
  const fourth = (await playPeaksSolo(u.token)).body;
  assert.ok(!fourth.completed.some((c: any) => c.id === 'd-play3'));
  const ledger = await server.db.rewardLedger.findMany({ where: { playerId: u.id, source: 'mission' } });
  assert.equal(ledger.filter((l) => l.sourceId.startsWith('d-play3')).length, 1);
});

test('misije: Spin Yamb ciljevi rundi; admin mijenja misije (provjera, važe odmah)', async () => {
  const u = await user('Mis2');
  const st = (await call('POST', '/solo/start', { gameId: 'spinyamb' }, u.token)).body;
  const run = playSpinYamb(SPINYAMB_DEFAULT_RULES, st.seed, { streamKey: 'solo' });
  await call('POST', '/solo/results', { token: st.token, gameId: 'spinyamb', ruleSetId: 'builtin', rulesVersion: 0, seed: st.seed, actions: run.actions }, u.token);
  const ov = (await call('GET', '/missions', undefined, u.token)).body;
  const goals = ov.daily.items.find((x: any) => x.id === 'd-goals3');
  assert.equal(goals.progress, Math.min(3, (run.result as any).goalsReached));

  const dup = await call('PUT', '/admin/missions', { ...DEFAULT_MISSION_RULES, achievements: [...DEFAULT_MISSION_RULES.achievements, { ...DEFAULT_MISSION_RULES.achievements[0] }] }, undefined, true);
  assert.equal(dup.status, 422, 'isti id dvaput');
  const next = { ...DEFAULT_MISSION_RULES, missions: DEFAULT_MISSION_RULES.missions.map((m) => (m.id === 'd-play3' ? { ...m, target: 1 } : m)) };
  assert.equal((await call('PUT', '/admin/missions', next, undefined, true)).body.version, 1);
  const u2 = await user('Mis3');
  const r = (await playPeaksSolo(u2.token)).body;
  assert.ok(r.completed.some((c: any) => c.id === 'd-play3'), 'cilj 1 → završeno odmah');
  await call('PUT', '/admin/missions', DEFAULT_MISSION_RULES, undefined, true);
});

test('grupni izazov: zbir članova, sanduk samo uz dovoljan doprinos, jednom', async () => {
  const [a, b] = [await user('Grp_A'), await user('Grp_B')];
  const g = (await call('POST', '/groups', { name: 'Izazov' }, a.token)).body;
  await call('POST', '/groups/join', { code: g.code }, b.token);
  // izazov: 20 očišćenih stolova; upiši direktno u brojače ove sedmice (partije su testirane gore)
  const week = periodKey('weekly');
  const key = counterKey(DEFAULT_MISSION_RULES.groupChallenge);
  await server.db.statCounter.create({ data: { playerId: a.id, periodKey: week, key, value: 19 } });
  let ch = (await call('GET', `/groups/${g.id}/challenge`, undefined, a.token)).body;
  assert.deepEqual([ch.progress, ch.done], [19, false]);
  assert.equal((await call('POST', `/groups/${g.id}/challenge/claim`, {}, a.token)).body.error, 'NOT_DONE');
  await server.db.statCounter.create({ data: { playerId: b.id, periodKey: week, key, value: 1 } });
  ch = (await call('GET', `/groups/${g.id}/challenge`, undefined, b.token)).body;
  assert.equal(ch.done, true);
  assert.equal((await call('POST', `/groups/${g.id}/challenge/claim`, {}, b.token)).body.error, 'LOW_CONTRIBUTION', 'B je doprinio 1 < 2');
  const ok = await call('POST', `/groups/${g.id}/challenge/claim`, {}, a.token);
  assert.equal(ok.body.granted.coins, DEFAULT_MISSION_RULES.groupChallenge.reward.coins);
  assert.equal((await call('POST', `/groups/${g.id}/challenge/claim`, {}, a.token)).body.granted.coins, 0, 'jednom');
});

test('lige: XP → bodovi u grupi lige; obračun sedmice: promocija i nagrade', async () => {
  const leagues = server.leagues;
  const lastWeek = new Date(Date.now() - 7 * 86_400_000);
  const players = [];
  for (let i = 0; i < 12; i++) players.push(await user(`Lg${String(i).padStart(2, '0')}`));
  for (const [i, p] of players.entries()) await leagues.addPoints(p.id, (i + 1) * 10, lastWeek);
  const prev = periodKey('weekly', lastWeek);
  const members = await server.db.leagueMember.findMany({ where: { week: prev, playerId: { in: players.map((p) => p.id) } } });
  assert.equal(new Set(members.map((m) => m.bucket)).size, 1, 'svi u istoj grupi (do 30)');

  // ova sedmica: prvi poziv obračuna prošlu (raniji testovi su je već "obračunali" praznu: poništi)
  await server.db.leagueWeek.deleteMany({ where: { week: prev } });
  const now = (await call('GET', '/league', undefined, players[0]!.token)).body;
  assert.equal(now.joined, false);
  const best = await server.db.player.findUniqueOrThrow({ where: { id: players[11]!.id } });
  const worst = await server.db.player.findUniqueOrThrow({ where: { id: players[0]!.id } });
  assert.equal(best.leagueTier, 1, 'najbolji ide u Srebro');
  assert.equal(worst.leagueTier, 0, 'Bronza ne može niže');
  const prize = await server.db.rewardLedger.findFirst({ where: { playerId: players[11]!.id, source: 'league' } });
  assert.equal(prize?.coins, 100);

  // XP ove sedmice: igrač ulazi u grupu svoje (nove) lige
  await playPeaksSolo(players[11]!.token);
  const l = (await call('GET', '/league', undefined, players[11]!.token)).body;
  assert.equal(l.joined, true);
  assert.equal(l.tierName, 'silver');
  assert.ok(l.rows[0].points > 0);
});

test('turnir Slagalice: pravila utrke (3 min), isti seed, replay verifikovan', async () => {
  const now = Date.now();
  const t = await call('POST', '/admin/tournaments', { id: 'slagalica-kup', name: { bs: 'Slagalica kup', en: 'Block Fit cup' }, gameId: 'blockfit', attempts: 1, startsAt: new Date(now - 60_000).toISOString(), endsAt: new Date(now + 3600_000).toISOString(), prizes: [100] }, undefined, true);
  assert.equal(t.status, 200, JSON.stringify(t.body));
  const u = await user('Tur_Fit');
  const s = (await call('POST', '/tournaments/slagalica-kup/start', {}, u.token)).body;
  const rules = BlockFitRulesSchema.parse(s.rules);
  assert.equal(rules.time.limitSec, 180);
  assert.equal(rules.boosters.enabled, false);
  // nekoliko komada brzo, pa odustajanje (vrijeme mora stati u stvarno vrijeme pokušaja)
  const run = playBlockFitBot(rules, s.seed, { maxMoves: 8, stepMs: 50 });
  const actions = run.result ? run.actions : [...run.actions, { type: 'forfeit', at: run.state.nowMs + 10 }];
  const res = await call('POST', '/tournaments/slagalica-kup/results', { attempt: s.attempt, actions }, u.token);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.score, run.state.score);
});

test('turniri: admin zakaže, isti seed za sve, limit pokušaja, najbolji rezultat, nagrade na kraju', async () => {
  const now = Date.now();
  const t = await call('POST', '/admin/tournaments', { id: 'probni-kup', name: { bs: 'Probni kup', en: 'Test cup' }, gameId: 'peaks', attempts: 2, startsAt: new Date(now - 60_000).toISOString(), endsAt: new Date(now + 3600_000).toISOString(), prizes: [500, 200] }, undefined, true);
  assert.equal(t.status, 200, JSON.stringify(t.body));
  const guest = (await call('POST', '/auth/guest', {})).body;
  assert.equal((await call('POST', '/tournaments/probni-kup/start', {}, guest.accessToken)).body.error, 'NOT_REGISTERED');

  const [a, b] = [await user('Tur_A'), await user('Tur_B')];
  const play = async (u: { token: string }, mistakeRate: number) => {
    const s = (await call('POST', '/tournaments/probni-kup/start', {}, u.token)).body;
    const run = playPeaks(PEAKS_DEFAULT_RULES, s.layout, s.seed, { mistakeRate, msPerMove: 1 });
    // bot "igra" trenutno; vrijeme poteza mora stati u stvarno vrijeme pokušaja
    const res = await call('POST', '/tournaments/probni-kup/results', { attempt: s.attempt, actions: run.actions.map((x: any) => ({ ...x, at: Math.min(x.at, 1000) })) }, u.token);
    return { s, run, res };
  };
  const a1 = await play(a, 0.02);
  const b1 = await play(b, 0.02);
  assert.equal(a1.s.seed, b1.s.seed, 'pokušaj 1 = isti seed za sve');
  assert.equal(a1.res.status, 200, JSON.stringify(a1.res.body));
  const a2 = await play(a, 0.3);
  assert.notEqual(a2.s.seed, a1.s.seed, 'pokušaj 2 = drugi seed');
  assert.equal((await call('POST', '/tournaments/probni-kup/start', {}, a.token)).body.error, 'NO_ATTEMPTS');
  assert.equal((await call('POST', '/tournaments/probni-kup/results', { attempt: 1, actions: a1.run.actions }, a.token)).body.error, 'ALREADY_SUBMITTED');

  const detail = (await call('GET', '/tournaments/probni-kup', undefined, a.token)).body;
  assert.equal(detail.rows.find((r: any) => r.name === 'Tur_A').score, Math.max(a1.res.body.score, a2.res.body.score));
  assert.equal(detail.myAttempts.length, 2);

  // kraj turnira → nagrade po mjestu (jednom)
  await server.db.tournament.update({ where: { id: 'probni-kup' }, data: { endsAt: new Date(Date.now() - 1000) } });
  const list = (await call('GET', '/tournaments', undefined, a.token)).body;
  assert.equal(list.find((x: any) => x.id === 'probni-kup').status, 'ended');
  const prizes = await server.db.rewardLedger.findMany({ where: { source: 'tournament-prize', sourceId: 'probni-kup' } });
  assert.equal(prizes.length, 2);
  const winner = detail.rows[0].playerId;
  assert.equal(prizes.find((p) => p.playerId === winner)!.coins, 500);
  await server.tournaments.settle('probni-kup');
  assert.equal((await server.db.rewardLedger.count({ where: { source: 'tournament-prize', sourceId: 'probni-kup' } })), 2, 'obračun jednom');
});
