import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LUDO_SOLO_RULES, LudoRulesSchema, ludoTrailRules, type LudoRules, type LudoTrailField } from '@peakspin/rules-schema';
import { IN_BASE, LudoEngine, avalancheIn, ludoMoves, ludoTarget, trailMove, trailReturn, type LudoAction, type LudoEvent, type LudoState } from '@peakspin/engine-ludo';
import { playLudoBots } from '@peakspin/bots';

/** staza od `length` polja sa posebnim poljima */
const trail = (length: number, fields: LudoTrailField[], extra: Partial<LudoRules['trail']> = {}): LudoRules =>
  LudoRulesSchema.parse(ludoTrailRules({ trail: { length, fields, bounce: false, fog: 0, avalanche: { every: 0, zone: 4 }, ...extra }, pieces: { count: 2 } }));

function act(s: LudoState, a: LudoAction): { s: LudoState; ev: LudoEvent[] } {
  const r = LudoEngine.applyAction(s, a);
  if (!r.ok) throw new Error(`odbijeno: ${r.error.code}`);
  return { s: r.state, ev: r.events };
}
/** sto sa ručno postavljenim figurama i bacanjem (faza move) */
function table(r: LudoRules, pieces: number[][], dice: number, current = 0, extra: Partial<LudoState> = {}): LudoState {
  const s = LudoEngine.createGame({ rules: r, seed: 's', setup: { colors: [0, 2] } });
  return { ...s, status: 'playing', pieces: pieces.map((p) => [...p]), current, phase: 'move', dice, triesLeft: 1, turns: 1, ...extra };
}

test('staza: pravila i tabla (svi kreću sa polja 0, kamp)', () => {
  const r = trail(20, []);
  assert.equal(r.board.shape, 'trail');
  assert.equal(r.end.mode, 'firstFinish');
  // obje boje izlaze na polje 0 (kamp: stoje zajedno, nema jedenja)
  const s = table(r, [[IN_BASE, IN_BASE], [0, IN_BASE]], 6);
  assert.equal(ludoTarget(s, 0, 0, 6), 0);
  const { s: n, ev } = act(s, { type: 'move', at: 1, seat: 0, piece: 0 });
  assert.equal(n.pieces[0]![0], 0);
  assert.equal(n.pieces[1]![0], 0);
  assert.ok(!ev.some((e) => e.type === 'captured'));
  // druga svoja figura smije na polazak (kamp); izlazak nije obavezan, pa bira igrač
  const s2 = table(r, [[0, IN_BASE], [IN_BASE, IN_BASE]], 6);
  assert.deepEqual(ludoMoves(s2, 0, 6), [0, 1]);
});

test('staza: odron vrati 3 polja, led klizi, žičara vozi, vjetar gura', () => {
  const r = trail(30, [
    { at: 5, kind: 'rockfall' },
    { at: 8, kind: 'ice' },
    { at: 9, kind: 'ice' },
    { at: 12, kind: 'lift', to: 20 },
    { at: 15, kind: 'wind' },
  ]);
  const s = table(r, [[1, 10], [16, IN_BASE]], 4);
  // odron: 1 + 4 = 5 → 2
  assert.deepEqual(trailMove(s, 0, 0, 4), { landing: 5, final: 2, effect: 'rockfall', path: [2, 3, 4, 5] });
  const { s: a, ev } = act(s, { type: 'move', at: 1, seat: 0, piece: 0 });
  assert.equal(a.pieces[0]![0], 2);
  assert.deepEqual(ev.find((e) => e.type === 'trail'), { type: 'trail', seat: 0, piece: 0, effect: 'rockfall', from: 5, to: 2 });
  // led: 5 + 3 = 8 (led), 9 (led) → 10 je svoja figura: potez ne može; sa 4 = 9 → 10 isto
  const ice = table(r, [[5, 3], [IN_BASE, IN_BASE]], 3);
  assert.equal(trailMove(ice, 0, 0, 3)?.final, 10);
  assert.equal(trailMove(table(r, [[5, 10], [IN_BASE, IN_BASE]], 3), 0, 0, 3), null);
  // žičara: 9 + 3 = 12 → 20
  assert.equal(trailMove(table(r, [[9, IN_BASE], [IN_BASE, IN_BASE]], 3), 0, 0, 3)?.final, 20);
  // vjetar: 15 → 16 je zauzeto (tuđa figura), pa 17
  const w = table(r, [[13, IN_BASE], [16, IN_BASE]], 2);
  assert.deepEqual(trailMove(w, 0, 0, 2), { landing: 15, final: 17, effect: 'wind', path: [14, 15] });
});

test('staza: jedenje vraća na zadnji kamp ispod, na kampu nema jedenja', () => {
  const r = trail(30, [{ at: 3, kind: 'camp' }]);
  const s = table(r, [[2, IN_BASE], [6, 3]], 4);
  const { s: n, ev } = act(s, { type: 'move', at: 1, seat: 0, piece: 0 });
  assert.equal(n.pieces[1]![0], 3);
  assert.deepEqual(ev.find((e) => e.type === 'captured'), { type: 'captured', seat: 0, piece: 0, victimSeat: 1, victimPiece: 0, field: 6, to: 3 });
  // na kamp 3 sa tuđom figurom: stoje zajedno
  const c = table(r, [[1, IN_BASE], [3, IN_BASE]], 2);
  const { s: m, ev: ev2 } = act(c, { type: 'move', at: 1, seat: 0, piece: 0 });
  assert.equal(m.pieces[0]![0], 3);
  assert.equal(m.pieces[1]![0], 3);
  assert.ok(!ev2.some((e) => e.type === 'captured'));
  // bez kampa ispod: u kolibu
  assert.equal(trailReturn({ rules: r }, 2), IN_BASE);
  assert.equal(trailReturn({ rules: r }, 4), 3);
});

test('staza: most izdrži prelaske, pa pukne (ko stoji na njemu pada)', () => {
  const r = trail(30, [{ at: 2, kind: 'camp' }, { at: 5, kind: 'bridge', hold: 2 }]);
  const s0 = table(r, [[3, IN_BASE], [5, IN_BASE]], 4);
  assert.equal(s0.bridgeLeft[5], 2);
  // prvi prelazak: ostaje 1
  const { s: a } = act(s0, { type: 'move', at: 1, seat: 0, piece: 0 });
  assert.equal(a.bridgeLeft[5], 1);
  assert.equal(a.pieces[1]![0], 5);
  // drugi prelazak: most pukne, figura koja stoji na njemu pada do kampa 2
  const s1 = table(r, [[4, IN_BASE], [5, IN_BASE]], 3, 0, { bridgeLeft: a.bridgeLeft });
  const { s: b, ev } = act(s1, { type: 'move', at: 1, seat: 0, piece: 0 });
  assert.equal(b.bridgeLeft[5], 0);
  assert.equal(b.pieces[1]![0], 2);
  assert.ok(ev.some((e) => e.type === 'bridgeBroke' && e.field === 5));
  assert.ok(ev.some((e) => e.type === 'trail' && e.effect === 'fall' && e.seat === 1 && e.to === 2));
  // stati na pukli most = pad
  assert.deepEqual(trailMove(table(r, [[3, IN_BASE], [IN_BASE, IN_BASE]], 2, 0, { bridgeLeft: b.bridgeLeft }), 0, 0, 2), { landing: 5, final: 2, effect: 'fall', path: [4, 5] });
  // preći preko puklog mosta može
  assert.equal(trailMove(table(r, [[3, IN_BASE], [IN_BASE, IN_BASE]], 4, 0, { bridgeLeft: b.bridgeLeft }), 0, 0, 4)?.final, 7);
});

test('staza: kristal uzme prva figura koja stane na njega', () => {
  const r = trail(30, [{ at: 4, kind: 'crystal' }]);
  const s = table(r, [[1, IN_BASE], [IN_BASE, IN_BASE]], 3);
  assert.deepEqual(s.crystals, [4]);
  const { s: n, ev } = act(s, { type: 'move', at: 1, seat: 0, piece: 0 });
  assert.deepEqual(n.crystals, []);
  assert.equal(n.stats[0]!.crystals, 1);
  assert.ok(ev.some((e) => e.type === 'crystal' && e.field === 4));
});

test('staza: vrh tačnim brojem, višak se odbije kad je uključeno', () => {
  const r = trail(12, []);
  const s = table(r, [[10, IN_BASE], [IN_BASE, IN_BASE]], 3);
  assert.equal(trailMove(s, 0, 0, 3), null);
  assert.equal(trailMove(s, 0, 0, 2)?.final, 12);
  const b = trail(12, [], { bounce: true });
  assert.deepEqual(trailMove(table(b, [[10, IN_BASE], [IN_BASE, IN_BASE]], 3), 0, 0, 3), { landing: 11, final: 11, effect: null, path: [11, 12, 11] });
  // obje figure na vrhu = pobjeda (firstFinish)
  const w = table(r, [[10, 12], [3, IN_BASE]], 2);
  const { s: n, ev } = act(w, { type: 'move', at: 1, seat: 0, piece: 0 });
  assert.equal(n.status, 'ended');
  assert.ok(ev.some((e) => e.type === 'seatFinished' && e.seat === 0));
  assert.equal(LudoEngine.getResult(n)!.places[0], 1);
});

test('staza: lavina vrati figure iz zone ispod vrha do kampa', () => {
  const r = trail(20, [{ at: 14, kind: 'camp' }], { avalanche: { every: 1, zone: 4 } });
  // mjesto 1 igra, poslije njega je na potezu mjesto 0: krug 1 = lavina
  const s = table(r, [[17, 2], [4, 18]], 1, 1, { turns: 2 });
  assert.equal(avalancheIn(s), 1);
  const { s: n, ev } = act(s, { type: 'move', at: 1, seat: 1, piece: 0 });
  const av = ev.find((e) => e.type === 'avalanche');
  assert.ok(av && av.type === 'avalanche');
  assert.deepEqual(av.moves, [
    { seat: 0, piece: 0, from: 17, to: 14 },
    { seat: 1, piece: 1, from: 18, to: 14 },
  ]);
  assert.equal(n.round, 1);
  assert.equal(n.current, 0);
});

test('staza: botovi odigraju cijelu partiju (deterministički)', () => {
  const r = trail(40, [
    { at: 6, kind: 'camp' },
    { at: 9, kind: 'rockfall' },
    { at: 12, kind: 'ice' },
    { at: 15, kind: 'bridge', hold: 3 },
    { at: 18, kind: 'lift', to: 26 },
    { at: 22, kind: 'crystal' },
    { at: 24, kind: 'camp' },
    { at: 30, kind: 'wind' },
    { at: 33, kind: 'crystal' },
  ], { bounce: true, avalanche: { every: 6, zone: 5 } });
  const a = playLudoBots(r, 'staza-1', [0, 1, 2], ['hard', 'medium', 'easy']);
  const b = playLudoBots(r, 'staza-1', [0, 1, 2], ['hard', 'medium', 'easy']);
  assert.equal(a.state.status, 'ended');
  assert.deepEqual(a.actions, b.actions);
  assert.equal(a.result.places.filter((p) => p === 1).length, 1);
  // pobjednik ima sve figure na vrhu
  assert.ok(a.state.pieces[a.result.winner]!.every((p) => p === 40));
  // plus i dalje radi kao prije
  const plus = playLudoBots(LUDO_SOLO_RULES, 'plus-1', [0, 2], ['medium', 'medium']);
  assert.equal(plus.state.status, 'ended');
});
