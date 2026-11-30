import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PEAKS_DEFAULT_RULES, compileLayout, type PeaksRules, type PeaksTileDraft, type PeaksVariant } from '@peakspin/rules-schema';
import { PeaksEngine, makeCard, peaksLegalActions, type CardId, type PeaksAction, type PeaksEvent, type PeaksState } from '@peakspin/engine-peaks';

// Prepreke i specijalne karte (PLAN A1.11): led, bomba, lokot boje, zlatna, sat, džoker na stolu.

const c = (rank: number, suit = 0): CardId => makeCard(rank, suit); // suit 0 = ♠ (crna), 1 = ♥ (crvena)
const tile = (id: string, x: number, y: number, z = 0, extra: Partial<PeaksTileDraft> = {}): PeaksTileDraft => ({ id, kind: 'card', x, y, z, ...extra });

function table(
  variant: PeaksVariant,
  tiles: PeaksTileDraft[],
  cards: Record<string, CardId>,
  opts: { main: CardId[]; deck?: CardId[]; rules?: PeaksRules },
): PeaksState {
  const layout = compileLayout({ id: 'test', variant, name: { bs: 't', en: 't' }, version: 1, pools: ['quick'], tiles });
  const s = PeaksEngine.createGame({ rules: opts.rules ?? PEAKS_DEFAULT_RULES, seed: 'x', setup: { layout } });
  const st: PeaksState = { ...s, tiles: { ...s.tiles }, piles: { main: opts.main, second: null }, deck: opts.deck ?? [c(9, 3), c(9, 2), c(10, 3), c(10, 2)] };
  for (const [id, card] of Object.entries(cards)) st.tiles[id] = { ...st.tiles[id]!, card };
  const r = PeaksEngine.applyAction(st, { type: 'start', at: 0 });
  assert.ok(r.ok);
  return r.state;
}

/** akcija bez `at` (test sam broji vrijeme) */
type Act = PeaksAction extends infer A ? (A extends PeaksAction ? Omit<A, 'at'> : never) : never;

let clock = 0;
function act(s: PeaksState, a: Act) {
  const r = PeaksEngine.applyAction(s, { at: (clock += 10), ...a } as PeaksAction);
  if (!r.ok) throw new Error(`odbijeno: ${r.error.code}`);
  return { s: r.state, ev: r.events };
}
const reject = (s: PeaksState, a: Act) => {
  const r = PeaksEngine.applyAction(s, { at: (clock += 10), ...a } as PeaksAction);
  assert.equal(r.ok, false);
  return !r.ok ? r.error.code : '';
};
const has = <T extends PeaksEvent['type']>(ev: PeaksEvent[], type: T) => ev.find((e): e is Extract<PeaksEvent, { type: T }> => e.type === type);

// ─────────────────────────── Led ───────────────────────────

test('led: zaleđena karta se odbija, a svaka karta sa stola skine sloj', () => {
  const tiles = [tile('i', 0, 0, 0, { ice: 2 }), tile('a', 2, 0), tile('b', 4, 0)];
  let s = table('tripeaks', tiles, { i: c(4), a: c(6), b: c(5) }, { main: [c(7)] });
  assert.equal(reject(s, { type: 'playTile', tileId: 'i' }), 'TILE_FROZEN');
  let r = act(s, { type: 'playTile', tileId: 'a' });
  assert.deepEqual(has(r.ev, 'iceCracked')?.tiles, { i: 1 });
  // vučenje ne topi led
  r = act(r.s, { type: 'draw' });
  assert.equal(r.s.tiles.i!.ice, 1);
  assert.equal(has(r.ev, 'iceCracked'), undefined);
  s = { ...r.s, piles: { main: [c(6)], second: null } };
  r = act(s, { type: 'playTile', tileId: 'b' });
  assert.equal(r.s.tiles.i!.ice, 0);
  assert.ok(has(act(r.s, { type: 'playTile', tileId: 'i' }).ev, 'tilePlayed'));
});

test('led: pokrivena karta ne puca; tek kad je bila slobodna prije poteza', () => {
  const tiles = [tile('i', 0, 0, 0, { ice: 1 }), tile('a', 0, 0.5, 1), tile('b', 3, 0)];
  const s = table('tripeaks', tiles, { i: c(2), a: c(6), b: c(5) }, { main: [c(7)] });
  let r = act(s, { type: 'playTile', tileId: 'a' });
  assert.ok(has(r.ev, 'tilesRevealed'));
  assert.equal(r.s.tiles.i!.ice, 1);
  r = act(r.s, { type: 'playTile', tileId: 'b' });
  assert.equal(r.s.tiles.i!.ice, 0);
});

test('led: legalne akcije ne nude zaleđenu kartu', () => {
  const s = table('tripeaks', [tile('i', 0, 0, 0, { ice: 1 }), tile('a', 2, 0)], { i: c(6), a: c(2) }, { main: [c(7)] });
  const ids = peaksLegalActions(s).flatMap((a) => (a.type === 'playTile' ? [a.tileId] : []));
  assert.deepEqual(ids, []);
});

// ─────────────────────────── Bomba ───────────────────────────

test('bomba: slobodna odbrojava svaki potez i na nuli eksplodira (kazna, prekid streaka)', () => {
  const tiles = [tile('x', 0, 0, 0, { bomb: 3 }), tile('a', 2, 0), tile('b', 4, 0)];
  let s = table('tripeaks', tiles, { x: c(12), a: c(6), b: c(5) }, { main: [c(7)] });
  let r = act(s, { type: 'playTile', tileId: 'a' });
  assert.deepEqual(has(r.ev, 'bombsTicked')?.tiles, { x: 2 });
  r = act(r.s, { type: 'playTile', tileId: 'b' });
  assert.equal(r.s.streak, 2);
  const before = r.s.score;
  r = act(r.s, { type: 'draw' });
  const boom = has(r.ev, 'bombExploded');
  assert.equal(boom?.penalty, 3000);
  assert.equal(r.s.score, Math.max(0, before - 3000));
  assert.equal(r.s.tiles.x!.bomb, 0);
  assert.equal(r.s.status, 'playing');
  // poslije eksplozije je obična karta
  s = { ...r.s, piles: { main: [c(13)], second: null } };
  assert.ok(has(act(s, { type: 'playTile', tileId: 'x' }).ev, 'tilePlayed'));
});

test('bomba: bombEndsGame završava partiju (reason exploded)', () => {
  const rules: PeaksRules = { ...PEAKS_DEFAULT_RULES, obstacles: { ...PEAKS_DEFAULT_RULES.obstacles, bombEndsGame: true } };
  let s = table('tripeaks', [tile('x', 0, 0, 0, { bomb: 3 }), tile('a', 2, 0)], { x: c(12), a: c(2) }, { main: [c(7)], rules });
  for (let i = 0; i < 2; i++) s = act(s, { type: 'draw' }).s;
  const r = act(s, { type: 'draw' });
  assert.equal(r.s.status, 'ended');
  assert.equal(r.s.endReason, 'exploded');
  assert.equal(has(r.ev, 'ended')?.result.endReason, 'exploded');
});

test('bomba: odigrana bomba je razoružana; pokrivena ne broji', () => {
  const tiles = [tile('x', 0, 0, 0, { bomb: 3 }), tile('a', 0, 0.5, 1), tile('b', 3, 0)];
  const s = table('tripeaks', tiles, { x: c(4), a: c(6), b: c(5) }, { main: [c(7)] });
  let r = act(s, { type: 'playTile', tileId: 'a' });
  assert.equal(r.s.tiles.x!.bomb, 3);
  r = act(r.s, { type: 'playTile', tileId: 'x' }); // 6 → 5? ne: odlagalište je 6, x = 4 nije susjedna
  assert.ok(has(r.ev, 'wrongTap'));
  r = act(r.s, { type: 'playTile', tileId: 'b' }); // 5 na 6
  assert.equal(r.s.tiles.x!.bomb, 2);
  r = act(r.s, { type: 'playTile', tileId: 'x' }); // 4 na 5
  assert.ok(has(r.ev, 'tilePlayed'));
  assert.equal(has(r.ev, 'bombExploded'), undefined);
});

// ─────────────────────────── Lokot boje ───────────────────────────

test('lokot boje: otključava se kad se sa stola odigra dovoljno karata te boje (i dok je pokrivena)', () => {
  const tiles = [tile('l', 0, 0, 0, { suitLock: { color: 'red', count: 2 } }), tile('a', 2, 0), tile('b', 4, 0), tile('d', 6, 0)];
  const s = table('tripeaks', tiles, { l: c(2, 1), a: c(6, 0), b: c(5, 1), d: c(4, 2) }, { main: [c(7)] });
  assert.equal(reject(s, { type: 'playTile', tileId: 'l' }), 'TILE_LOCKED');
  let r = act(s, { type: 'playTile', tileId: 'a' }); // crna: ne broji
  assert.equal(r.s.tiles.l!.lockLeft, 2);
  r = act(r.s, { type: 'playTile', tileId: 'b' }); // ♥
  assert.deepEqual(has(r.ev, 'locksProgressed')?.tiles, { l: 1 });
  r = act(r.s, { type: 'playTile', tileId: 'd' }); // ♦
  assert.equal(r.s.tiles.l!.lockLeft, 0);
  const s2 = { ...r.s, piles: { main: [c(3)], second: null } };
  assert.ok(has(act(s2, { type: 'playTile', tileId: 'l' }).ev, 'tilePlayed'));
});

test('lokot boje: Piramida broji obje karte para', () => {
  const tiles = [tile('l', 0, 0, 0, { suitLock: { color: 'black', count: 2 } }), tile('a', 2, 0), tile('b', 4, 0)];
  const s = table('pyramid', tiles, { l: c(13, 0), a: c(6, 0), b: c(7, 3) }, { main: [c(1, 1)] });
  const r = act(s, { type: 'playPair', tileIds: ['a', 'b'] });
  assert.equal(r.s.tiles.l!.lockLeft, 0);
});

// ─────────────────────────── Zlatna, sat ───────────────────────────

test('zlatna karta daje bodove, sat dodaje vrijeme (undo ga vraća)', () => {
  const rules: PeaksRules = { ...PEAKS_DEFAULT_RULES, boosters: { ...PEAKS_DEFAULT_RULES.boosters, enabled: true, maxPerMatch: { ...PEAKS_DEFAULT_RULES.boosters.maxPerMatch, undo: 1 } } };
  const s = table('tripeaks', [tile('g', 0, 0, 0, { gold: true }), tile('t', 2, 0, 0, { clock: true }), tile('z', 4, 0)], { g: c(6), t: c(5), z: c(12) }, { main: [c(7)], rules });
  let r = act(s, { type: 'playTile', tileId: 'g' });
  assert.equal(has(r.ev, 'goldCollected')?.points, 2000);
  const limit = r.s.timeLimitMs;
  r = act(r.s, { type: 'playTile', tileId: 't' });
  assert.equal(r.s.timeLimitMs, limit + 10_000);
  assert.equal(has(r.ev, 'timeAdded')?.addedMs, 10_000);
  r = act(r.s, { type: 'useBooster', booster: 'undo' });
  assert.equal(r.s.timeLimitMs, limit);
  assert.equal(r.s.tiles.t!.removed, false);
});

// ─────────────────────────── Džoker na stolu ───────────────────────────

test('džoker na stolu: TriPeaks ga stavlja na odlagalište (bilo koja karta odgovara), broji se u streak', () => {
  const tiles = [tile('w', 0, 0, 0, { kind: 'wild' }), tile('a', 2, 0)];
  const s = table('tripeaks', tiles, { a: c(11) }, { main: [c(3)] });
  let r = act(s, { type: 'playTile', tileId: 'w' });
  assert.equal(has(r.ev, 'wildPlayed')?.streak, 1);
  assert.equal(r.s.wildTop, true);
  r = act(r.s, { type: 'playTile', tileId: 'a' });
  assert.ok(has(r.ev, 'tilePlayed'));
  assert.equal(r.s.streak, 2);
  assert.equal(r.s.status, 'ended');
});

test('džoker na stolu: Piramida ga uklanja samog; ne ide u par', () => {
  const tiles = [tile('w', 0, 0, 0, { kind: 'wild' }), tile('a', 2, 0)];
  const s = table('pyramid', tiles, { a: c(6) }, { main: [c(3)] });
  assert.equal(reject(s, { type: 'playPair', tileIds: ['w', 'a'] }), 'NOT_A_CARD');
  const r = act(s, { type: 'playTile', tileId: 'w' });
  assert.equal(r.s.tiles.w!.removed, true);
  assert.equal(r.s.wildTop, false);
});

// ─────────────────────────── Raspored ───────────────────────────

test('raspored: najviše jedna prepreka i jedan bonus, samo na karti; Mahjong ih nema', () => {
  const base = { id: 't', name: { bs: 't', en: 't' }, version: 1, pools: ['quick' as const] };
  assert.throws(() => compileLayout({ ...base, tiles: [tile('a', 0, 0, 0, { ice: 1, bomb: 5 })] }), /jedna prepreka/);
  assert.throws(() => compileLayout({ ...base, tiles: [tile('a', 0, 0, 0, { gold: true, clock: true })] }), /jedan bonus/);
  assert.throws(() => compileLayout({ ...base, tiles: [tile('w', 0, 0, 0, { kind: 'wild', ice: 1 })] }), /samo na kartu/);
  assert.ok(compileLayout({ ...base, tiles: [tile('a', 0, 0, 0, { ice: 2, gold: true })] }));
  // Mahjong: led, bomba, zlatna i sat mogu (2026-11-30), lokot boje i lanac ne
  const mj = compileLayout({ ...base, variant: 'mahjong', tiles: [tile('a', 0, 0, 0, { ice: 1 }), tile('b', 2, 0, 0, { gold: true })] });
  assert.doesNotThrow(() => PeaksEngine.createGame({ rules: PEAKS_DEFAULT_RULES, seed: 'x', setup: { layout: mj } }));
  const mjLock = compileLayout({ ...base, variant: 'mahjong', tiles: [tile('a', 0, 0, 0, { suitLock: { color: 'red', count: 2 } }), tile('b', 2, 0)] });
  assert.throws(() => PeaksEngine.createGame({ rules: PEAKS_DEFAULT_RULES, seed: 'x', setup: { layout: mjLock } }), /Mahjong nema/);
});

test('deterministički: isti potezi daju isto stanje i sa preprekama', () => {
  const tiles = [tile('i', 0, 0, 0, { ice: 1 }), tile('x', 2, 0, 0, { bomb: 4 }), tile('l', 4, 0, 0, { suitLock: { color: 'red', count: 1 } }), tile('a', 6, 0, 0, { gold: true }), tile('w', 8, 0, 0, { kind: 'wild' })];
  const layout = compileLayout({ id: 'd', name: { bs: 'd', en: 'd' }, version: 1, pools: ['quick'], tiles });
  const run = () => {
    let s = PeaksEngine.createGame({ rules: PEAKS_DEFAULT_RULES, seed: 'det', setup: { layout } });
    let at = 0;
    s = PeaksEngine.applyAction(s, { type: 'start', at: 0 }).state;
    for (let i = 0; i < 40 && s.status === 'playing'; i++) {
      const a = peaksLegalActions(s)[0];
      if (!a) break;
      s = PeaksEngine.applyAction(s, { ...a, at: (at += 100) } as PeaksAction).state;
    }
    return s;
  };
  assert.deepEqual(run(), run());
});
