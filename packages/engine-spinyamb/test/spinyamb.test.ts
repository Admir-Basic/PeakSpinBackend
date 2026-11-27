import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SPINYAMB_DEFAULT_RULES as R, type Combination } from '@peakspin/rules-schema';
import { SpinYambEngine, matchesCombination, pickPoints, reelOutcome, holdCheck } from '@peakspin/engine-spinyamb';

const combo = (id: string): Combination => R.combinations.find((c) => c.id === id)!;
const match = (id: string, reels: string[], rules = R) => matchesCombination(rules, reels, combo(id));
const withWild = { ...R, reels: { ...R.reels, wild: { ...R.reels.wild, enabled: true } } };

test('kombinacije bez wild simbola', () => {
  assert.ok(match('three_s1', ['s1', 's1', 's1', 's2', 's3']));
  assert.ok(!match('three_s1', ['s1', 's1', 's2', 's2', 's3']));
  assert.ok(match('pair', ['s1', 's1', 's2', 's3', 's4']));
  assert.ok(match('full_house', ['s1', 's1', 's1', 's2', 's2']));
  assert.ok(!match('full_house', ['s1', 's1', 's1', 's1', 's1']), '5 istih nije ful');
  assert.ok(!match('full_house', ['s1', 's1', 's1', 's2', 's3']));
  assert.ok(match('straight', ['s1', 's2', 's3', 's4', 's5']));
  assert.ok(!match('straight', ['s1', 's2', 's3', 's4', 's4']));
  assert.ok(match('poker', ['s2', 's2', 's2', 's2', 's1']));
  assert.ok(match('yamb', ['s6', 's6', 's6', 's6', 's6']));
  assert.ok(match('chance', ['s1', 's2', 's3', 's4', 's5']));
});

test('wild zamjenjuje bilo koji simbol (eventi)', () => {
  assert.ok(match('yamb', ['s3', 's3', 'wild', 's3', 'wild'], withWild));
  assert.ok(match('full_house', ['s1', 's1', 'wild', 's2', 's2'], withWild));
  assert.ok(match('straight', ['s1', 'wild', 's3', 's4', 's5'], withWild));
  assert.ok(match('three_s4', ['s4', 'wild', 'wild', 's1', 's2'], withWild));
});

test('umanjenje po vrtnji 0 / 30 / 50 %', () => {
  assert.equal(pickPoints(R, combo('yamb'), 1).points, 250_000);
  assert.equal(pickPoints(R, combo('yamb'), 2).points, 175_000);
  assert.equal(pickPoints(R, combo('yamb'), 3).points, 125_000);
});

test('isti seed + isti tok = isti ishod; tokovi se razlikuju', () => {
  const seq = (key: string) => Array.from({ length: 20 }, (_, k) => reelOutcome(R, 'm1', key, 0, k));
  assert.deepEqual(seq('shared'), seq('shared'));
  assert.notDeepEqual(seq('stream-a'), seq('stream-b'));
});

test('simboli su približno uniformni', () => {
  const counts: Record<string, number> = {};
  const n = 60_000;
  for (let k = 0; k < n; k++) {
    const v = reelOutcome(R, 'dist', 'shared', k % 5, Math.floor(k / 5));
    counts[v] = (counts[v] ?? 0) + 1;
  }
  for (const s of R.reels.symbols) assert.ok(Math.abs(counts[s.id]! / n - 1 / 6) < 0.01, `${s.id}: ${counts[s.id]}`);
});

test('hold ograničenja', () => {
  const s = SpinYambEngine.createGame({ rules: R, seed: 'h', setup: { streamKey: 'shared' } });
  assert.equal(holdCheck(s, 0), null);
  assert.equal(holdCheck(s, 9), 'BAD_REEL');
  assert.equal(holdCheck({ ...s, holdLocked: true }, 0), 'HOLD_LOCKED');
  const max2 = { ...R, hold: { ...R.hold, maxHeldReels: 2 } };
  assert.equal(holdCheck({ ...s, rules: max2, held: [true, true, false, false, false] }, 2), 'HOLD_LIMIT');
  assert.equal(holdCheck({ ...s, rules: { ...R, hold: { ...R.hold, enabled: false } } }, 0), 'HOLD_DISABLED');
});
