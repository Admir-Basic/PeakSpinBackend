import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LUDO_DEFAULT_RULES, LUDO_SOLO_RULES, LudoRulesSchema, ludoTrailRules, withLudoPowers, withLudoTraps } from '@peakspin/rules-schema';
import { IN_BASE, LudoEngine, asleep, ludoBoard, ludoDie, ludoMoves, trapAt, type LudoAction, type LudoEvent, type LudoState } from '@peakspin/engine-ludo';

// Zamke (v5, 2026-12-16): bomba vrati figuru u kolibu, krevet je uspava za sljedeći potez vlasnika.

const R = LUDO_SOLO_RULES;

function act(s: LudoState, a: LudoAction): { s: LudoState; ev: LudoEvent[] } {
  const r = LudoEngine.applyAction(s, a);
  if (!r.ok) throw new Error(`odbijeno: ${r.error.code}`);
  return { s: r.state, ev: r.events };
}
/** sto sa ručno postavljenim figurama i zamkama (faza move sa bacanjem `dice`) */
function table(o: { pieces: number[][]; dice: number; traps: LudoState['traps']; seed?: string; rules?: typeof R }): LudoState {
  const s = LudoEngine.createGame({ rules: o.rules ?? R, seed: o.seed ?? 'z', setup: { colors: [0, 2] } });
  return { ...s, status: 'playing', pieces: o.pieces.map((p) => [...p]), current: 0, phase: 'move', dice: o.dice, triesLeft: 1, turns: 1, traps: o.traps, powerFields: [] };
}
/** seed kod kojeg su bacanja od `k` redom `vals` */
function seedWith(k: number, vals: number[]): string {
  for (let i = 0; i < 20000; i++) if (vals.every((v, j) => ludoDie(`t-${i}`, k + j) === v)) return `t-${i}`;
  throw new Error('nema seeda');
}

test('zamke: zadano uključene (i za stara pravila bez polja traps), iste za isti seed, nisu na startovima', () => {
  assert.equal(LUDO_DEFAULT_RULES.traps.enabled, true);
  const { traps: _t, ...old } = LUDO_DEFAULT_RULES;
  assert.equal(LudoRulesSchema.parse(old).traps.enabled, true);
  const b = ludoBoard('plus');
  const two = LudoEngine.createGame({ rules: R, seed: 'zamke', setup: { colors: [0, 2] } });
  assert.deepEqual(two.traps.map((t) => t.kind).sort(), ['bed', 'bomb']);
  const four = LudoEngine.createGame({ rules: R, seed: 'zamke', setup: { colors: [0, 1, 2, 3] } });
  assert.deepEqual(four.traps.map((t) => t.kind).sort(), ['bed', 'bed', 'bomb', 'bomb'], 'sa 3–4 igrača jedna više');
  const again = LudoEngine.createGame({ rules: R, seed: 'zamke', setup: { colors: [0, 1, 2, 3] } });
  assert.deepEqual(four.traps, again.traps);
  for (const t of four.traps) assert.ok(!b.starts.includes(t.field));
  assert.equal(new Set(four.traps.map((t) => t.field)).size, 4);
  // Zabava: zamke i "?" polja nikad na istom polju
  const fun = LudoEngine.createGame({ rules: withLudoPowers(R), seed: 'zamke', setup: { colors: [0, 1, 2, 3] } });
  for (const t of fun.traps) assert.ok(!fun.powerFields.includes(t.field));
  // isključene zamke i planinska staza: nema ih
  assert.deepEqual(LudoEngine.createGame({ rules: withLudoTraps(R, false), seed: 'zamke', setup: { colors: [0, 2] } }).traps, []);
  assert.deepEqual(LudoEngine.createGame({ rules: ludoTrailRules(), seed: 'zamke', setup: { colors: [0, 2] } }).traps, []);
});

test('zamke: bomba vrati figuru u kolibu, a nova bomba nikne drugdje', () => {
  const s = table({ pieces: [[3, IN_BASE, IN_BASE, IN_BASE], [IN_BASE, IN_BASE, IN_BASE, IN_BASE]], dice: 4, traps: [{ field: 7, kind: 'bomb' }] });
  assert.equal(trapAt(s, 7), 'bomb');
  const { s: n, ev } = act(s, { type: 'move', at: 1, seat: 0, piece: 0 });
  assert.equal(n.pieces[0]![0], IN_BASE);
  assert.ok(ev.some((e) => e.type === 'trap' && e.kind === 'bomb' && e.field === 7 && !e.blocked));
  const spawned = ev.find((e) => e.type === 'trapSpawned');
  assert.ok(spawned && spawned.type === 'trapSpawned' && spawned.kind === 'bomb' && spawned.field !== 7);
  assert.equal(n.traps.length, 1);
  assert.equal(n.stats[0]!.bombed, 1);
});

test('zamke: krevet uspava figuru za sljedeći potez, sama preskače kad samo ona može, pa se budi', () => {
  // igrač 0: figura 3 polja od kreveta; poslije poteza ide bot, pa igrač 0 baca (samo ta figura na stazi)
  const seed = seedWith(0, [2, 4, 2, 5]);
  let s = table({ seed, pieces: [[3, IN_BASE, IN_BASE, IN_BASE], [12, IN_BASE, IN_BASE, IN_BASE]], dice: 4, traps: [{ field: 7, kind: 'bed' }] });
  s = { ...s, rollCount: 0 };
  let r = act(s, { type: 'move', at: 1, seat: 0, piece: 0 });
  assert.ok(r.ev.some((e) => e.type === 'trap' && e.kind === 'bed'));
  assert.equal(r.s.pieces[0]![0], 7);
  assert.ok(asleep(r.s, 0, 0));
  assert.equal(r.s.current, 1);
  // bot: baci 2, pomjeri
  r = act(r.s, { type: 'roll', at: 2, seat: 1 });
  r = act(r.s, { type: 'move', at: 3, seat: 1, piece: 0 });
  assert.equal(r.s.current, 0);
  assert.ok(asleep(r.s, 0, 0), 'spava kroz svoj sljedeći potez');
  // igrač 0 baci 4: jedina figura spava, nema poteza, potez ide dalje i figura se budi
  assert.deepEqual(ludoMoves(r.s, 0, 4), []);
  r = act(r.s, { type: 'roll', at: 4, seat: 0 });
  assert.ok(r.ev.some((e) => e.type === 'noMove' && !e.again));
  assert.ok(r.ev.some((e) => e.type === 'woke' && e.seat === 0 && e.piece === 0));
  assert.equal(r.s.current, 1);
  assert.ok(!asleep(r.s, 0, 0));
  assert.equal(r.s.stats[0]!.slept, 1);
});

test('zamke: šestica dok figura spava izvede novu, a figura na krevetu ostaje', () => {
  const s0 = table({ pieces: [[7, IN_BASE, IN_BASE, IN_BASE], [IN_BASE, IN_BASE, IN_BASE, IN_BASE]], dice: 6, traps: [] });
  const s = { ...s0, sleep: [[1, 0, 0, 0], [0, 0, 0, 0]] };
  assert.deepEqual(ludoMoves(s, 0, 6), [1, 2, 3]);
});

test('zamke: štit čuva figuru (zamka ipak nestane), pojedena figura se budi', () => {
  const s0 = table({ rules: withLudoPowers(R), pieces: [[3, IN_BASE, IN_BASE, IN_BASE], [IN_BASE, IN_BASE, IN_BASE, IN_BASE]], dice: 4, traps: [{ field: 7, kind: 'bomb' }] });
  const { s, ev } = act({ ...s0, shield: [0, null] }, { type: 'move', at: 1, seat: 0, piece: 0 });
  assert.equal(s.pieces[0]![0], 7);
  assert.ok(ev.some((e) => e.type === 'trap' && e.blocked));
  assert.equal(trapAt(s, 7), null);
  // figura koja spava na polju 7 bude pojedena: budi se u kolibi
  const sleeping = { ...table({ pieces: [[3, IN_BASE, IN_BASE, IN_BASE], [27, IN_BASE, IN_BASE, IN_BASE]], dice: 4, traps: [] }), sleep: [[0, 0, 0, 0], [1, 0, 0, 0]] };
  // mjesto 1 je žuta (start 20): napredak 27 = apsolutno polje 7
  const eaten = act(sleeping, { type: 'move', at: 1, seat: 0, piece: 0 }).s;
  assert.equal(eaten.pieces[1]![0], IN_BASE);
  assert.ok(!asleep(eaten, 1, 0));
});
