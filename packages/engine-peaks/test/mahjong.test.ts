import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PEAKS_DEFAULT_RULES, compileLayout, standardTiles, validateLayoutForRules, type PeaksLayout, type PeaksRules, type PeaksTileDraft } from '@peakspin/rules-schema';
import {
  PeaksEngine,
  dealMahjong,
  isTileFree,
  mahjongFace,
  mahjongMatch,
  mahjongPairs,
  type PeaksAction,
  type PeaksEvent,
  type PeaksState,
} from '@peakspin/engine-peaks';

const tile = (id: string, x: number, y: number, z = 0): PeaksTileDraft => ({ id, kind: 'card', x, y, z });
const mk = (tiles: PeaksTileDraft[]): PeaksLayout => compileLayout({ id: 'mj', variant: 'mahjong', name: { bs: 'm', en: 'm' }, version: 1, pools: ['quick'], tiles });
const tower = mk(standardTiles('mahjong'));

/** Mali sto sa ručno postavljenim pločicama. */
function table(tiles: PeaksTileDraft[], faces: Record<string, number>, rules: PeaksRules = PEAKS_DEFAULT_RULES): PeaksState {
  const s = PeaksEngine.createGame({ rules, seed: 'x', setup: { layout: mk(tiles) } });
  const st: PeaksState = { ...s, tiles: { ...s.tiles } };
  for (const [id, face] of Object.entries(faces)) st.tiles[id] = { ...st.tiles[id]!, card: face };
  const r = PeaksEngine.applyAction(st, { type: 'start', at: 0 });
  assert.ok(r.ok);
  return r.state;
}
function act(s: PeaksState, a: PeaksAction) {
  const r = PeaksEngine.applyAction(s, a);
  if (!r.ok) throw new Error(`odbijeno: ${r.error.code}`);
  return { s: r.state, ev: r.events };
}
const reject = (s: PeaksState, a: PeaksAction) => {
  const r = PeaksEngine.applyAction(s, a);
  assert.equal(r.ok, false);
  return !r.ok ? r.error.code : '';
};
const has = <T extends PeaksEvent['type']>(ev: PeaksEvent[], type: T) => ev.find((e): e is Extract<PeaksEvent, { type: T }> => e.type === type);

/** Rješavač (DFS sa pamćenjem): može li se sto očistiti do kraja. */
function solvable(s: PeaksState, seen = new Set<string>()): boolean {
  if (s.status === 'ended') return s.endReason === 'cleared';
  const key = Object.entries(s.tiles)
    .filter(([, t]) => !t.removed)
    .map(([id]) => id)
    .join(',');
  if (seen.has(key)) return false;
  seen.add(key);
  for (const pair of mahjongPairs(s)) {
    const r = PeaksEngine.applyAction(s, { type: 'playPair', at: s.nowMs, tileIds: pair });
    if (r.ok && solvable(r.state, seen)) return true;
  }
  return false;
}

test('mahjong: standardni Toranj ima 72 pločice i prolazi provjere', () => {
  assert.equal(tower.tiles.length, 72);
  assert.deepEqual(validateLayoutForRules(tower, 1), []);
  assert.match(validateLayoutForRules(mk([tile('a', 0, 0), tile('b', 1, 0), tile('c', 2, 0)]), 1).join(), /paran/);
  assert.match(validateLayoutForRules(mk([tile('a', 0, 0), tile('b', 0.5, 0)]), 1).join(), /preklapaju/);
});

test('mahjong: pločice, slaganje (cvijeće sa cvijećem) i posebne pločice', () => {
  assert.deepEqual(mahjongFace(0), { suit: 'dots', n: 1 });
  assert.deepEqual(mahjongFace(26), { suit: 'chars', n: 9 });
  assert.deepEqual(mahjongFace(31), { suit: 'dragon', n: 1 });
  assert.deepEqual(mahjongFace(41), { suit: 'season', n: 4 });
  assert.ok(mahjongMatch(5, 5));
  assert.ok(!mahjongMatch(5, 6));
  assert.ok(mahjongMatch(34, 37));
  assert.ok(mahjongMatch(38, 40));
  assert.ok(!mahjongMatch(37, 38));
});

test('mahjong: dijeljenje je determinističko, daje parove i uvijek je rješivo', () => {
  const a = dealMahjong(tower, 'seed-1');
  assert.deepEqual(a, dealMahjong(tower, 'seed-1'));
  assert.notDeepEqual(a, dealMahjong(tower, 'seed-2'));
  const counts = new Map<number, number>();
  for (const f of Object.values(a)) {
    const cls = f >= 38 ? 38 : f >= 34 ? 34 : f;
    counts.set(cls, (counts.get(cls) ?? 0) + 1);
  }
  for (const [cls, n] of counts) assert.equal(n % 2, 0, `klasa ${cls}`);
  for (const seed of ['s1', 's2', 's3', 's4', 's5']) {
    const s = act(PeaksEngine.createGame({ rules: PEAKS_DEFAULT_RULES, seed, setup: { layout: tower } }), { type: 'start', at: 0 }).s;
    assert.ok(solvable(s), `seed ${seed}`);
  }
});

test('mahjong: slobodna pločica = ništa preko nje i slobodna lijeva ili desna strana', () => {
  const s = table([tile('a', 0, 0), tile('b', 1, 0), tile('c', 2, 0), tile('t', 1, 0, 1)], { a: 1, b: 1, c: 2, t: 2 });
  assert.ok(isTileFree(s, 'a'));
  assert.ok(!isTileFree(s, 'b')); // pokrivena i blokirana sa obje strane
  assert.ok(isTileFree(s, 'c'));
  assert.ok(isTileFree(s, 't'));
  assert.equal(reject(s, { type: 'playPair', at: 10, tileIds: ['a', 'b'] }), 'TILE_COVERED');
  assert.equal(reject(s, { type: 'playTile', at: 10, tileId: 'a' }), 'WRONG_VARIANT');
  assert.equal(reject(s, { type: 'draw', at: 10 }), 'DECK_EMPTY');
});

test('mahjong: par uklanja pločice i otkriva nove, pogrešan par je kazna', () => {
  const s = table([tile('a', 0, 0), tile('b', 1, 0), tile('c', 2, 0), tile('t', 1, 0, 1)], { a: 1, b: 1, c: 2, t: 2 });
  const wrong = act(s, { type: 'playPair', at: 100, tileIds: ['a', 'c'] });
  assert.equal(has(wrong.ev, 'wrongTap')?.penalty, PEAKS_DEFAULT_RULES.play.wrongTapPenalty);
  const r = act(s, { type: 'playPair', at: 100, tileIds: ['c', 't'] });
  const pair = has(r.ev, 'pairRemoved')!;
  assert.deepEqual(pair.tileIds, ['c', 't']);
  assert.equal(pair.points, 1000);
  assert.deepEqual(has(r.ev, 'tilesRevealed')?.tileIds, ['b']);
  const end = act(r.s, { type: 'playPair', at: 200, tileIds: ['a', 'b'] });
  assert.equal(end.s.endReason, 'cleared');
  assert.ok(end.s.bonus.time > 0);
});

test('mahjong: streak raste samo u vremenskom prozoru; zmajevi, cvijeće i godišnja doba nose više', () => {
  const tiles = [tile('a', 0, 0), tile('b', 2, 0), tile('c', 4, 0), tile('d', 6, 0), tile('e', 8, 0), tile('f', 10, 0)];
  let s = table(tiles, { a: 3, b: 3, c: 31, d: 31, e: 34, f: 36 });
  s = act(s, { type: 'playPair', at: 1000, tileIds: ['a', 'b'] }).s;
  const second = act(s, { type: 'playPair', at: 5000, tileIds: ['c', 'd'] });
  assert.equal(has(second.ev, 'pairRemoved')!.streak, 2);
  assert.equal(has(second.ev, 'pairRemoved')!.points, 2000 * 2);
  const late = act(second.s, { type: 'playPair', at: 5000 + 6001, tileIds: ['e', 'f'] });
  assert.ok(has(late.ev, 'streakBroken'));
  assert.equal(has(late.ev, 'pairRemoved')!.streak, 1);
});

test('mahjong: miješanje čuva pločice, ima kaznu i limit; bez para i miješanja je kraj', () => {
  // a i b su jedna na drugoj (isti simbol, ali b je pokrivena): nema para
  const tiles = [tile('a', 0, 0), tile('b', 0, 0, 1), tile('c', 3, 0), tile('d', 5, 0)];
  const rules: PeaksRules = { ...PEAKS_DEFAULT_RULES, mahjong: { ...PEAKS_DEFAULT_RULES.mahjong, shuffles: 1 } };
  let s = table(tiles, { a: 7, b: 9, c: 9, d: 7 }, rules);
  s = act(s, { type: 'playPair', at: 10, tileIds: ['b', 'c'] }).s;
  assert.equal(s.score, 1000);
  const sh = act(s, { type: 'shuffle', at: 500 });
  const ev = has(sh.ev, 'tilesShuffled')!;
  assert.deepEqual(Object.values(ev.faces).sort(), [7, 7]);
  assert.equal(ev.shufflesLeft, 0);
  assert.equal(sh.s.score, 0);
  assert.equal(reject(sh.s, { type: 'shuffle', at: 600 }), 'NO_SHUFFLE');
  // undo vraća stanje prije miješanja
  const withUndo: PeaksRules = { ...rules, boosters: { ...rules.boosters, enabled: true } };
  const u = act({ ...sh.s, rules: withUndo }, { type: 'useBooster', at: 700, booster: 'undo' });
  assert.equal(u.s.shufflesUsed, 0);
  assert.equal(u.s.score, 1000);

  // bez para i bez miješanja: kraj
  const stuck = table([tile('a', 0, 0), tile('b', 0, 0, 1)], { a: 4, b: 4 }, { ...PEAKS_DEFAULT_RULES, mahjong: { ...PEAKS_DEFAULT_RULES.mahjong, shuffles: 0 } });
  assert.equal(stuck.status, 'ended');
  assert.equal(stuck.endReason, 'noMoves');
});

test('mahjong: vrijeme iz mahjong.limitSec, legalne akcije su parovi i miješanje', () => {
  const s = act(PeaksEngine.createGame({ rules: PEAKS_DEFAULT_RULES, seed: 'v', setup: { layout: tower } }), { type: 'start', at: 0 }).s;
  assert.equal(s.timeLimitMs, PEAKS_DEFAULT_RULES.mahjong.limitSec * 1000);
  const legal = PeaksEngine.getLegalActions(s);
  assert.ok(legal.some((a) => a.type === 'playPair'));
  assert.ok(legal.some((a) => a.type === 'shuffle'));
  assert.ok(legal.every((a) => a.type === 'playPair' || a.type === 'shuffle'));
});

test('mahjong pairTimeBonusSec: svaki par dodaje sekunde (u clockMs, undo ih vraća)', () => {
  const rules: PeaksRules = {
    ...PEAKS_DEFAULT_RULES,
    mahjong: { ...PEAKS_DEFAULT_RULES.mahjong, pairTimeBonusSec: 3 },
    boosters: { ...PEAKS_DEFAULT_RULES.boosters, enabled: true, maxPerMatch: { ...PEAKS_DEFAULT_RULES.boosters.maxPerMatch, undo: 1 } },
  };
  const s = table([tile('a', 0, 0), tile('b', 4, 0), tile('c', 8, 0), tile('d', 12, 0)], { a: 0, b: 0, c: 5, d: 5 }, rules);
  const before = s.timeLimitMs;
  const r = act(s, { type: 'playPair', at: 100, tileIds: ['a', 'b'] });
  assert.equal(r.s.timeLimitMs, before + 3000);
  const u = act(r.s, { type: 'useBooster', at: 200, booster: 'undo' });
  assert.equal(u.s.timeLimitMs, before);
});

test('Mahjong sa ledom: zaleđen par se ne spaja; kad nijedan par nije slobodan, led popusti sam (partija ne staje)', () => {
  // dvije pločice istog lica, obje pod ledom: bez popuštanja partija bi odmah stala (nema poteza)
  const tiles: PeaksTileDraft[] = [{ ...tile('a', 0, 0), ice: 1 }, { ...tile('b', 3, 0), ice: 1 }];
  const s = table(tiles, { a: 5, b: 5 });
  assert.equal(s.status, 'playing', 'led je popustio na startu');
  assert.equal(s.tiles.a!.ice, 0);
  assert.equal(mahjongPairs(s).length, 1);
  const { s: s2 } = act(s, { type: 'playPair', at: 1000, tileIds: ['a', 'b'] });
  assert.equal(s2.status, 'ended');
  assert.equal(s2.endReason, 'cleared');

  // slobodan par bez leda postoji: led se ne dira dok ga potez ne otopi, a zaleđena pločica se odbija
  const t2: PeaksTileDraft[] = [tile('c', 0, 0), tile('d', 3, 0), { ...tile('e', 6, 0), ice: 2 }, tile('f', 9, 0)];
  const s3 = table(t2, { c: 7, d: 7, e: 9, f: 9 });
  assert.equal(s3.tiles.e!.ice, 2);
  assert.equal(reject(s3, { type: 'playPair', at: 500, tileIds: ['e', 'f'] }), 'TILE_FROZEN');
  // par c–d otopi sloj; onda nema slobodnog para (e je još pod ledom), pa led sam popusti
  const { s: s4, ev } = act(s3, { type: 'playPair', at: 1000, tileIds: ['c', 'd'] });
  assert.equal(s4.status, 'playing');
  assert.equal(s4.tiles.e!.ice, 0);
  assert.ok(has(ev, 'iceCracked'));
});
