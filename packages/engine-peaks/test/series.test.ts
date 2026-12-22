import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seriesLayout } from '@peakspin/engine-peaks';
import { competitionSettings, seriesSeed, validateLayoutStructure, type SeriesKeys } from '@peakspin/rules-schema';

const keysOf = (l: ReturnType<typeof seriesLayout>) => l.tiles.filter((t) => t.kind === 'key').length;
const locksOf = (l: ReturnType<typeof seriesLayout>) => l.tiles.filter((t) => t.lockedByKey).length;

test('serija: prva partija bez prepreka, ključevi od druge, izabrani broj u zadnjoj (Admir 2026-12-19)', () => {
  for (const variant of ['tripeaks', 'golf', 'pyramid'] as const)
    for (const keys of [1, 2, 3] as const)
      for (const of of [3, 5, 10])
        for (let s = 0; s < 6; s++) {
          const counts = Array.from({ length: of }, (_, index) => {
            const l = seriesLayout({ variant, seed: `k${s}`, index, of, obstacles: ['keys', 'ice'], keys });
            assert.deepEqual(validateLayoutStructure(l.tiles), []);
            if (index === 0) assert.ok(l.tiles.every((t) => t.kind === 'card' && !t.ice && !t.lockedByKey), 'prva partija bez prepreka');
            return keysOf(l);
          });
          assert.equal(counts[0], 0);
          // led je lakši pa dolazi prvi; ključ kad dođe, ostaje i raste
          assert.ok(counts.every((n) => n <= keys), `${variant} ${keys} ${of}: ${counts}`);
          assert.equal(counts[of - 1], keys);
          for (let i = 2; i < of; i++) assert.ok(counts[i]! >= counts[i - 1]!, `ključeva ne smije biti manje: ${counts}`);
          const only = Array.from({ length: of }, (_, index) => keysOf(seriesLayout({ variant, seed: `k${s}`, index, of, obstacles: ['keys'], keys })));
          assert.ok(only.slice(1).every((n) => n >= 1), `samo ključ: od druge partije ${only}`);
        }
});

test('serija: nasumičan broj ključeva je od 1 do 3, isti za isti seed', () => {
  const seen = new Set<number>();
  for (let s = 0; s < 40; s++) {
    const o = { variant: 'tripeaks' as const, seed: `r${s}`, index: 4, of: 5, obstacles: ['keys' as const], keys: 'random' as SeriesKeys };
    const n = keysOf(seriesLayout(o));
    assert.ok(n >= 1 && n <= 3);
    assert.equal(keysOf(seriesLayout(o)), n);
    seen.add(n);
  }
  assert.deepEqual([...seen].sort(), [1, 2, 3]);
});

test('serija: katanaca je sve više (1 po ključu na početku, do 3 u zadnjoj)', () => {
  const first = seriesLayout({ variant: 'tripeaks', seed: 'l', index: 1, of: 10, obstacles: ['keys'], keys: 1 });
  const last = seriesLayout({ variant: 'tripeaks', seed: 'l', index: 9, of: 10, obstacles: ['keys'], keys: 1 });
  assert.equal(locksOf(first), 1);
  assert.ok(locksOf(last) >= 2);
});

test('takmičenje: jedina prepreka je katanac sa jednim ključem; 1–2 nikad, 3–6 nasumično, od 7. uvijek (Admir 2026-12-22)', () => {
  const RUNS = 60;
  for (const variant of ['tripeaks', 'golf', 'pyramid'] as const) {
    const { games: of, obstacles, keys, keyFrom } = competitionSettings(variant).series!;
    const withKey = Array.from({ length: of }, () => 0);
    for (let s = 0; s < RUNS; s++)
      for (let index = 0; index < of; index++) {
        const l = seriesLayout({ variant, seed: seriesSeed(`c${s}`, index), index, of, obstacles, keys, keyFrom });
        assert.deepEqual(validateLayoutStructure(l.tiles), []);
        assert.ok(l.tiles.every((t) => (t.kind === 'card' || t.kind === 'key') && !t.ice && !t.bomb && !t.suitLock && !t.gold && !t.clock), 'samo katanac');
        assert.ok(keysOf(l) <= 1);
        assert.equal(locksOf(l) > 0, keysOf(l) === 1);
        withKey[index]! += keysOf(l);
      }
    assert.deepEqual(withKey.slice(0, 2), [0, 0]);
    for (const n of withKey.slice(2, 6)) assert.ok(n > RUNS * 0.25 && n < RUNS * 0.75, `${variant}: ${withKey}`);
    assert.deepEqual(withKey.slice(6), [RUNS, RUNS, RUNS, RUNS], `${variant}: ${withKey}`);
  }
});
