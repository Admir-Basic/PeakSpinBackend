import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SPINYAMB_DEFAULT_RULES as R, SPINYAMB_MULTIPLAYER_RULES as MP, SpinYambRulesSchema, withBoosters, type SpinYambRules } from '@peakspin/rules-schema';
import {
  SpinYambEngine,
  isRoundFinishedForAll,
  nextRoundStartAt,
  raceRanking,
  roundStandings,
  type RacePlayer,
  type SpinYambAction,
  type SpinYambEvent,
  type SpinYambState,
} from '@peakspin/engine-spinyamb';

const start = (rules: SpinYambRules = R, seed = 'seed') => {
  const r = SpinYambEngine.applyAction(SpinYambEngine.createGame({ rules, seed, setup: { streamKey: 'shared' } }), { type: 'start', at: 0 });
  assert.ok(r.ok);
  return r.state;
};
function act(s: SpinYambState, a: SpinYambAction) {
  const r = SpinYambEngine.applyAction(s, a);
  if (!r.ok) throw new Error(`odbijeno: ${r.error.code}`);
  return { s: r.state, ev: r.events };
}
const code = (s: SpinYambState, a: SpinYambAction) => {
  const r = SpinYambEngine.applyAction(s, a);
  return r.ok ? 'OK' : r.error.code;
};
const has = (ev: SpinYambEvent[], type: SpinYambEvent['type']) => ev.find((e) => e.type === type) as any;
/** Postavi rolne ručno (kao da je ispalo baš to) poslije `roll`-te vrtnje. */
const rolled = (s: SpinYambState, reels: string[], roll = 1, at = 1000): SpinYambState => ({
  ...s,
  phase: 'rolled',
  reels,
  rollsThisTurn: roll,
  roundTimerStartMs: s.roundTimerStartMs ?? at,
  nowMs: Math.max(s.nowMs, at),
});
const YAMB = ['s1', 's1', 's1', 's1', 's1'];

test('tajmer kreće na prvu vrtnju (solo) i na početak runde (multiplayer)', () => {
  const s = start();
  assert.equal(s.roundTimerStartMs, null);
  const r = act(s, { type: 'spin', at: 2000 });
  assert.deepEqual(has(r.ev, 'timerStarted'), { type: 'timerStarted', deadlineMs: 32_000 });
  assert.equal(r.s.rollsThisTurn, 1);
  assert.ok(r.s.reels.every((x) => x !== null));
  assert.equal(start(MP).roundTimerStartMs, 0);
});

test('redoslijed: upis prije vrtnje se odbija, max 3 vrtnje', () => {
  let s = start();
  assert.equal(code(s, { type: 'pick', at: 1, comboId: 'chance' }), 'NOT_ROLLED');
  assert.equal(code(s, { type: 'toggleHold', at: 1, reel: 0 }), 'NOT_ROLLED');
  for (let i = 1; i <= 3; i++) s = act(s, { type: 'spin', at: i * 100 }).s;
  if (s.phase === 'rolled') {
    assert.equal(code(s, { type: 'spin', at: 500 }), 'NO_ROLLS_LEFT');
    assert.equal(code(s, { type: 'toggleHold', at: 500, reel: 0 }), 'NO_ROLLS_LEFT');
  }
});

test('zadržane rolne se ne vrte i ne troše svoj RNG tok', () => {
  let s = act(start(), { type: 'spin', at: 100 }).s;
  const before = [...s.reels];
  s = act(s, { type: 'toggleHold', at: 200, reel: 0 }).s;
  s = act(s, { type: 'toggleHold', at: 210, reel: 3 }).s;
  const r = act(s, { type: 'spin', at: 300 });
  assert.deepEqual(has(r.ev, 'spun').spunReels, [1, 2, 4]);
  assert.equal(r.s.reels[0], before[0]);
  assert.equal(r.s.reels[3], before[3]);
  assert.deepEqual(r.s.reelSpinCount, [1, 2, 2, 1, 2]);
  assert.equal(r.s.holdUsedThisTurn, true);
});

test('sve rolne zadržane: vrtnja se odbija', () => {
  let s = act(start(), { type: 'spin', at: 100 }).s;
  for (let i = 0; i < 5; i++) s = act(s, { type: 'toggleHold', at: 200, reel: i }).s;
  assert.equal(code(s, { type: 'spin', at: 300 }), 'ALL_HELD');
});

test('upis: umanjenje po vrtnji, iskorištena i neispunjena kombinacija', () => {
  const s = rolled(start(), YAMB, 2);
  const r = act(s, { type: 'pick', at: 1500, comboId: 'yamb' });
  assert.equal(has(r.ev, 'picked').pick.points, 175_000);
  assert.equal(r.s.phase, 'awaitingSpin');
  assert.equal(r.s.rollsThisTurn, 0);
  const again = rolled(r.s, YAMB, 1, 2000);
  assert.equal(code(again, { type: 'pick', at: 2000, comboId: 'yamb' }), 'COMBO_USED');
  assert.equal(code(again, { type: 'pick', at: 2000, comboId: 'straight' }), 'COMBO_NOT_MATCHED');
  assert.equal(code(again, { type: 'pick', at: 2000, comboId: 'nope' }), 'COMBO_UNKNOWN');
});

test('dostignut cilj: time bonus, kraj runde, pa sljedeća runda sa većim ciljem', () => {
  let s = rolled(start(), YAMB, 1, 1000); // tajmer od 1000 → rok 31000
  s = act(s, { type: 'pick', at: 5000, comboId: 'yamb' }).s; // 250k ≥ 200k
  // pick na 5000 → ostalo 26 punih sekundi
  assert.equal(s.phase, 'roundOver');
  assert.deepEqual(s.rounds[0]!.timeBonus, 26 * 10_000);
  assert.equal(s.totalScore, 250_000 + 260_000);
  assert.equal(code(s, { type: 'spin', at: 6000 }), 'ROUND_OVER');
  const n = act(s, { type: 'nextRound', at: 9000 });
  assert.deepEqual(has(n.ev, 'roundStarted'), { type: 'roundStarted', round: 2, goal: 250_000 });
  assert.equal(n.s.roundScore, 0);
  assert.deepEqual(n.s.usedCombos, []);
  assert.equal(code(n.s, { type: 'nextRound', at: 9100 }), 'ROUND_NOT_OVER');
});

test('isteklo vrijeme: runda gotova, igra ide dalje (failEndsGame = false)', () => {
  const s = act(start(), { type: 'spin', at: 1000 }).s;
  const r = act(s, { type: 'tick', at: 31_000 });
  assert.equal(r.s.phase, 'roundOver');
  assert.equal(r.s.rounds[0]!.endReason, 'timeUp');
  assert.equal(r.s.rounds[0]!.durationMs, 31_000);
  assert.equal(r.s.status, 'playing');
  // akcija poslije isteka se ne primjenjuje, samo zatvara rundu
  const r2 = act(s, { type: 'pick', at: 40_000, comboId: 'chance' });
  assert.equal(r2.s.roundScore, 0);
  assert.equal(r2.s.phase, 'roundOver');
});

test('failEndsGame = true: propuštena runda završava igru', () => {
  const rules = { ...R, rounds: { ...R.rounds, failEndsGame: true } };
  const s = act(start(rules), { type: 'spin', at: 1000 }).s;
  const r = act(s, { type: 'tick', at: 31_000 });
  assert.equal(r.s.status, 'ended');
  assert.equal(r.s.endReason, 'failedRound');
});

test('svih 5 ciljeva: bonus 500.000 i kraj igre', () => {
  let s = start();
  for (let round = 1; round <= 5; round++) {
    const t = round * 100_000;
    s = rolled(s, YAMB, 1, t);
    s = act(s, { type: 'pick', at: t, comboId: 'yamb' }).s; // 250k
    if (s.phase !== 'roundOver') {
      s = rolled(s, ['s2', 's2', 's2', 's2', 's1'], 1, t + 1);
      s = act(s, { type: 'pick', at: t + 1, comboId: 'poker' }).s; // +150k
    }
    if (s.phase !== 'roundOver') {
      s = rolled(s, ['s3', 's3', 's3', 's4', 's4'], 1, t + 2);
      s = act(s, { type: 'pick', at: t + 2, comboId: 'full_house' }).s; // +80k
    }
    if (s.phase !== 'roundOver') {
      s = rolled(s, ['s1', 's2', 's3', 's4', 's5'], 1, t + 3);
      s = act(s, { type: 'pick', at: t + 3, comboId: 'straight' }).s; // +60k
    }
    if (s.phase !== 'roundOver') {
      s = rolled(s, ['s5', 's5', 's5', 's1', 's2'], 1, t + 4);
      s = act(s, { type: 'pick', at: t + 4, comboId: 'three_s5' }).s; // +100k (runda 5: 640k ≥ 560k)
    }
    assert.equal(s.rounds[round - 1]!.goalReached, true, `runda ${round}`);
    if (round < 5) s = act(s, { type: 'nextRound', at: t + 50_000 }).s;
  }
  assert.equal(s.status, 'ended');
  assert.equal(s.endReason, 'completed');
  assert.equal(s.allGoalsBonus, 500_000);
  const res = SpinYambEngine.getResult(s)!;
  assert.equal(res.goalsReached, 5);
  assert.equal(res.bestPick!.comboId, 'yamb');
});

test('hold se zaključa poslije N poteza zaredom sa holdom', () => {
  const rules = { ...R, hold: { ...R.hold, lockAfterTurns: 2 } };
  let s = start(rules);
  for (let turn = 0; turn < 2; turn++) {
    const t = 1000 + turn * 1000;
    s = act(s, { type: 'spin', at: t }).s;
    s = act(s, { type: 'toggleHold', at: t + 10, reel: 0 }).s;
    s = act(s, { type: 'spin', at: t + 20 }).s;
    const r = act(s, { type: 'pick', at: t + 30, comboId: s.usedCombos.includes('chance') ? SpinYambEngine.getLegalActions(s).find((a) => a.type === 'pick')!.comboId! as string : 'chance' });
    s = r.s;
    if (turn === 1) assert.ok(has(r.ev, 'holdLocked'));
  }
  assert.equal(s.holdLocked, true);
  s = act(s, { type: 'spin', at: 5000 }).s;
  assert.equal(code(s, { type: 'toggleHold', at: 5010, reel: 0 }), 'HOLD_LOCKED');
});

test('isti seed + iste odluke = isti rezultat kod dva igrača (utrka)', () => {
  const play = () => {
    let s = start(MP, 'race-1');
    const actions: SpinYambAction[] = [
      { type: 'spin', at: 500 },
      { type: 'toggleHold', at: 600, reel: 2 },
      { type: 'spin', at: 900 },
    ];
    for (const a of actions) s = act(s, a).s;
    return s.reels;
  };
  assert.deepEqual(play(), play());
});

// ─────────── sinhronizovane runde ───────────

const player = (id: string, rounds: { score: number; timeBonus?: number; goal?: boolean; dur?: number }[], ready = false): RacePlayer => {
  const s = start(MP);
  const summaries = rounds.map((r, i) => ({
    round: i + 1, goal: 200_000, score: r.score, timeBonus: r.timeBonus ?? 0, goalReached: r.goal ?? false, endReason: 'timeUp' as const, picks: [], durationMs: r.dur ?? 30_000,
  }));
  return { playerId: id, connected: true, ready, state: { ...s, rounds: summaries, totalScore: summaries.reduce((a, r) => a + r.score + r.timeBonus, 0) } };
};

test('runda je gotova kad su je svi završili', () => {
  const a = player('a', [{ score: 1 }]);
  const b = player('b', []);
  assert.equal(isRoundFinishedForAll([a, b], 1), false);
  assert.equal(isRoundFinishedForAll([a, player('b', [{ score: 2 }])], 1), true);
});

test('start sljedeće runde: pauza ili ranije kad su svi spremni', () => {
  const ps = [player('a', [{ score: 1 }]), player('b', [{ score: 2 }])];
  assert.equal(nextRoundStartAt(MP, { allFinishedAtMs: 40_000, nowMs: 41_000, players: ps }), 40_000 + 10_000 + 3_000);
  const ready = ps.map((p) => ({ ...p, ready: true }));
  assert.equal(nextRoundStartAt(MP, { allFinishedAtMs: 40_000, nowMs: 41_000, players: ready }), 44_000);
});

test('tabela runde: bodovi + time bonus, pa cilj, pa brže; isti rezultat = isto mjesto', () => {
  const ps = [
    player('a', [{ score: 200_000, timeBonus: 50_000, goal: true, dur: 25_000 }]),
    player('b', [{ score: 250_000, goal: true, dur: 30_000 }]),
    player('c', [{ score: 250_000, goal: true, dur: 28_000 }]),
    player('d', [{ score: 100_000 }]),
  ];
  const t = roundStandings(MP, ps, 1);
  // a i c imaju po 250.000 i dostignut cilj, a je brži (25 s); b isto 250.000, ali najsporiji
  assert.deepEqual(t.map((x) => [x.playerId, x.place]), [['a', 1], ['c', 2], ['b', 3], ['d', 4]]);
  assert.deepEqual(t.map((x) => x.placementPoints), [6, 4, 3, 2]);
});

test('konačni poredak: po ukupnim bodovima ili po bodovima za plasman', () => {
  const ps = [
    player('a', [{ score: 500_000 }, { score: 10_000 }]),
    player('b', [{ score: 200_000 }, { score: 210_000 }]),
  ];
  assert.equal(raceRanking(MP, ps)[0]!.playerId, 'a');
  const byPlace = { ...MP, sync: { ...MP.sync, placementPointsEnabled: true } };
  // a: 6 + 4 = 10, b: 4 + 6 = 10 → izjednačeno, odlučuje ukupni zbir
  const r = raceRanking(byPlace, ps);
  assert.equal(r[0]!.playerId, 'a');
  assert.equal(r[0]!.totalPlacementPoints, 10);
});

test('boosteri (A10): +1 vrtnja u potezu, +vrijeme rundi, samo kad su uključeni, limit', () => {
  assert.equal(code(rolled(start(), YAMB), { type: 'useBooster', at: 1500, booster: 'undo' }), 'BOOSTER_DISABLED');
  let s = start(withBoosters(R));
  for (let i = 1; i <= 3; i++) s = act(s, { type: 'spin', at: i * 100 }).s;
  if (s.phase !== 'rolled') return;
  assert.equal(code(s, { type: 'spin', at: 500 }), 'NO_ROLLS_LEFT');
  const x = act(s, { type: 'useBooster', at: 500, booster: 'undo' });
  assert.equal(has(x.ev, 'extraRoll').maxRolls, 4);
  const sp = act(x.s, { type: 'spin', at: 600 });
  assert.equal(sp.s.rollsThisTurn, 4);
  assert.equal(code(sp.s, { type: 'useBooster', at: 700, booster: 'undo' }), 'BOOSTER_LIMIT');
  const before = sp.s.roundTimerStartMs! + R.timer.roundSec * 1000;
  const t = act(sp.s, { type: 'useBooster', at: 700, booster: 'addTime' });
  assert.equal(has(t.ev, 'timeAdded').deadlineMs, before + 15_000);
});

test('boss (A11): cilj runde važi tek uz obaveznu kombinaciju', () => {
  const rules: SpinYambRules = { ...R, rounds: { ...R.rounds, goalBase: 100_000 }, boss: { requiredCombo: 'chance' } };
  assert.ok(SpinYambRulesSchema.safeParse(rules).success);
  assert.equal(SpinYambRulesSchema.safeParse({ ...rules, boss: { requiredCombo: 'nema' } }).success, false);
  const a = act(rolled(start(rules), YAMB), { type: 'pick', at: 1500, comboId: 'yamb' });
  assert.equal(a.s.phase, 'awaitingSpin'); // bodova dosta, ali nema obavezne kombinacije
  const b = act(rolled(a.s, ['s1', 's2', 's3', 's4', 's5'], 1, 2000), { type: 'pick', at: 2000, comboId: 'chance' });
  assert.equal(b.s.phase, 'roundOver');
  assert.equal(b.s.rounds[0]!.goalReached, true);
});
