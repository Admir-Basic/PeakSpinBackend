import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRng } from '@peakspin/rng';
import { PEAKS_DEFAULT_RULES, PeaksLayoutSchema } from '@peakspin/rules-schema';
import { PeaksEngine, cardLabel, isAdjacent, isTileFree, makeCard, matchingPile, pointsForCard, shouldOpenSecondPile } from '@peakspin/engine-peaks';

const layout = (n: number) =>
  PeaksLayoutSchema.parse(JSON.parse(readFileSync(new URL(`../../docs/examples/layouts/proto-${n}.json`, import.meta.url), 'utf8')));

test('rng je deterministički i tokovi su nezavisni', () => {
  const a = createRng('abc', 'x').shuffle([1, 2, 3, 4, 5, 6, 7, 8]);
  const b = createRng('abc', 'x').shuffle([1, 2, 3, 4, 5, 6, 7, 8]);
  const c = createRng('abc', 'y').shuffle([1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
});

test('susjedstvo karata, sa i bez A–K', () => {
  const A = makeCard(1, 0), K = makeCard(13, 2), two = makeCard(2, 3), Q = makeCard(12, 1);
  assert.ok(isAdjacent(A, two, true));
  assert.ok(isAdjacent(A, K, true));
  assert.ok(!isAdjacent(A, K, false));
  assert.ok(isAdjacent(K, Q, false));
  assert.ok(!isAdjacent(two, Q, true));
  assert.equal(cardLabel(K), 'K♦');
});

test('bodovi: vrijednost × streak, množilac staje na 10', () => {
  const K = makeCard(13, 0);
  assert.deepEqual(pointsForCard(PEAKS_DEFAULT_RULES, K, 4), { multiplier: 4, points: 5600 });
  assert.deepEqual(pointsForCard(PEAKS_DEFAULT_RULES, K, 14), { multiplier: 10, points: 14000 });
  const noCap = { ...PEAKS_DEFAULT_RULES, scoring: { ...PEAKS_DEFAULT_RULES.scoring, streakCapEnabled: false } };
  assert.equal(pointsForCard(noCap, K, 14).points, 19600);
});

test('dijeljenje: sve karte jedinstvene, isti seed = isti raspored', () => {
  for (const n of [1, 2, 3]) {
    const s1 = PeaksEngine.createGame({ rules: PEAKS_DEFAULT_RULES, seed: 'seed-1', setup: { layout: layout(n) } });
    const s2 = PeaksEngine.createGame({ rules: PEAKS_DEFAULT_RULES, seed: 'seed-1', setup: { layout: layout(n) } });
    assert.deepEqual(s1, s2);
    const all = [...Object.values(s1.tiles).map((t) => t.card).filter((c) => c !== null), ...s1.deck, ...s1.piles.main];
    assert.equal(all.length, 52);
    assert.equal(new Set(all).size, 52);
  }
});

test('karta pod lancem i ključ (nivo 3 sa ključem, kakav je bio do v3)', () => {
  // proto-3 od v3 nema lanca (ključ se uči u 2. poglavlju kampanje), pa se ključ ovdje vrati
  const l3 = layout(3);
  const keyed = PeaksLayoutSchema.parse({
    ...l3,
    tiles: l3.tiles.map((t) => (t.id === 't32' ? { ...t, kind: 'key' } : t.id === 't44' ? { ...t, lockedByKey: 't32' } : t)),
  });
  const s = PeaksEngine.createGame({ rules: PEAKS_DEFAULT_RULES, seed: 'k', setup: { layout: keyed } });
  assert.equal(s.tiles['t44']!.chained, true);
  assert.equal(s.tiles['t32']!.card, null);
  const plain = PeaksEngine.createGame({ rules: PEAKS_DEFAULT_RULES, seed: 'k', setup: { layout: l3 } });
  assert.ok(Object.values(plain.tiles).every((t) => !t.chained && t.card !== null));
});

test('slobodne pločice i legalni potezi na početku', () => {
  const s = PeaksEngine.createGame({ rules: PEAKS_DEFAULT_RULES, seed: 's', setup: { layout: layout(1) } });
  const playing = { ...s, status: 'playing' as const };
  const free = s.layout.tiles.filter((t) => isTileFree(s, t.id));
  assert.ok(free.length > 0 && free.length < s.layout.tiles.length);
  const legal = PeaksEngine.getLegalActions(playing);
  assert.ok(legal.some((a) => a.type === 'draw'));
  for (const a of legal) if (a.type === 'playTile') assert.ok(matchingPile(playing, s.tiles[a.tileId]!.card!));
});

test('drugo odlagalište: otvara se na streaku 3 (zadano od 2026-12-17) ako je zatvoreno', () => {
  const s = PeaksEngine.createGame({ rules: PEAKS_DEFAULT_RULES, seed: 's', setup: { layout: layout(1) } });
  assert.equal(PEAKS_DEFAULT_RULES.secondPile.streakTrigger, 3);
  assert.equal(shouldOpenSecondPile({ ...s, streak: 3 }), true);
  assert.equal(shouldOpenSecondPile({ ...s, streak: 2 }), false);
  assert.equal(shouldOpenSecondPile({ ...s, streak: 3, piles: { main: s.piles.main, second: [1] } }), false);
  const once = { ...PEAKS_DEFAULT_RULES, secondPile: { ...PEAKS_DEFAULT_RULES.secondPile, repeat: false } };
  assert.equal(shouldOpenSecondPile({ ...s, rules: once, streak: 3, secondPileOpenings: 1 }), false);
  const five = { ...PEAKS_DEFAULT_RULES, secondPile: { ...PEAKS_DEFAULT_RULES.secondPile, streakTrigger: 5 } };
  assert.equal(shouldOpenSecondPile({ ...s, rules: five, streak: 3 }), false);
  assert.equal(shouldOpenSecondPile({ ...s, rules: five, streak: 5 }), true);
});
