import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fiveBotAction, type FiveBotLevel } from '@peakspin/bots';
import { FIVE_DEFAULT_RULES, FIVE_SOLO_RULES, FiveRulesSchema, fiveCampaignScore, fivePoints, type FiveRules } from '@peakspin/rules-schema';
import { FiveEngine, ROCK, type FiveAction, type FiveState } from '../src/index';

function start(rules: FiveRules = FIVE_SOLO_RULES, players = 2): FiveState {
  const s = FiveEngine.createGame({ rules, seed: 't', setup: { colors: [0, 1, 2, 3].slice(0, players) } });
  const r = FiveEngine.applyAction(s, { type: 'start', at: 0 });
  assert.ok(r.ok);
  return r.state;
}

function play(s: FiveState, a: FiveAction): FiveState {
  const r = FiveEngine.applyAction(s, a);
  assert.ok(r.ok, r.ok ? '' : r.error.code);
  return r.state;
}

/** relativno na sredinu */
function at(s: FiveState, seat: number, dx: number, dy: number, t = 1): FiveState {
  const c = (s.size - 1) / 2;
  return play(s, { type: 'place', at: t, seat, x: c + dx, y: c + dy });
}

test('pravila: default prolazi šemu', () => {
  assert.doesNotThrow(() => FiveRulesSchema.parse(FIVE_DEFAULT_RULES));
});

test('dva igrača: pet u nizu pobjeđuje, četiri ne', () => {
  let s = start();
  assert.equal(s.lineLength, 5);
  for (let k = 0; k < 4; k++) {
    s = at(s, 0, k - 2, 0);
    s = at(s, 1, k - 2, 3);
  }
  assert.equal(s.status, 'playing');
  const r = FiveEngine.applyAction(s, { type: 'place', at: 2, seat: 0, x: (s.size - 1) / 2 + 2, y: (s.size - 1) / 2 });
  assert.ok(r.ok);
  assert.equal(r.state.status, 'ended');
  assert.equal(r.state.winner, 0);
  assert.equal(r.state.line.length, 5);
  assert.ok(r.events.some((e) => e.type === 'won'));
  const res = FiveEngine.getResult(r.state)!;
  assert.deepEqual(res.places, [1, 2]);
  assert.equal(res.draw, false);
});

test('tri igrača: četiri u nizu (ukoso) pobjeđuje; poredak ostalih po najdužem nizu', () => {
  let s = start(FIVE_SOLO_RULES, 3);
  assert.equal(s.lineLength, 4);
  s = at(s, 0, 0, 0);
  s = at(s, 1, 3, -3);
  s = at(s, 2, -3, 3);
  s = at(s, 0, 1, 1);
  s = at(s, 1, 3, -2);
  s = at(s, 2, -4, 3);
  s = at(s, 0, 2, 2);
  s = at(s, 1, 3, -1);
  s = at(s, 2, 4, 4);
  assert.equal(s.status, 'playing');
  s = at(s, 0, -1, -1);
  assert.equal(s.status, 'ended');
  const res = FiveEngine.getResult(s)!;
  assert.deepEqual(res.places, [1, 2, 3]); // ljubičasti ima tri, žuti dva
});

test('odbija: zauzeto, nije tvoj potez, van table; tabla raste uz rub', () => {
  let s = start();
  const c = (s.size - 1) / 2;
  assert.deepEqual(s.bounds, { x0: c - 4, y0: c - 4, x1: c + 4, y1: c + 4 });
  assert.equal(FiveEngine.applyAction(s, { type: 'place', at: 1, seat: 1, x: c, y: c }).ok, false);
  assert.equal(FiveEngine.applyAction(s, { type: 'place', at: 1, seat: 0, x: c + 5, y: c }).ok, false);
  const r = FiveEngine.applyAction(s, { type: 'place', at: 1, seat: 0, x: c + 4, y: c });
  assert.ok(r.ok);
  assert.ok(r.events.some((e) => e.type === 'grew'));
  s = r.state;
  assert.equal(s.bounds.x1, c + 6);
  const taken = FiveEngine.applyAction(s, { type: 'place', at: 2, seat: 1, x: c + 4, y: c });
  assert.equal(taken.ok, false);
  // najveća tabla: ne raste preko ruba
  s = at(s, 1, 6, 0);
  s = at(s, 0, 8, 0);
  s = at(s, 1, 9, 0);
  assert.equal(s.bounds.x1, s.size - 1);
});

test('neriješeno poslije najviše poteza; bodovi rang liste', () => {
  let s = start({ ...FIVE_SOLO_RULES, end: { maxMoves: 20 } });
  // šahovnica 4 × 5 bez niza od pet
  let seat = 0;
  for (let y = -2; y <= 1; y++)
    for (let x = -2; x <= 2; x++) {
      if (s.status !== 'playing') break;
      s = play(s, { type: 'place', at: 1, seat: s.current, x: (s.size - 1) / 2 + x, y: (s.size - 1) / 2 + y });
      seat++;
    }
  assert.equal(s.status, 'ended');
  assert.equal(s.endReason, 'draw');
  const res = FiveEngine.getResult(s)!;
  assert.equal(res.draw, true);
  assert.equal(fivePoints(res.places, ['human', 'hard'], 0, true), 7);
  assert.equal(fivePoints([1, 2], ['human', 'medium'], 0, false), 10);
  assert.equal(fivePoints([2, 1], ['human', 'medium'], 0, false), 0);
});

test('kampanja: kamen, zvijezda, pijesak, početni kamenčići, boss igra dvaput', () => {
  const rules: FiveRules = {
    ...FIVE_SOLO_RULES,
    obstacles: { stones: [{ x: 1, y: 0 }], stars: [{ x: 0, y: 1 }], sand: [{ x: -1, y: 0, until: 4 }], preset: [{ x: 3, y: 3, seat: 1 }] },
    boss: { doubleEvery: 2 },
  };
  let s = start(rules);
  const c = (s.size - 1) / 2;
  assert.equal(s.cells[c * s.size + c + 1], ROCK);
  assert.equal(s.cells[(c + 3) * s.size + c + 3], 1);
  assert.equal(FiveEngine.applyAction(s, { type: 'place', at: 1, seat: 0, x: c + 1, y: c }).ok, false); // kamen
  assert.equal(FiveEngine.applyAction(s, { type: 'place', at: 1, seat: 0, x: c - 1, y: c }).ok, false); // pijesak do 4. poteza
  const r = FiveEngine.applyAction(s, { type: 'place', at: 1, seat: 0, x: c, y: c + 1 });
  assert.ok(r.ok && r.events.some((e) => e.type === 'star'));
  s = r.state;
  assert.equal(s.stats[0]!.stars, 1);
  s = at(s, 1, -3, -3); // prvi potez bota
  assert.equal(s.current, 0);
  // 3. kamenčić u partiji: pijesak se smije zauzeti tek od 4.
  assert.equal(FiveEngine.applyAction(s, { type: 'place', at: 2, seat: 0, x: c - 1, y: c }).ok, false);
  s = at(s, 0, 0, -2, 2);
  // drugi potez bota je dupli (svaki 2.)
  const d = FiveEngine.applyAction(s, { type: 'place', at: 3, seat: 1, x: c - 3, y: c - 2 });
  assert.ok(d.ok && d.events.some((e) => e.type === 'double'));
  s = d.state;
  assert.equal(s.current, 1);
  s = at(s, 1, -3, -1, 3);
  assert.equal(s.current, 0);
  s = at(s, 0, -1, 0, 4); // sad pijesak može
  assert.equal(s.cells[c * s.size + c - 1], 0);
});

test('sat poteza preskače, odustajanje završava partiju', () => {
  let s = start(FIVE_DEFAULT_RULES);
  s = play(s, { type: 'timeout', at: 10_000, seat: 0 });
  assert.equal(s.current, 1);
  assert.equal(s.stats[0]!.timeouts, 1);
  s = play(s, { type: 'resign', at: 11_000, seat: 1 });
  assert.equal(s.status, 'ended');
  assert.equal(s.winner, 0);
  assert.deepEqual(FiveEngine.getResult(s)!.places, [1, 2]);
});

function botGame(levels: FiveBotLevel[], seed: string, rules: FiveRules = FIVE_SOLO_RULES): FiveState {
  let s = FiveEngine.createGame({ rules, seed, setup: { colors: [0, 1, 2, 3].slice(0, levels.length) } });
  s = play(s, { type: 'start', at: 0 });
  let t = 0;
  while (s.status === 'playing') {
    t += 500;
    s = play(s, fiveBotAction(s, levels[s.current]!, t, `${seed}/bot`));
    assert.ok(t < 1_000_000);
  }
  return s;
}

test('botovi završe partiju; isti seed = ista partija; težak bot dobija lakog', () => {
  const a = botGame(['medium', 'medium'], 'x1');
  const b = botGame(['medium', 'medium'], 'x1');
  assert.deepEqual(a.cells, b.cells);
  let hardWins = 0;
  for (let i = 0; i < 6; i++) {
    const s = botGame(i % 2 ? ['hard', 'easy'] : ['easy', 'hard'], `h${i}`);
    const hard = i % 2 ? 0 : 1;
    if (s.winner === hard) hardWins++;
  }
  assert.ok(hardWins >= 5, `težak bot dobio ${hardWins} od 6`);
  const four = botGame(['medium', 'easy', 'hard', 'medium'], 'q4');
  assert.equal(four.lineLength, 4);
  assert.equal(four.status, 'ended');
});

test('bodovi kampanje', () => {
  assert.equal(fiveCampaignScore({ places: [1, 2], draw: false, moves: [10, 10], stars: [2, 0], longest: [5, 3] }), 500 + 300 + 100 + 50);
  assert.equal(fiveCampaignScore({ places: [2, 1], draw: false, moves: [10, 10], stars: [0, 0], longest: [3, 5] }), 30);
});
