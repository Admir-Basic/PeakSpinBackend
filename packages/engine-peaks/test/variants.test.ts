import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PEAKS_DEFAULT_RULES, compileLayout, type PeaksRules, type PeaksTileDraft, type PeaksVariant } from '@peakspin/rules-schema';
import { PeaksEngine, makeCard, type CardId, type PeaksAction, type PeaksEvent, type PeaksState } from '@peakspin/engine-peaks';

const c = (rank: number, suit = 0): CardId => makeCard(rank, suit);
const tile = (id: string, x: number, y: number, z = 0, extra: Partial<PeaksTileDraft> = {}): PeaksTileDraft => ({ id, kind: 'card', x, y, z, ...extra });

/** Mali sto zadanog načina, karte postavljene ručno (zaobilazi miješanje). */
function table(
  variant: PeaksVariant,
  tiles: PeaksTileDraft[],
  cards: Record<string, CardId>,
  opts: { main: CardId[]; deck?: CardId[]; rules?: PeaksRules },
): PeaksState {
  const layout = compileLayout({ id: 'test', variant, name: { bs: 't', en: 't' }, version: 1, pools: ['quick'], tiles });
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
const reject = (s: PeaksState, a: PeaksAction) => {
  const r = PeaksEngine.applyAction(s, a);
  assert.equal(r.ok, false);
  return !r.ok ? r.error.code : '';
};
const has = <T extends PeaksEvent['type']>(ev: PeaksEvent[], type: T) => ev.find((e): e is Extract<PeaksEvent, { type: T }> => e.type === type);

// ─────────────────────────── Golf ───────────────────────────

test('golf: As se ne veže sa K (golf.aceWraps = false), TriPeaks da', () => {
  const tiles = [tile('a', 0, 0), tile('z', 4, 0)];
  const cards = { a: c(1), z: c(7, 1) };
  const golf = table('golf', tiles, cards, { main: [c(13)] });
  assert.equal(has(act(golf, { type: 'playTile', at: 10, tileId: 'a' }).ev, 'wrongTap')?.penalty, 1000);
  const tri = table('tripeaks', tiles, cards, { main: [c(13)] });
  assert.ok(has(act(tri, { type: 'playTile', at: 10, tileId: 'a' }).ev, 'tilePlayed'));
});

test('golf: drugo odlagalište se ne otvara (golf.secondPile = false)', () => {
  const tiles = [1, 2, 3, 4, 5, 6].map((i) => tile(`t${i}`, i * 2, 0));
  const cards = Object.fromEntries([2, 3, 4, 5, 6, 7].map((r, i) => [`t${i + 1}`, c(r)]));
  let s = table('golf', tiles, cards, { main: [c(1)], deck: [c(10), c(11), c(12)] });
  for (let i = 1; i <= 5; i++) s = act(s, { type: 'playTile', at: i * 10, tileId: `t${i}` }).s;
  assert.equal(s.streak, 5);
  assert.equal(s.piles.second, null);
  const withSecond = { ...PEAKS_DEFAULT_RULES, golf: { aceWraps: false, secondPile: true } };
  let s2 = table('golf', tiles, cards, { main: [c(1)], deck: [c(10), c(11), c(12)], rules: withSecond });
  for (let i = 1; i <= 5; i++) s2 = act(s2, { type: 'playTile', at: i * 10, tileId: `t${i}` }).s;
  assert.notEqual(s2.piles.second, null);
});

test('golf: kolona, donja karta oslobađa onu iznad', () => {
  const s = table('golf', [tile('top', 0, 0, 0), tile('mid', 0, 0.5, 1), tile('bot', 0, 1, 2)], { top: c(4), mid: c(5), bot: c(6) }, { main: [c(7)] });
  assert.equal(reject(s, { type: 'playTile', at: 10, tileId: 'mid' }), 'TILE_COVERED');
  const r = act(s, { type: 'playTile', at: 10, tileId: 'bot' });
  assert.deepEqual(has(r.ev, 'tilesRevealed')?.tileIds, ['mid']);
});

// ─────────────────────────── Piramida ───────────────────────────

/** Mala piramida: vrh p0 pokrivaju p1 i p2. */
const mini = [tile('p0', 0.5, 0, 0), tile('p1', 0, 0.5, 1), tile('p2', 1, 0.5, 1)];

test('piramida: par sa stola (zbir 13) uklanja obje, bodovi obje karte × streak, otkriva vrh', () => {
  const s = table('pyramid', mini, { p0: c(13), p1: c(6), p2: c(7) }, { main: [c(2)] });
  const r = act(s, { type: 'playPair', at: 100, tileIds: ['p1', 'p2'] });
  const e = has(r.ev, 'pairRemoved')!;
  assert.deepEqual(e.tileIds, ['p1', 'p2']);
  assert.equal(e.fromPile, null);
  assert.equal(e.points, 600 + 700);
  assert.equal(r.s.streak, 1);
  assert.deepEqual(has(r.ev, 'tilesRevealed')?.tileIds, ['p0']);
  // K se uklanja sam, kao 2. u nizu
  const r2 = act(r.s, { type: 'playTile', at: 200, tileId: 'p0' });
  assert.equal(has(r2.ev, 'pairRemoved')!.points, 1400 * 2);
  assert.equal(r2.s.status, 'ended');
  assert.equal(r2.s.endReason, 'cleared');
});

test('piramida: par sa odlagalištem; pogrešan par je kazna, pokrivena karta odbijena', () => {
  const s = table('pyramid', mini, { p0: c(5), p1: c(9), p2: c(3) }, { main: [c(2), c(4)] });
  // 9 + 4 (vrh odlagališta) = 13
  const r = act(s, { type: 'playTile', at: 10, tileId: 'p1' });
  assert.equal(has(r.ev, 'pairRemoved')!.fromPile, c(4));
  assert.deepEqual(r.s.piles.main, [c(2)]);
  // 3 + 2 ≠ 13
  const w = act(r.s, { type: 'playTile', at: 20, tileId: 'p2' });
  assert.equal(has(w.ev, 'wrongTap')?.tileId, 'p2');
  assert.equal(w.s.wrongTaps, 1);
  assert.equal(reject(w.s, { type: 'playTile', at: 30, tileId: 'p0' }), 'TILE_COVERED');
  assert.equal(reject(w.s, { type: 'playPair', at: 30, tileIds: ['p2', 'p2'] }), 'SAME_TILE');
});

test('piramida: pogrešan par sa stola = kazna, bez pairWithPile nema para sa odlagalištem', () => {
  const s = table('pyramid', mini, { p0: c(5), p1: c(9), p2: c(3) }, { main: [c(4)] });
  const w = act(s, { type: 'playPair', at: 10, tileIds: ['p1', 'p2'] });
  assert.equal(has(w.ev, 'wrongTap')?.tileId, 'p2');
  const rules = { ...PEAKS_DEFAULT_RULES, pyramid: { ...PEAKS_DEFAULT_RULES.pyramid, pairWithPile: false } };
  const s2 = table('pyramid', mini, { p0: c(5), p1: c(9), p2: c(3) }, { main: [c(4)], rules });
  assert.ok(has(act(s2, { type: 'playTile', at: 10, tileId: 'p1' }).ev, 'wrongTap'));
});

test('piramida: K sa odlagališta, ponovno dijeljenje u istom redoslijedu, kraj bez poteza', () => {
  let s = table('pyramid', mini, { p0: c(5), p1: c(2), p2: c(3) }, { main: [c(6), c(13)], deck: [c(10, 1)] });
  assert.equal(reject(s, { type: 'redeal', at: 5 }), 'NO_REDEAL'); // špil nije prazan
  s = act(s, { type: 'playPile', at: 10 }).s;
  assert.deepEqual(s.piles.main, [c(6)]);
  assert.equal(reject(s, { type: 'playPile', at: 20 }), 'PILE_NOT_PLAYABLE');
  s = act(s, { type: 'draw', at: 30 }).s; // 10 na odlagalište, 10 + 3 = 13
  assert.deepEqual(s.piles.main, [c(6), c(10, 1)]);
  assert.equal(s.deck.length, 0);
  // poteza ima (10 + 3), pa partija traje; redeal je dozvoljen
  const r = act(s, { type: 'redeal', at: 40 });
  assert.deepEqual(r.s.deck, [c(10, 1), c(6)]);
  assert.deepEqual(r.s.piles.main, []);
  assert.equal(has(r.ev, 'deckRedealt')?.redealsLeft, 0);
  // prva izvučena poslije okretanja je opet 6
  const d = act(r.s, { type: 'draw', at: 50 }).s;
  assert.deepEqual(d.piles.main, [c(6)]);
  // vuci zadnju (10): 10 + 3 = 13 još postoji, pa nije kraj; poslije pogrešnog uklanjanja nema više
  const d2 = act(d, { type: 'draw', at: 60 }).s;
  assert.equal(d2.status, 'playing');
  const end = act(d2, { type: 'playTile', at: 70, tileId: 'p2' }); // 3 + 10
  assert.equal(end.s.status, 'ended');
  assert.equal(end.s.endReason, 'noMoves');
});

test('piramida: TriPeaks akcije za par se odbijaju u drugim načinima', () => {
  const s = table('tripeaks', mini, { p0: c(5), p1: c(6), p2: c(7) }, { main: [c(4)] });
  assert.equal(reject(s, { type: 'playPair', at: 10, tileIds: ['p1', 'p2'] }), 'WRONG_VARIANT');
  assert.equal(reject(s, { type: 'playPile', at: 10 }), 'WRONG_VARIANT');
  assert.equal(reject(s, { type: 'redeal', at: 10 }), 'WRONG_VARIANT');
});

test('piramida: legalne akcije sadrže parove, K i par sa odlagalištem', () => {
  const s = table('pyramid', [...mini, tile('k', 4, 0)], { p0: c(5), p1: c(6), p2: c(7), k: c(13, 2) }, { main: [c(6, 1)] });
  const legal = PeaksEngine.getLegalActions(s);
  assert.ok(legal.some((a) => a.type === 'playPair' && a.tileIds.join() === 'p1,p2'));
  assert.ok(legal.some((a) => a.type === 'playTile' && a.tileId === 'k'));
  assert.ok(legal.some((a) => a.type === 'playTile' && a.tileId === 'p2')); // 7 + 6 sa odlagališta
  assert.ok(!legal.some((a) => a.type === 'playTile' && a.tileId === 'p1'));
});

test('piramida: undo vraća par i odlagalište', () => {
  const rules = { ...PEAKS_DEFAULT_RULES, boosters: { ...PEAKS_DEFAULT_RULES.boosters, enabled: true } };
  const s = table('pyramid', mini, { p0: c(5), p1: c(9), p2: c(3) }, { main: [c(4)], rules });
  const r = act(s, { type: 'playTile', at: 10, tileId: 'p1' });
  const u = act(r.s, { type: 'useBooster', at: 20, booster: 'undo' }).s;
  assert.equal(u.tiles.p1!.removed, false);
  assert.deepEqual(u.piles.main, [c(4)]);
  assert.equal(u.score, 0);
});
