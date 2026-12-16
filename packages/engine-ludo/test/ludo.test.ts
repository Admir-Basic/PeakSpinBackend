import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LUDO_DEFAULT_RULES, LUDO_SOLO_RULES, LudoRulesSchema, type LudoRules } from '@peakspin/rules-schema';
import { verifyReplay, type Replay } from '@peakspin/engine-core';
import {
  IN_BASE,
  LUDO_ENGINE_VERSION,
  LudoEngine,
  absField,
  ludoBoard,
  ludoDie,
  ludoMoves,
  ludoTarget,
  type LudoAction,
  type LudoEvent,
  type LudoState,
} from '@peakspin/engine-ludo';
import { ludoDanger, playLudoBots, type LudoBotLevel } from '@peakspin/bots';

const R = LUDO_SOLO_RULES;
const rules = (patch: (r: LudoRules) => void): LudoRules => {
  const r = structuredClone(R);
  patch(r);
  return LudoRulesSchema.parse(r);
};

function act(s: LudoState, a: LudoAction): { s: LudoState; ev: LudoEvent[] } {
  const r = LudoEngine.applyAction(s, a);
  if (!r.ok) throw new Error(`odbijeno: ${r.error.code}`);
  return { s: r.state, ev: r.events };
}
const code = (s: LudoState, a: LudoAction) => {
  const r = LudoEngine.applyAction(s, a);
  return r.ok ? 'OK' : r.error.code;
};
/** sto sa ručno postavljenim figurama i bacanjem (faza move) */
function table(r: LudoRules, colors: number[], pieces: number[][], dice: number, current = 0): LudoState {
  const s = LudoEngine.createGame({ rules: r, seed: 's', setup: { colors } });
  // zamke (v5) imaju svoj test (ludo-traps.test.ts)
  return { ...s, status: 'playing', pieces: pieces.map((p) => [...p]), current, phase: 'move', dice, triesLeft: 1, turns: 1, traps: [] };
}
/** seed kod kojeg je prvo bacanje `v` */
function seedWithFirst(v: number): string {
  for (let i = 0; i < 1000; i++) if (ludoDie(`seed-${i}`, 0) === v) return `seed-${i}`;
  throw new Error('nema seeda');
}

test('ludo: šema i default pravila', () => {
  assert.deepEqual(LudoRulesSchema.parse(LUDO_DEFAULT_RULES), LUDO_DEFAULT_RULES);
  assert.equal(LUDO_SOLO_RULES.turn.timeSec, 0);
  const b = ludoBoard('plus');
  assert.equal(b.track, 40);
  assert.deepEqual(b.starts, [0, 10, 20, 30]);
  assert.equal(absField(b, 1, 35), 5);
  assert.throws(() => LudoEngine.createGame({ rules: R, seed: 'x', setup: { colors: [0] } }));
  assert.throws(() => LudoEngine.createGame({ rules: R, seed: 'x', setup: { colors: [0, 0] } }));
});

test('ludo: kocka je deterministička i ravnomjerna', () => {
  const counts = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 6000; i++) counts[ludoDie('fer', i) - 1]! += 1;
  for (const c of counts) assert.ok(c > 850 && c < 1150, `raspodjela ${counts}`);
  assert.equal(ludoDie('a', 7), ludoDie('a', 7));
});

test('ludo: izlazak samo na šesticu, tri bacanja kad nema figure na stazi', () => {
  const seed = seedWithFirst(3);
  let s = LudoEngine.createGame({ rules: R, seed, setup: { colors: [0, 2] } });
  s = act(s, { type: 'start', at: 0 }).s;
  assert.equal(s.triesLeft, 3);
  const r = act(s, { type: 'roll', at: 100, seat: 0 });
  assert.equal(r.s.current, 0, 'i dalje baca isti igrač');
  assert.equal(r.s.triesLeft, 2);
  assert.ok(r.ev.some((e) => e.type === 'noMove' && e.again));
  assert.equal(code(r.s, { type: 'roll', at: 50, seat: 0 }), 'TIME_ORDER');
  assert.equal(code(r.s, { type: 'roll', at: 200, seat: 1 }), 'NOT_YOUR_TURN');
  // šestica izvodi figuru na start, pa baca ponovo
  const six = seedWithFirst(6);
  let t = act(LudoEngine.createGame({ rules: R, seed: six, setup: { colors: [0, 2] } }), { type: 'start', at: 0 }).s;
  t = act(t, { type: 'roll', at: 10, seat: 0 }).s;
  assert.equal(t.phase, 'move');
  assert.deepEqual(ludoMoves(t, 0, 6), [0, 1, 2, 3]);
  const m = act(t, { type: 'move', at: 20, seat: 0, piece: 2 });
  assert.equal(m.s.pieces[0]![2], 0);
  assert.ok(m.ev.some((e) => e.type === 'entered'));
  assert.ok(m.ev.some((e) => e.type === 'rollAgain'));
  assert.equal(m.s.phase, 'roll');
  assert.equal(m.s.current, 0);
});

test('ludo: 1 ili 6 za izlazak', () => {
  const r = rules((x) => (x.start.exitOn = 'oneOrSix'));
  const s = table(r, [0, 2], [[IN_BASE, IN_BASE, IN_BASE, IN_BASE], [IN_BASE, IN_BASE, IN_BASE, IN_BASE]], 1);
  assert.deepEqual(ludoMoves(s, 0, 1), [0, 1, 2, 3]);
  assert.deepEqual(ludoMoves(s, 0, 2), []);
});

test('ludo: jedenje vraća figuru u kolibu, svoje polje je zauzeto', () => {
  // zelena (start 0) na 3, ljubičasta (start 10) na 33 = apsolutno 3+? → ljubičasta p=33 je polje (10+33)%40 = 3
  const s = table(R, [0, 1], [[1, IN_BASE, IN_BASE, IN_BASE], [33, IN_BASE, IN_BASE, IN_BASE]], 2);
  const { s: n, ev } = act(s, { type: 'move', at: 1, seat: 0, piece: 0 });
  assert.equal(n.pieces[0]![0], 3);
  assert.equal(n.pieces[1]![0], IN_BASE);
  const cap = ev.find((e) => e.type === 'captured');
  assert.ok(cap && cap.type === 'captured' && cap.victimSeat === 1 && cap.field === 3);
  assert.equal(n.stats[0]!.captures, 1);
  assert.equal(n.stats[1]!.captured, 1);
  // na svoju figuru se ne staje
  const own = table(R, [0, 2], [[1, 3, IN_BASE, IN_BASE], [IN_BASE, IN_BASE, IN_BASE, IN_BASE]], 2);
  assert.equal(ludoTarget(own, 0, 0, 2), null);
  // sigurni start: ljubičasta na svom startu (p 0 = polje 10) se ne može pojesti
  const safe = rules((x) => (x.capture.safeStart = true));
  const st = table(safe, [0, 1], [[7, IN_BASE, IN_BASE, IN_BASE], [0, IN_BASE, IN_BASE, IN_BASE]], 3);
  assert.equal(ludoTarget(st, 0, 0, 3), null);
  assert.equal(ludoTarget(table(R, [0, 1], st.pieces, 3), 0, 0, 3), 10);
});

test('ludo: obavezno jedenje i obavezan izlazak', () => {
  const must = rules((x) => (x.capture.mustCapture = true));
  const s = table(must, [0, 1], [[1, 20, IN_BASE, IN_BASE], [33, IN_BASE, IN_BASE, IN_BASE]], 2);
  assert.deepEqual(ludoMoves(s, 0, 2), [0]);
  assert.deepEqual(ludoMoves(table(R, [0, 1], s.pieces, 2), 0, 2), [0, 1]);
  // zadano (2026-12-16): izlazak i start nisu obavezni, igrač bira
  const ex = table(R, [0, 2], [[12, IN_BASE, IN_BASE, IN_BASE], [IN_BASE, IN_BASE, IN_BASE, IN_BASE]], 6);
  assert.deepEqual(ludoMoves(ex, 0, 6), [0, 1, 2, 3]);
  const clr = table(R, [0, 2], [[0, 15, IN_BASE, IN_BASE], [IN_BASE, IN_BASE, IN_BASE, IN_BASE]], 4);
  assert.deepEqual(ludoMoves(clr, 0, 4), [0, 1]);
  // šestica sa figurama u kolibi: uz "mustExit" mora izaći
  const mustOut = rules((x) => (x.start.mustExit = true));
  assert.deepEqual(ludoMoves(table(mustOut, [0, 2], ex.pieces, 6), 0, 6), [1, 2, 3]);
  // start zauzet svojom figurom: uz "mustClearStart" ona mora prva dalje
  const mustClear = rules((x) => (x.start.mustClearStart = true));
  assert.deepEqual(ludoMoves(table(mustClear, [0, 2], clr.pieces, 4), 0, 4), [0]);
});

test('ludo: kućica traži tačan broj i nema preskakanja', () => {
  // napredak 36..39 staza, 40..43 kućica
  const s = table(R, [0, 2], [[38, 43, IN_BASE, IN_BASE], [IN_BASE, IN_BASE, IN_BASE, IN_BASE]], 5);
  assert.equal(ludoTarget(s, 0, 0, 5), null, 'zauzeto zadnje mjesto');
  assert.equal(ludoTarget(s, 0, 0, 4), 42);
  assert.equal(ludoTarget(s, 0, 0, 6), null, 'previše');
  const jump = table(R, [0, 2], [[38, 41, IN_BASE, IN_BASE], [IN_BASE, IN_BASE, IN_BASE, IN_BASE]], 5);
  assert.equal(ludoTarget(jump, 0, 0, 5), null, 'bez preskakanja');
  const j2 = rules((x) => (x.home.jumpInHome = true));
  assert.equal(ludoTarget(table(j2, [0, 2], jump.pieces, 5), 0, 0, 5), 43);
  const loose = rules((x) => (x.home.exactRoll = false));
  assert.equal(ludoTarget(table(loose, [0, 2], [[38, IN_BASE, IN_BASE, IN_BASE], [IN_BASE, IN_BASE, IN_BASE, IN_BASE]], 6), 0, 0, 6), 43);
  // figura u kućici se pomjera unutar kućice
  assert.equal(ludoTarget(table(R, [0, 2], [[40, IN_BASE, IN_BASE, IN_BASE], [IN_BASE, IN_BASE, IN_BASE, IN_BASE]], 2), 0, 0, 2), 42);
});

test('ludo: zadnja figura u kućici završava igrača i partiju (2 igrača)', () => {
  const s = table(R, [0, 2], [[38, 43, 42, 41], [5, IN_BASE, IN_BASE, IN_BASE]], 2);
  const { s: n, ev } = act(s, { type: 'move', at: 5, seat: 0, piece: 0 });
  assert.ok(ev.some((e) => e.type === 'seatFinished' && e.place === 1));
  assert.equal(n.status, 'ended');
  const res = LudoEngine.getResult(n)!;
  assert.deepEqual(res.order, [0, 1]);
  assert.deepEqual(res.places, [1, 2]);
  assert.equal(res.home[0], 4);
});

test('ludo: šestica baca ponovo najviše sixLimit puta', () => {
  const r = rules((x) => (x.dice.sixLimit = 1));
  const s = { ...table(r, [0, 2], [[5, IN_BASE, IN_BASE, IN_BASE], [IN_BASE, IN_BASE, IN_BASE, IN_BASE]], 6), sixesInRow: 1 };
  const { s: n } = act(s, { type: 'move', at: 1, seat: 0, piece: 1 });
  assert.equal(n.current, 1, 'potez ide dalje');
  // v6: zadano bez ograničenja (0), baca se dok god pada šestica
  assert.equal(R.dice.sixLimit, 0);
  const { s: m } = act({ ...table(R, [0, 2], [[5, IN_BASE, IN_BASE, IN_BASE], [IN_BASE, IN_BASE, IN_BASE, IN_BASE]], 6), sixesInRow: 9 }, { type: 'move', at: 1, seat: 0, piece: 1 });
  assert.equal(m.current, 0, 'i deseta šestica baca ponovo');
});

test('ludo: sat poteza odigra zadani potez', () => {
  const timed = rules((x) => (x.turn.timeSec = 15));
  const s = table(timed, [0, 1], [[1, 20, IN_BASE, IN_BASE], [33, IN_BASE, IN_BASE, IN_BASE]], 2);
  assert.equal(code(s, { type: 'timeout', at: 14_999, seat: 0 }), 'TOO_EARLY');
  const { s: n, ev } = act(s, { type: 'timeout', at: 15_000, seat: 0 });
  assert.ok(ev.some((e) => e.type === 'timedOut'));
  assert.equal(n.pieces[0]![0], 3, 'zadani potez jede');
  assert.equal(code(table(R, [0, 1], s.pieces, 2), { type: 'timeout', at: 99_000, seat: 0 }), 'NO_TIMER');
});

test('ludo: odustajanje vraća figure i preskače igrača', () => {
  let s = LudoEngine.createGame({ rules: R, seed: 'r', setup: { colors: [0, 1, 2] } });
  s = act(s, { type: 'start', at: 0 }).s;
  const { s: n, ev } = act(s, { type: 'resign', at: 5, seat: 0 });
  assert.ok(ev.some((e) => e.type === 'resigned'));
  assert.equal(n.current, 1);
  const { s: e } = act(n, { type: 'resign', at: 6, seat: 2 });
  assert.equal(e.status, 'ended');
  const res = LudoEngine.getResult(e)!;
  assert.equal(res.winner, 1);
  assert.equal(res.endReason, 'resigned');
});

test('ludo: botovi završe partije, svi potezi ispravni, replay se poklapa', () => {
  const levels: LudoBotLevel[] = ['easy', 'medium', 'hard'];
  for (let i = 0; i < 40; i++) {
    const colors = i % 3 === 0 ? [0, 2] : i % 3 === 1 ? [0, 1, 2] : [0, 1, 2, 3];
    const lv = colors.map((_, k) => levels[(i + k) % 3]!);
    const r = i % 2 ? LUDO_DEFAULT_RULES : LUDO_SOLO_RULES;
    const g = playLudoBots(r, `game-${i}`, colors, lv);
    assert.equal(g.state.status, 'ended');
    assert.equal(g.result.order.length, colors.length);
    const replay: Replay<LudoAction, { colors: number[] }> = {
      gameId: 'ludo', engineVersion: LUDO_ENGINE_VERSION, matchId: 'm', playerId: 'p', ruleSetId: 'r', rulesVersion: 1, rulesHash: '', seed: `game-${i}`,
      setup: { colors }, setupHash: '', actions: g.actions, claimedResult: g.result,
    };
    const v = verifyReplay(LudoEngine, replay, r, (a, b) => JSON.stringify(a) === JSON.stringify(b));
    assert.ok(v.valid, `replay ${i}: ${!v.valid ? v.reason : ''}`);
  }
});

test('ludo: težak bot pobjeđuje laganog češće', () => {
  let hard = 0;
  const N = 120;
  for (let i = 0; i < N; i++) {
    const first = i % 2;
    const lv: LudoBotLevel[] = first ? ['hard', 'easy'] : ['easy', 'hard'];
    const g = playLudoBots(LUDO_SOLO_RULES, `duel-${i}`, [0, 2], lv);
    if (lv[g.result.winner] === 'hard') hard++;
  }
  assert.ok(hard / N > 0.6, `težak ${hard}/${N}`);
});

test('ludo: opasnost polja broji tuđe figure iza', () => {
  // ljubičasta (start 10) na p=28 = polje 38; zelena na polju 1 (p 1): razlika 3 → opasno
  const s = table(R, [0, 1], [[1, IN_BASE, IN_BASE, IN_BASE], [28, IN_BASE, IN_BASE, IN_BASE]], 1);
  assert.equal(ludoDanger(s, 0, 1), 1);
  assert.equal(ludoDanger(s, 0, 20), 0);
  // tuđi start sa figurama u kolibi
  assert.equal(ludoDanger(s, 0, 10), 0.5);
});

test('ludo: kad igrač završi, a ostali su botovi, partija se završi (botovi po napretku)', () => {
  const pieces = [[43, 42, 41, 39], [10, IN_BASE, IN_BASE, IN_BASE], [20, 3, IN_BASE, IN_BASE]];
  // bez botova u setupu: igra se do kraja
  const plain = act(table(R, [0, 1, 2], pieces, 1), { type: 'move', at: 1, seat: 0, piece: 3 }).s;
  assert.equal(plain.status, 'playing');
  // setup.bots = [1, 2]: igrač je stigao, kraj odmah; drugi je bot sa više pređenih polja
  const withBots = { ...table(R, [0, 1, 2], pieces, 1), bots: [1, 2] };
  const { s, ev } = act(withBots, { type: 'move', at: 1, seat: 0, piece: 3 });
  assert.equal(s.status, 'ended');
  assert.ok(ev.some((e) => e.type === 'ended'));
  const res = LudoEngine.getResult(s)!;
  assert.deepEqual(res.order, [0, 2, 1]);
  assert.deepEqual(res.places, [1, 3, 2]);
  // poredak botova: prvo figure u kućici, pa pređena polja (bot sa 1 u kućici je ispred bota sa dalekom figurom)
  const homeFirst = { ...table(R, [0, 1, 2], [[43, 42, 41, 39], [38, 37, 36, IN_BASE], [40, IN_BASE, IN_BASE, IN_BASE]], 1), bots: [1, 2] };
  assert.deepEqual(LudoEngine.getResult(act(homeFirst, { type: 'move', at: 1, seat: 0, piece: 3 }).s)!.order, [0, 2, 1]);
  // createGame prima setup.bots (bez duplikata i mjesta van stola)
  assert.deepEqual(LudoEngine.createGame({ rules: R, seed: 'b', setup: { colors: [0, 2], bots: [1, 1, 5] } }).bots, [1]);
});
