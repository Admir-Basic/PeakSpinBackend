import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FREECELL_DEFAULT_RULES, FREECELL_MULTIPLAYER_RULES, FreeCellRulesSchema, withBoosters, type FreeCellRules } from '@peakspin/rules-schema';
import { FreeCellEngine, checkMove, isSafeHome, legalMoves, makeCard, maxMovable, runLength, type FreeCellAction, type FreeCellEvent, type FreeCellState } from '@peakspin/engine-freecell';
import { playFreeCell } from '@peakspin/bots';

const C = (rank: number, suit: number) => makeCard(rank, suit); // suit: 0 ♠ 1 ♥ 2 ♦ 3 ♣

function act(s: FreeCellState, a: FreeCellAction) {
  const r = FreeCellEngine.applyAction(s, a);
  if (!r.ok) throw new Error(`odbijeno: ${r.error.code}`);
  return { s: r.state, ev: r.events };
}
const reject = (s: FreeCellState, a: FreeCellAction) => {
  const r = FreeCellEngine.applyAction(s, a);
  assert.equal(r.ok, false);
  return !r.ok ? r.error.code : '';
};
const has = <T extends FreeCellEvent['type']>(ev: FreeCellEvent[], type: T) => ev.filter((e): e is Extract<FreeCellEvent, { type: T }> => e.type === type);

/** Ručno postavljen sto (zaobilazi miješanje). */
function table(cols: number[][], opts: { cells?: (number | null)[]; home?: number[]; rules?: FreeCellRules } = {}): FreeCellState {
  const rules = opts.rules ?? FREECELL_DEFAULT_RULES;
  const s = FreeCellEngine.createGame({ rules, seed: 'x', setup: {} });
  const st: FreeCellState = { ...s, cols: cols.map((c) => [...c]), cells: opts.cells ?? [null, null, null, null], home: opts.home ?? [0, 0, 0, 0] };
  return act(st, { type: 'start', at: 0 }).s;
}

test('freecell: pravila prolaze šemu, dijeljenje je 8 kolona (4 × 7 + 4 × 6) i determinističko', () => {
  assert.ok(FreeCellRulesSchema.safeParse(FREECELL_DEFAULT_RULES).success);
  assert.equal(FREECELL_MULTIPLAYER_RULES.play.undos, 0);
  const a = FreeCellEngine.createGame({ rules: FREECELL_DEFAULT_RULES, seed: 's1', setup: {} });
  assert.deepEqual(a.cols.map((c) => c.length), [7, 7, 7, 7, 6, 6, 6, 6]);
  assert.deepEqual(new Set(a.cols.flat()).size, 52);
  assert.deepEqual(a.cols, FreeCellEngine.createGame({ rules: FREECELL_DEFAULT_RULES, seed: 's1', setup: {} }).cols);
  assert.notDeepEqual(a.cols, FreeCellEngine.createGame({ rules: FREECELL_DEFAULT_RULES, seed: 's2', setup: {} }).cols);
  assert.equal(a.timeLimitMs, 480_000);
});

test('freecell: niz, slaganje na kolonu (suprotna boja, za jedan manja), najduži niz', () => {
  assert.equal(runLength([C(9, 0), C(8, 1), C(7, 3), C(6, 2)]), 4);
  assert.equal(runLength([C(9, 0), C(8, 3)]), 1); // obje crne
  const s = table([[C(9, 0)], [C(10, 1), C(8, 2)], [], [C(13, 3)]], { cells: [C(5, 0), null, null, null] });
  assert.equal(maxMovable(s, false), (3 + 1) * 2 ** 1);
  assert.equal(maxMovable(s, true), 3 + 1);
  assert.ok(checkMove(s, { kind: 'col', i: 1 }, { kind: 'col', i: 0 }).ok); // 8♦ na 9♠
  assert.equal(reject(s, { type: 'move', at: 10, from: { kind: 'col', i: 0 }, to: { kind: 'col', i: 3 } }), 'ILLEGAL'); // 9♠ na K♣
  assert.equal(reject(s, { type: 'move', at: 10, from: { kind: 'col', i: 1 }, to: { kind: 'col', i: 0 }, count: 2 }), 'NOT_A_SEQUENCE');
  assert.equal(reject(s, { type: 'move', at: 10, from: { kind: 'cell', i: 0 }, to: { kind: 'cell', i: 0 } }), 'BAD_TARGET');
  assert.equal(reject(s, { type: 'move', at: 10, from: { kind: 'cell', i: 1 }, to: { kind: 'col', i: 2 } }), 'BAD_SOURCE');
  const r = act(s, { type: 'move', at: 10, from: { kind: 'col', i: 1 }, to: { kind: 'col', i: 0 } });
  assert.deepEqual(r.s.cols[0], [C(9, 0), C(8, 2)]);
  assert.equal(has(r.ev, 'moved').length, 1);
});

test('freecell: kuća po znaku, sigurne karte idu same, niz karata u kuću povećava množilac', () => {
  assert.ok(isSafeHome({ home: [0, 0, 0, 0] }, C(1, 2)));
  assert.ok(!isSafeHome({ home: [0, 2, 2, 0] }, C(3, 1))); // 3♥ treba crne kuće do 2
  assert.ok(isSafeHome({ home: [2, 2, 2, 2] }, C(3, 1)));
  // A♠ i 2♠ su na vrhu kolona: idu same u kuću na startu
  const s = table([[C(5, 1), C(2, 0)], [C(1, 0)], [C(9, 3)], [C(3, 0)]]);
  assert.deepEqual(s.home, [2, 0, 0, 0]);
  assert.equal(s.combo, 2);
  assert.equal(s.score, 1000 + 2000);
  // 3♠ nije siguran (crvene kuće su prazne), ide ručno; niz se nastavlja u roku
  const r = act(s, { type: 'move', at: 3000, from: { kind: 'col', i: 3 }, to: { kind: 'home' } });
  assert.equal(has(r.ev, 'homed')[0]!.multiplier, 3);
  // poslije prozora niz kreće ispočetka
  const late = act(r.s, { type: 'move', at: 3000 + 5001, from: { kind: 'col', i: 0 }, to: { kind: 'cell', i: 0 } });
  assert.equal(late.s.combo, 3);
  assert.equal(reject(late.s, { type: 'move', at: 9000, from: { kind: 'col', i: 2 }, to: { kind: 'home' } }), 'ILLEGAL');
});

test('freecell: undo vraća potez, ograničen brojem; u utrci ga nema', () => {
  const s = table([[C(9, 0)], [C(10, 1), C(8, 2)], [C(13, 3)], [C(12, 1)]]);
  const m = act(s, { type: 'move', at: 10, from: { kind: 'col', i: 1 }, to: { kind: 'col', i: 0 } });
  const u = act(m.s, { type: 'undo', at: 20 });
  assert.deepEqual(u.s.cols, s.cols);
  assert.equal(u.s.undosUsed, 1);
  assert.equal(has(u.ev, 'undone')[0]!.undosLeft, 2);
  assert.equal(reject(u.s, { type: 'undo', at: 30 }), 'NOTHING_TO_UNDO');
  const mp = table([[C(9, 0)], [C(10, 1), C(8, 2)], [C(13, 3)], [C(12, 1)]], { rules: FREECELL_MULTIPLAYER_RULES });
  const m2 = act(mp, { type: 'move', at: 10, from: { kind: 'col', i: 1 }, to: { kind: 'col', i: 0 } });
  assert.equal(reject(m2.s, { type: 'undo', at: 20 }), 'NO_UNDO');
});

test('freecell: riješeno daje bonus za vrijeme i poteze; isteklo vrijeme završava partiju', () => {
  // sve je u kućama osim K♣
  const s = table([[C(13, 3)], [], [], []], { home: [13, 13, 13, 12], rules: { ...FREECELL_DEFAULT_RULES, play: { ...FREECELL_DEFAULT_RULES.play, autoFoundation: false } } });
  const r = act(s, { type: 'move', at: 60_000, from: { kind: 'col', i: 0 }, to: { kind: 'home' } });
  assert.equal(r.s.endReason, 'solved');
  assert.equal(r.s.bonus.time, 420 * 200);
  assert.equal(r.s.bonus.moves, 99 * 300);
  const t = act(table([[C(9, 0)], [C(13, 1)]]), { type: 'tick', at: 480_000 });
  assert.equal(t.s.endReason, 'timeUp');
});

test('freecell: legalni potezi i bot (svaki potez ispravan, partija se završi)', () => {
  const s = act(FreeCellEngine.createGame({ rules: FREECELL_DEFAULT_RULES, seed: 'b', setup: {} }), { type: 'start', at: 0 }).s;
  const legal = legalMoves(s);
  assert.ok(legal.length > 0);
  assert.ok(legal.every((m) => checkMove(s, m.from, m.to, m.count ?? 1).ok));
  let solved = 0;
  for (let i = 0; i < 20; i++) {
    const run = playFreeCell(FREECELL_DEFAULT_RULES, `bot-${i}`, { msPerMove: 1500 });
    assert.equal(run.state.status, 'ended');
    if (run.result.solved) solved++;
  }
  assert.ok(solved >= 1, `bot je riješio ${solved}/20`);
});

// ─────────────────────────── nova pravila (PLAN A5.8) ───────────────────────────

test('freecell buildBy suit: na kolonu samo isti znak, niz po znaku, karta u kuću je uvijek sigurna', () => {
  const rules: FreeCellRules = { ...FREECELL_DEFAULT_RULES, play: { ...FREECELL_DEFAULT_RULES.play, buildBy: 'suit' } };
  // kolona 0: 9♠ 8♠ (niz po znaku), kolona 1: 9♥, kolona 2: 7♥
  const s = table([[C(9, 0), C(8, 0)], [C(9, 1)], [C(7, 1)], [C(12, 3)]], { rules });
  assert.equal(runLength(s.cols[0]!, 'suit'), 2);
  assert.equal(reject(s, { type: 'move', at: 10, from: { kind: 'col', i: 2 }, to: { kind: 'col', i: 0 } }), 'ILLEGAL'); // 7♥ na 8♠: ne
  assert.equal(checkMove(s, { kind: 'col', i: 0 }, { kind: 'col', i: 1 }).ok, false); // 8♠ na 9♥: ne
  // 7♥ ide u kuću (♥ do 6) i to je sigurno po znaku (klasično nije: crne kuće su prazne)
  assert.equal(isSafeHome({ ...s, home: [0, 6, 0, 0] }, C(7, 1)), true);
  assert.equal(isSafeHome({ ...s, home: [0, 6, 0, 0], rules: FREECELL_DEFAULT_RULES }, C(7, 1)), false);
});

test('freecell emptyColumn king: u praznu kolonu samo K, prazne kolone ne povećavaju niz', () => {
  const rules: FreeCellRules = { ...FREECELL_DEFAULT_RULES, play: { ...FREECELL_DEFAULT_RULES.play, emptyColumn: 'king', autoFoundation: false } };
  const s = table([[C(5, 0)], [C(13, 1)], [], [C(9, 3)]], { rules });
  assert.equal(reject(s, { type: 'move', at: 10, from: { kind: 'col', i: 0 }, to: { kind: 'col', i: 2 } }), 'ILLEGAL');
  const r = act(s, { type: 'move', at: 20, from: { kind: 'col', i: 1 }, to: { kind: 'col', i: 2 } });
  assert.deepEqual(r.s.cols[2], [C(13, 1)]);
  // 4 slobodne ćelije, 1 prazna kolona: klasično (4+1)×2 = 10, sa king pravilom 5
  assert.equal(maxMovable(s, false), 5);
  assert.equal(maxMovable({ ...s, rules: FREECELL_DEFAULT_RULES }, false), 10);
});

test('freecell boosteri (A10): samo kad su uključeni, +vrijeme, druga šansa i kad su undo-i potrošeni, limit po partiji', () => {
  const cols = [[C(9, 0)], [C(10, 1), C(8, 2)], [C(13, 3)], [C(12, 1)]];
  const off = table(cols, { rules: FREECELL_MULTIPLAYER_RULES });
  assert.equal(reject(off, { type: 'useBooster', at: 5, booster: 'addTime' }), 'BOOSTER_DISABLED');
  const s = table(cols, { rules: withBoosters(FREECELL_MULTIPLAYER_RULES) });
  const t = act(s, { type: 'useBooster', at: 5, booster: 'addTime' });
  assert.equal(t.s.timeLimitMs, s.timeLimitMs + 15_000);
  assert.equal(reject(t.s, { type: 'useBooster', at: 6, booster: 'addTime' }), 'BOOSTER_LIMIT');
  // bez običnih undo-a (utrka) druga šansa ipak vrati potez
  const m = act(t.s, { type: 'move', at: 10, from: { kind: 'col', i: 1 }, to: { kind: 'col', i: 0 } });
  assert.equal(reject(m.s, { type: 'undo', at: 20 }), 'NO_UNDO');
  const u = act(m.s, { type: 'useBooster', at: 20, booster: 'undo' });
  assert.deepEqual(u.s.cols, s.cols);
  assert.equal(u.s.undosUsed, 0);
  assert.deepEqual(u.s.boostersUsed, { addTime: 1, undo: 1 });
  assert.equal(reject(u.s, { type: 'useBooster', at: 30, booster: 'undo' }), 'BOOSTER_LIMIT');
});

test('freecell boss (A11): zadnja ćelija je zaključana dok N karata ne ode u kuće', () => {
  const rules: FreeCellRules = { ...FREECELL_DEFAULT_RULES, play: { ...FREECELL_DEFAULT_RULES.play, autoFoundation: false }, boss: { lockedCellUntilHome: 1 } };
  assert.ok(FreeCellRulesSchema.safeParse(rules).success);
  const s = table([[C(9, 0)], [C(10, 1), C(5, 2)], [C(13, 3)], [C(12, 1), C(1, 0)]], { rules, cells: [C(4, 3), C(6, 3), C(7, 3), null] });
  assert.equal(reject(s, { type: 'move', at: 5, from: { kind: 'col', i: 1 }, to: { kind: 'cell', i: 3 } }), 'CELL_LOCKED');
  assert.ok(legalMoves(s).every((m) => !(m.to.kind === 'cell' && m.to.i === 3)));
  // A♠ ide u kuću → ćelija se otvara
  const h = act(s, { type: 'move', at: 10, from: { kind: 'col', i: 3 }, to: { kind: 'home' } });
  assert.equal(has(h.ev, 'cellUnlocked').length, 1);
  act(h.s, { type: 'move', at: 20, from: { kind: 'col', i: 1 }, to: { kind: 'cell', i: 3 } });
});
