import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PEAKS_DEFAULT_RULES, compileLayout, type PeaksRules, type PeaksTileDraft } from '@peakspin/rules-schema';
import { PeaksEngine, makeCard, type CardId, type PeaksAction, type PeaksEvent, type PeaksState } from '@peakspin/engine-peaks';

// karte: rank 1..13, suit 0..3
const c = (rank: number, suit = 0): CardId => makeCard(rank, suit);

/** Mali sto: pločice zadane ručno, karte postavljene ručno (zaobilazi miješanje). */
function table(
  tiles: PeaksTileDraft[],
  cards: Record<string, CardId>,
  opts: { main: CardId[]; deck?: CardId[]; rules?: PeaksRules },
): PeaksState {
  const layout = compileLayout({ id: 'test', name: { bs: 't', en: 't' }, version: 1, pools: ['quick'], tags: [], tiles });
  const s = PeaksEngine.createGame({ rules: opts.rules ?? PEAKS_DEFAULT_RULES, seed: 'x', setup: { layout } });
  const st: PeaksState = { ...s, tiles: { ...s.tiles }, piles: { main: opts.main, second: null }, deck: opts.deck ?? [c(9, 3), c(9, 2)] };
  for (const [id, card] of Object.entries(cards)) st.tiles[id] = { ...st.tiles[id]!, card };
  const r = PeaksEngine.applyAction(st, { type: 'start', at: 0 });
  assert.ok(r.ok);
  return r.state;
}

function act(s: PeaksState, a: PeaksAction) {
  const r = PeaksEngine.applyAction(s, a);
  if (!r.ok) throw new Error(`odbijeno: ${r.error.code}`);
  return { s: r.state, ev: r.events };
}
const has = (ev: PeaksEvent[], type: PeaksEvent['type']) => ev.find((e) => e.type === type);
const tile = (id: string, x: number, y: number, z = 0, extra: Partial<PeaksTileDraft> = {}): PeaksTileDraft => ({ id, kind: 'card', x, y, z, ...extra });

test('ispravna karta: bodovi, streak, otkrivanje pokrivene', () => {
  // b leži preko a
  let s = table([tile('a', 0, 0, 0), tile('b', 0, 0.5, 1), tile('z', 5, 5)], { a: c(7), b: c(6), z: c(13, 1) }, { main: [c(5)] });
  const r = act(s, { type: 'playTile', at: 1000, tileId: 'b' });
  s = r.s;
  assert.deepEqual(has(r.ev, 'tilePlayed'), { type: 'tilePlayed', tileId: 'b', card: c(6), pile: 'main', streak: 1, multiplier: 1, points: 600 });
  assert.deepEqual(has(r.ev, 'tilesRevealed'), { type: 'tilesRevealed', tileIds: ['a'] });
  const r2 = act(s, { type: 'playTile', at: 2000, tileId: 'a' });
  assert.equal(r2.s.score, 600 + 700 * 2);
  assert.equal(r2.s.streak, 2);
});

test('pokrivena karta se odbija bez kazne, stanje se ne mijenja', () => {
  const s = table([tile('a', 0, 0, 0), tile('b', 0, 0.5, 1)], { a: c(6), b: c(10) }, { main: [c(5)] });
  const r = PeaksEngine.applyAction(s, { type: 'playTile', at: 10, tileId: 'a' });
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.error.code, 'TILE_COVERED');
  assert.equal(r.state, s);
});

test('pogrešan dodir: −1000, ne ispod 0, streak ostaje', () => {
  let s = table([tile('a', 0, 0), tile('b', 2, 0), tile('w', 4, 0)], { a: c(6), b: c(7), w: c(12) }, { main: [c(5)] });
  s = act(s, { type: 'playTile', at: 10, tileId: 'a' }).s; // 600
  s = act(s, { type: 'playTile', at: 20, tileId: 'b' }).s; // +1400 = 2000, streak 2
  const r = act(s, { type: 'playTile', at: 30, tileId: 'w' });
  assert.equal(r.s.score, 1000);
  assert.equal(r.s.streak, 2);
  assert.equal(r.s.wrongTaps, 1);
  const r2 = act(act(r.s, { type: 'playTile', at: 40, tileId: 'w' }).s, { type: 'playTile', at: 50, tileId: 'w' });
  assert.equal(r2.s.score, 0);
});

test('As se veže na K i na 2', () => {
  const s = table([tile('k', 0, 0), tile('x', 3, 0)], { k: c(13), x: c(2) }, { main: [c(1)] });
  const r = act(s, { type: 'playTile', at: 1, tileId: 'k' });
  assert.equal(has(r.ev, 'tilePlayed')?.type, 'tilePlayed');
});

/** pravila sa okidačem 5 (ovi testovi su pisani za stari zadani niz) */
const R5: PeaksRules = { ...PEAKS_DEFAULT_RULES, secondPile: { ...PEAKS_DEFAULT_RULES.secondPile, streakTrigger: 5 } };

test('streak 5 otvara drugo odlagalište, vučenje ga spaja i prekida streak', () => {
  const ids = ['t2', 't3', 't4', 't5', 't6', 'tq'];
  const tiles = ids.map((id, i) => tile(id, i * 2, 0));
  const cards = { t2: c(2), t3: c(3), t4: c(4), t5: c(5), t6: c(6), tq: c(12) };
  let s = table(tiles, cards, { main: [c(1)], deck: [c(9, 1), c(10, 1), c(11, 2)], rules: R5 });
  let ev: PeaksEvent[] = [];
  for (const [i, id] of ['t2', 't3', 't4', 't5', 't6'].entries()) ({ s, ev } = act(s, { type: 'playTile', at: (i + 1) * 100, tileId: id }));
  assert.deepEqual(has(ev, 'secondPileOpened'), { type: 'secondPileOpened', card: c(11, 2), deckLeft: 2 });
  assert.deepEqual(s.piles.second, [c(11, 2)]);
  // Q odgovara na J sa drugog odlagališta
  ({ s, ev } = act(s, { type: 'playTile', at: 700, tileId: 'tq' }));
  // sto je očišćen
  assert.equal(s.status, 'ended');
  assert.equal(s.endReason, 'cleared');
});

test('vučenje: drugo odlagalište se spaja, vučena karta je na vrhu, streak = 0', () => {
  const ids = ['t2', 't3', 't4', 't5', 't6', 'tz'];
  const tiles = ids.map((id, i) => tile(id, i * 2, 0));
  let s = table(tiles, { t2: c(2), t3: c(3), t4: c(4), t5: c(5), t6: c(6), tz: c(9, 2) }, { main: [c(1)], deck: [c(13, 1), c(10, 1), c(11, 2)], rules: R5 });
  for (const [i, id] of ['t2', 't3', 't4', 't5', 't6'].entries()) s = act(s, { type: 'playTile', at: (i + 1) * 100, tileId: id }).s;
  const r = act(s, { type: 'draw', at: 1000 });
  assert.equal(r.s.piles.second, null);
  assert.deepEqual(r.s.piles.main.slice(-2), [c(11, 2), c(10, 1)]);
  assert.equal(r.s.streak, 0);
  assert.deepEqual(has(r.ev, 'streakBroken'), { type: 'streakBroken', streak: 5 });
});

test('lanac i ključ: karta pod lancem se odbija dok se ne iskoristi ključ; ključ ne mijenja streak', () => {
  let s = table(
    [tile('k', 0, 0, 0, { kind: 'key' }), tile('a', 3, 0, 0, { lockedByKey: 'k' }), tile('b', 6, 0)],
    { a: c(6), b: c(4) },
    { main: [c(5)] },
  );
  s = act(s, { type: 'playTile', at: 5, tileId: 'b' }).s; // streak 1
  const r = PeaksEngine.applyAction(s, { type: 'playTile', at: 10, tileId: 'a' });
  assert.equal(!r.ok && r.error.code, 'TILE_CHAINED');
  const rk = act(s, { type: 'playTile', at: 20, tileId: 'k' });
  assert.deepEqual(has(rk.ev, 'keyUsed'), { type: 'keyUsed', tileId: 'k', unchained: ['a'] });
  assert.equal(rk.s.streak, 1);
  assert.equal(rk.s.score, 400);
  // a (6) ne odgovara na 4 → pogrešan dodir; ključ nije promijenio vrh odlagališta
  assert.ok(has(act(rk.s, { type: 'playTile', at: 30, tileId: 'a' }).ev, 'wrongTap'));
});

test('grupni lanac (A13.4): jedan ključ otključa cijelu grupu odjednom', () => {
  const group = ['g1', 'g2', 'g3', 'g4'];
  let s = table(
    [tile('k', 0, 0, 0, { kind: 'key' }), ...group.map((id, i) => tile(id, 2 + i * 2, 0, 0, { lockedByKey: 'k' })), tile('b', 12, 0)],
    { g1: c(6), g2: c(7), g3: c(8), g4: c(9), b: c(4) },
    { main: [c(5)] },
  );
  for (const id of group) assert.equal(PeaksEngine.applyAction(s, { type: 'playTile', at: 5, tileId: id }).ok, false, `${id} je pod lancem`);
  const rk = act(s, { type: 'playTile', at: 10, tileId: 'k' });
  assert.deepEqual(has(rk.ev, 'keyUsed'), { type: 'keyUsed', tileId: 'k', unchained: group });
  s = rk.s;
  for (const [i, id] of group.entries()) s = act(s, { type: 'playTile', at: 20 + i * 10, tileId: id }).s;
  assert.equal(s.streak, 4, '5 → 6 → 7 → 8 → 9');
});

test('očišćen sto: bonus za vrijeme (500/s) i špil (1000/karta)', () => {
  const s = table([tile('a', 0, 0)], { a: c(6) }, { main: [c(5)], deck: [c(9), c(10), c(11)] });
  const r = act(s, { type: 'playTile', at: 100_500, tileId: 'a' });
  // ostalo 19 punih sekundi, 3 karte u špilu
  assert.deepEqual(has(r.ev, 'bonusApplied'), { type: 'bonusApplied', time: 19 * 500, deck: 3000 });
  const res = PeaksEngine.getResult(r.s)!;
  assert.equal(res.score, 600 + 9500 + 3000);
  assert.equal(res.cleared, true);
  assert.equal(res.timeLeftMs, 19_500);
});

test('isteklo vrijeme: tick završava partiju bez bonusa', () => {
  const s = table([tile('a', 0, 0), tile('b', 3, 0)], { a: c(6), b: c(10) }, { main: [c(5)] });
  const r = act(s, { type: 'tick', at: 120_000 });
  assert.equal(r.s.endReason, 'timeUp');
  assert.equal(r.s.score, 0);
  // potez poslije isteka se ne primjenjuje
  const r2 = act(s, { type: 'playTile', at: 125_000, tileId: 'a' });
  assert.equal(r2.s.endReason, 'timeUp');
  assert.equal(r2.s.tiles['a']!.removed, false);
});

test('nema poteza: prazan špil i ništa ne odgovara', () => {
  const s = table([tile('a', 0, 0), tile('b', 3, 0)], { a: c(6), b: c(10) }, { main: [c(5)], deck: [c(12)] });
  const r1 = act(s, { type: 'playTile', at: 10, tileId: 'a' }); // 6 na 5
  assert.equal(r1.s.status, 'playing');
  const r2 = act(r1.s, { type: 'draw', at: 20 }); // Q, a b = 10 ne odgovara
  assert.equal(r2.s.endReason, 'noMoves');
});

test('vrijeme ne smije ići unazad', () => {
  const s = table([tile('a', 0, 0)], { a: c(10) }, { main: [c(5)] });
  const s2 = act(s, { type: 'tick', at: 500 }).s;
  const r = PeaksEngine.applyAction(s2, { type: 'draw', at: 400 });
  assert.equal(!r.ok && r.error.code, 'TIME_ORDER');
});

test('pomagala: isključena po defaultu; undo i addTime kad su uključena', () => {
  const tiles = [tile('a', 0, 0), tile('b', 3, 0)];
  const s = table(tiles, { a: c(6), b: c(10) }, { main: [c(5)] });
  const r = PeaksEngine.applyAction(s, { type: 'useBooster', at: 1, booster: 'undo' });
  assert.equal(!r.ok && r.error.code, 'BOOSTER_DISABLED');

  const rules = { ...PEAKS_DEFAULT_RULES, boosters: { ...PEAKS_DEFAULT_RULES.boosters, enabled: true } };
  let t = table(tiles, { a: c(6), b: c(10) }, { main: [c(5)], rules });
  t = act(t, { type: 'playTile', at: 10, tileId: 'a' }).s;
  const u = act(t, { type: 'useBooster', at: 20, booster: 'undo' });
  assert.equal(u.s.tiles['a']!.removed, false);
  assert.equal(u.s.score, 0);
  assert.deepEqual(u.s.piles.main, [c(5)]);
  const again = PeaksEngine.applyAction(u.s, { type: 'useBooster', at: 30, booster: 'undo' });
  assert.equal(!again.ok && again.error.code, 'BOOSTER_LIMIT');
  const at = act(u.s, { type: 'useBooster', at: 40, booster: 'addTime' });
  assert.equal(at.s.timeLimitMs, 135_000);
  const w = act(at.s, { type: 'useBooster', at: 50, booster: 'wildToPile' });
  assert.ok(has(act(w.s, { type: 'playTile', at: 60, tileId: 'b' }).ev, 'tilePlayed'), '10 ide na džoker');
});

test('odustajanje i kraj utrke', () => {
  const s = table([tile('a', 0, 0)], { a: c(10) }, { main: [c(5)] });
  assert.equal(act(s, { type: 'forfeit', at: 5 }).s.endReason, 'forfeit');
  assert.equal(act(s, { type: 'raceEnd', at: 5 }).s.endReason, 'raceEnded');
});

test('boss lavina (A11): poslije N s bez poteza karta iz špila ide sama; isto sa i bez tick akcija', () => {
  const rules: PeaksRules = { ...PEAKS_DEFAULT_RULES, boss: { avalancheSec: 10, fog: false } };
  const tiles = [tile('a', 0, 0), tile('b', 3, 0)];
  const s = table(tiles, { a: c(6), b: c(12) }, { main: [c(1)], deck: [c(9, 3), c(9, 2), c(3, 1)], rules });
  // 25 s bez poteza: lavine u 10 s i 20 s, pa tek onda dodir na a (6 ne ide na 9 → pogrešan dodir)
  const r = act(s, { type: 'tick', at: 25_000 });
  const av = r.ev.filter((e) => e.type === 'avalanche');
  assert.equal(av.length, 2);
  assert.deepEqual(av.map((e) => (e.type === 'avalanche' ? e.at : 0)), [10_000, 20_000]);
  assert.deepEqual(r.s.piles.main, [c(1), c(3, 1), c(9, 2)]);
  assert.equal(r.s.moves, 0);
  // bez ticka: ista lavina stigne uz sljedeću akciju
  const direct = act(s, { type: 'playTile', at: 25_000, tileId: 'a' });
  const viaTick = act(r.s, { type: 'playTile', at: 25_000, tileId: 'a' });
  assert.deepEqual(direct.s.piles, viaTick.s.piles);
  assert.equal(direct.s.score, viaTick.s.score);
  // potez pomjera lavinu
  const m = act(s, { type: 'draw', at: 8_000 });
  assert.equal(act(m.s, { type: 'tick', at: 17_000 }).ev.some((e) => e.type === 'avalanche'), false);
  assert.equal(act(m.s, { type: 'tick', at: 18_000 }).ev.some((e) => e.type === 'avalanche'), true);
  // bez boss pravila nema lavine
  const off = table(tiles, { a: c(6), b: c(12) }, { main: [c(1)] });
  assert.equal(act(off, { type: 'tick', at: 60_000 }).ev.length, 0);
});
