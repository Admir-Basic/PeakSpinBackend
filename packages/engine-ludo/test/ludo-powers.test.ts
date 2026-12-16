import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LUDO_DEFAULT_RULES, LUDO_SOLO_RULES, LudoRulesSchema, withLudoPowers, type LudoPower, type LudoRules } from '@peakspin/rules-schema';
import { verifyReplay, type Replay } from '@peakspin/engine-core';
import { IN_BASE, LUDO_ENGINE_VERSION, LudoEngine, ludoBoard, ludoDie, ludoMoves, ludoPowerOptions, type LudoAction, type LudoEvent, type LudoState } from '@peakspin/engine-ludo';
import { playLudoBots, type LudoBotLevel } from '@peakspin/bots';

// Zabava (PLAN A16.8 faza 4): "?" polja i pojačanja

const FUN = withLudoPowers(LUDO_SOLO_RULES);

function act(s: LudoState, a: LudoAction): { s: LudoState; ev: LudoEvent[] } {
  const r = LudoEngine.applyAction(s, a);
  if (!r.ok) throw new Error(`odbijeno: ${r.error.code}`);
  return { s: r.state, ev: r.events };
}
const code = (s: LudoState, a: LudoAction) => {
  const r = LudoEngine.applyAction(s, a);
  return r.ok ? 'OK' : r.error.code;
};
/** sto sa ručno postavljenim figurama, "?" poljima i džepovima */
function table(o: { rules?: LudoRules; colors?: number[]; pieces: number[][]; dice?: number; current?: number; fields?: number[]; pockets?: LudoPower[][]; seed?: string }): LudoState {
  const colors = o.colors ?? [0, 2];
  const s = LudoEngine.createGame({ rules: o.rules ?? FUN, seed: o.seed ?? 's', setup: { colors } });
  return {
    ...s,
    status: 'playing',
    pieces: o.pieces.map((p) => [...p]),
    current: o.current ?? 0,
    phase: o.dice ? 'move' : 'roll',
    dice: o.dice ?? null,
    triesLeft: 1,
    turns: 1,
    powerFields: o.fields ?? [],
    pockets: o.pockets ?? colors.map(() => []),
    // zamke (v5) se ovdje ne testiraju
    traps: [],
  };
}
/** seed kod kojeg je bacanje broj `k` jednako `v` */
function seedWith(k: number, v: number): string {
  for (let i = 0; i < 5000; i++) if (ludoDie(`p-${i}`, k) === v) return `p-${i}`;
  throw new Error('nema seeda');
}

test('ludo zabava: isključeno nema polja ni pojačanja, stara pravila dobiju zadano', () => {
  const s = LudoEngine.createGame({ rules: LUDO_SOLO_RULES, seed: 'x', setup: { colors: [0, 2] } });
  assert.deepEqual(s.powerFields, []);
  const { powers: _p, ...old } = LUDO_DEFAULT_RULES;
  const parsed = LudoRulesSchema.parse(old);
  assert.equal(parsed.powers.enabled, false);
  assert.deepEqual(parsed.powers.list, ['shield', 'reroll', 'exit', 'freeze']);
  const t = table({ rules: LUDO_SOLO_RULES, pieces: [[5, -1, -1, -1], [-1, -1, -1, -1]], pockets: [['shield'], []] });
  assert.equal(code(t, { type: 'power', at: 1, seat: 0, power: 'shield', piece: 0 }), 'NO_POWERS');
  assert.equal(LUDO_ENGINE_VERSION, 5);
});

test('ludo zabava: "?" polja su ista za isti seed, nisu na startovima', () => {
  const b = ludoBoard('plus');
  const a = LudoEngine.createGame({ rules: FUN, seed: 'polja', setup: { colors: [0, 1, 2, 3] } });
  const c = LudoEngine.createGame({ rules: FUN, seed: 'polja', setup: { colors: [0, 1, 2, 3] } });
  assert.equal(a.powerFields.length, FUN.powers.fields);
  assert.deepEqual(a.powerFields, c.powerFields);
  assert.equal(new Set(a.powerFields).size, a.powerFields.length);
  for (const f of a.powerFields) assert.ok(!b.starts.includes(f) && f >= 0 && f < b.track);
});

test('ludo zabava: figura na "?" uzme pojačanje i nikne novo polje; pun džep ostavi polje', () => {
  let t = table({ pieces: [[2, -1, -1, -1], [-1, -1, -1, -1]], dice: 3, fields: [5, 17] });
  const { s, ev } = act(t, { type: 'move', at: 1, seat: 0, piece: 0 });
  const picked = ev.find((e) => e.type === 'powerPicked');
  assert.ok(picked && picked.type === 'powerPicked' && picked.field === 5);
  assert.equal(s.pockets[0]!.length, 1);
  assert.ok(!s.powerFields.includes(5));
  assert.equal(s.powerFields.length, 2, 'novo polje umjesto uzetog');
  assert.ok(ev.some((e) => e.type === 'powerSpawned'));
  assert.equal(s.stats[0]!.picked, 1);

  t = table({ pieces: [[2, -1, -1, -1], [-1, -1, -1, -1]], dice: 3, fields: [5], pockets: [['reroll', 'freeze'], []] });
  const full = act(t, { type: 'move', at: 1, seat: 0, piece: 0 }).s;
  assert.deepEqual(full.powerFields, [5], 'pun džep: polje ostaje');
  assert.equal(full.pockets[0]!.length, 2);
});

test('ludo zabava: štit čuva figuru do sljedećeg poteza vlasnika', () => {
  // zelena (0) na polju 12, žuta (2, start 20) figura na napretku 30 = apsolutno 10, baca 2
  let t = table({ pieces: [[12, -1, -1, -1], [30, -1, -1, -1]], pockets: [['shield'], []] });
  assert.equal(code(t, { type: 'power', at: 1, seat: 0, power: 'shield', piece: 1 }), 'BAD_PIECE', 'figura u kolibi ne dobija štit');
  let s = act(t, { type: 'power', at: 1, seat: 0, power: 'shield', piece: 0 }).s;
  assert.equal(s.shield[0], 0);
  assert.deepEqual(s.pockets[0], []);
  // žuta na potezu sa bacanjem 2 ne može stati na zelenu pod štitom
  const yellow = { ...s, current: 1, phase: 'move' as const, dice: 2 };
  assert.deepEqual(ludoMoves(yellow, 1, 2), []);
  assert.deepEqual(ludoMoves({ ...yellow, shield: [null, null] }, 1, 2), [0], 'bez štita bi jela');
  // štit ističe kad zelena ponovo dođe na potez
  s = { ...s, current: 1, phase: 'roll', dice: null };
  const seed = seedWith(s.rollCount, 1);
  s = { ...s, seed, rules: s.rules };
  const r = act(s, { type: 'roll', at: 2, seat: 1 });
  const after = r.s.phase === 'move' ? act(r.s, { type: 'move', at: 3, seat: 1, piece: 0 }) : r;
  assert.equal(after.s.current, 0);
  assert.equal(after.s.shield[0], null);
  assert.ok(after.ev.some((e) => e.type === 'shieldEnded'));
});

test('ludo zabava: ponovo baci odbaci bacanje i baci sljedeće', () => {
  const t = table({ pieces: [[3, -1, -1, -1], [-1, -1, -1, -1]], dice: 1, pockets: [['reroll'], []] });
  assert.equal(code({ ...t, phase: 'roll', dice: null }, { type: 'power', at: 1, seat: 0, power: 'reroll' }), 'WRONG_PHASE');
  const { s, ev } = act(t, { type: 'power', at: 1, seat: 0, power: 'reroll' });
  const rolled = ev.find((e) => e.type === 'rolled');
  assert.ok(rolled && rolled.type === 'rolled' && rolled.value === ludoDie(t.seed, t.rollCount));
  assert.equal(s.rollCount, t.rollCount + 1);
  assert.equal(code(s, { type: 'power', at: 2, seat: 0, power: 'reroll' }), 'NO_POWER');
});

test('ludo zabava: izlazak bez šestice jede figuru na startu, jedno pojačanje po potezu', () => {
  // žuta figura stoji na zelenom startu (apsolutno 0 = napredak 20 žute)
  const t = table({ pieces: [[-1, -1, -1, -1], [20, -1, -1, -1]], pockets: [['exit', 'freeze'], []] });
  const { s, ev } = act(t, { type: 'power', at: 1, seat: 0, power: 'exit' });
  assert.equal(s.pieces[0]![0], 0);
  assert.equal(s.pieces[1]![0], IN_BASE);
  assert.ok(ev.some((e) => e.type === 'captured'));
  assert.equal(s.phase, 'roll', 'poslije izlaska se baca');
  assert.equal(s.triesLeft, 1);
  assert.equal(code(s, { type: 'power', at: 2, seat: 0, power: 'freeze', target: 1 }), 'POWER_USED');
  // svoja figura na startu: izlazak nije moguć
  const blocked = table({ pieces: [[0, -1, -1, -1], [-1, -1, -1, -1]], pockets: [['exit'], []] });
  assert.equal(code(blocked, { type: 'power', at: 1, seat: 0, power: 'exit' }), 'ILLEGAL_MOVE');
});

test('ludo zabava: zaleđen protivnik preskače potez, ne dva puta zaredom', () => {
  const t = table({ pieces: [[5, -1, -1, -1], [25, -1, -1, -1]], pockets: [['freeze', 'freeze'], []] });
  assert.equal(code(t, { type: 'power', at: 1, seat: 0, power: 'freeze', target: 0 }), 'BAD_TARGET');
  let s = act(t, { type: 'power', at: 1, seat: 0, power: 'freeze', target: 1 }).s;
  assert.equal(s.frozen[1], true);
  // zelena baca 1 (bez šestice): potez ide dalje, žuta preskače, opet zelena
  s = { ...s, seed: seedWith(s.rollCount, 1) };
  const r = act(s, { type: 'roll', at: 2, seat: 0 });
  const after = r.s.phase === 'move' ? act(r.s, { type: 'move', at: 3, seat: 0, piece: 0 }) : r;
  assert.ok(after.ev.some((e) => e.type === 'skipped' && e.seat === 1));
  assert.equal(after.s.current, 0);
  assert.equal(after.s.skipped[1], true);
  assert.equal(code(after.s, { type: 'power', at: 4, seat: 0, power: 'freeze', target: 1 }), 'BAD_TARGET', 'ne dva puta zaredom');
  assert.deepEqual(ludoPowerOptions(after.s), []);
});

test('ludo zabava: botovi koriste pojačanja, partije završe, replay se poklapa', () => {
  const levels: LudoBotLevel[] = ['easy', 'medium', 'hard'];
  let used = 0;
  let picked = 0;
  for (let i = 0; i < 30; i++) {
    const colors = i % 3 === 0 ? [0, 2] : i % 3 === 1 ? [0, 1, 2] : [0, 1, 2, 3];
    const lv = colors.map((_, k) => levels[(i + k) % 3]!);
    const r = withLudoPowers(i % 2 ? LUDO_DEFAULT_RULES : LUDO_SOLO_RULES);
    const g = playLudoBots(r, `fun-${i}`, colors, lv);
    assert.equal(g.state.status, 'ended');
    used += g.result.stats.reduce((a, x) => a + x.powers, 0);
    picked += g.result.stats.reduce((a, x) => a + x.picked, 0);
    const replay: Replay<LudoAction, { colors: number[] }> = {
      gameId: 'ludo', engineVersion: LUDO_ENGINE_VERSION, matchId: 'm', playerId: 'p', ruleSetId: 'r', rulesVersion: 1, rulesHash: '', seed: `fun-${i}`,
      setup: { colors }, setupHash: '', actions: g.actions, claimedResult: g.result,
    };
    const v = verifyReplay(LudoEngine, replay, r, (a, b) => JSON.stringify(a) === JSON.stringify(b));
    assert.ok(v.valid, `replay ${i}: ${!v.valid ? v.reason : ''}`);
  }
  assert.ok(picked > 30, `uzeto ${picked}`);
  assert.ok(used > 20, `iskorišteno ${used}`);
});
