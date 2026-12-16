import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LUDO_DEFAULT_RULES, LUDO_SOLO_RULES, LudoRulesSchema, withLudoGrowOff, withLudoPowers, withLudoPowersV5, withLudoTraps, type LudoPower, type LudoRules } from '@peakspin/rules-schema';
import { verifyReplay, type Replay } from '@peakspin/engine-core';
import { IN_BASE, LUDO_ENGINE_VERSION, LudoEngine, asleep, ludoBoard, ludoDie, ludoMoves, ludoPlantFields, ludoPowerOptions, trapAt, type LudoAction, type LudoEvent, type LudoState } from '@peakspin/engine-ludo';
import { ludoBotAction, playLudoBots, type LudoBotLevel } from '@peakspin/bots';

// Zabava (PLAN A16.8 faza 4): "?" polja i pojačanja

// većina testova gleda "?" polja kao do v6 (sva od početka, uzeto odmah nikne ponovo); postepeno (v7) je na dnu
const FUN = withLudoGrowOff(withLudoPowers(LUDO_SOLO_RULES));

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
  assert.deepEqual(parsed.powers.list, ['shield', 'reroll', 'exit', 'freeze', 'bomb', 'bed', 'extra']);
  const t = table({ rules: LUDO_SOLO_RULES, pieces: [[5, -1, -1, -1], [-1, -1, -1, -1]], pockets: [['shield'], []] });
  assert.equal(code(t, { type: 'power', at: 1, seat: 0, power: 'shield', piece: 0 }), 'NO_POWERS');
  assert.equal(LUDO_ENGINE_VERSION, 7);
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

// ── kartice bomba i krevet (engine v6): igrač postavlja zamku na slobodno polje ──

test('ludo bomba i krevet: postavi na slobodno polje, odbij zauzeto, start i "?"', () => {
  const b = ludoBoard('plus');
  // bez zamki iz pravila: postavljena zamka ipak radi
  const rules = withLudoTraps(FUN, false);
  const t = table({ rules, pieces: [[5, -1, -1, -1], [3, -1, -1, -1]], fields: [12], pockets: [['bomb', 'bed'], []] });
  const opts = ludoPowerOptions(t);
  const bomb = opts.find((o) => o.power === 'bomb')!;
  assert.ok(bomb.fields && bomb.fields.length > 0);
  // zelena (boja 0) figura je na polju 5, žuta (boja 2) na 3 od svog starta = apsolutno 23; start 0, 10, 20, 30; "?" na 12
  for (const f of [5, 23, ...b.starts, 12]) assert.equal(bomb.fields!.includes(f), false, `polje ${f}`);
  assert.equal(code(t, { type: 'power', at: 1, seat: 0, power: 'bomb', field: 0 }), 'BAD_FIELD');
  assert.equal(code(t, { type: 'power', at: 1, seat: 0, power: 'bomb' }), 'BAD_FIELD');
  assert.equal(code(t, { type: 'power', at: 1, seat: 0, power: 'bomb', field: 99 }), 'BAD_FIELD');
  const r = act(t, { type: 'power', at: 1, seat: 0, power: 'bomb', field: 25 });
  assert.equal(trapAt(r.s, 25), 'bomb');
  assert.deepEqual(r.s.traps, [{ field: 25, kind: 'bomb', by: 0 }]);
  assert.ok(r.ev.some((e) => e.type === 'powerUsed' && e.power === 'bomb' && e.field === 25));
  assert.ok(r.ev.some((e) => e.type === 'trapSpawned' && e.field === 25 && e.by === 0));
  assert.deepEqual(r.s.pockets[0], ['bed']);
  // jedno pojačanje po potezu
  assert.equal(code(r.s, { type: 'power', at: 2, seat: 0, power: 'bed', field: 26 }), 'POWER_USED');
  assert.equal(ludoPlantFields(r.s).includes(25), false);
});

test('ludo bomba: protivnik nagazi postavljenu bombu, ide u kolibu, nova se ne pojavi', () => {
  const rules = withLudoTraps(FUN, false);
  // žuta (mjesto 1, boja 2) na 3 od starta = apsolutno 23; bomba na 25; žuta baca 2
  let s = table({ rules, pieces: [[5, -1, -1, -1], [3, 0, -1, -1]], pockets: [['bomb'], []] });
  s = act(s, { type: 'power', at: 1, seat: 0, power: 'bomb', field: 25 }).s;
  s = { ...s, current: 1, phase: 'move', dice: 2, powerUsed: false };
  const r = act(s, { type: 'move', at: 2, seat: 1, piece: 0 });
  assert.equal(r.s.pieces[1]![0], IN_BASE);
  assert.ok(r.ev.some((e) => e.type === 'trap' && e.kind === 'bomb' && e.field === 25));
  assert.equal(r.ev.some((e) => e.type === 'trapSpawned'), false);
  assert.deepEqual(r.s.traps, []);
});

test('ludo krevet: postavljen krevet uspava i figuru onoga ko ga je postavio, obične zamke se i dalje obnavljaju', () => {
  // zamke iz pravila uključene: obična zamka nikne nova, postavljena ne
  let s = table({ rules: FUN, pieces: [[5, -1, -1, -1], [-1, -1, -1, -1]], pockets: [['bed'], []] });
  s = { ...s, traps: [{ field: 30 + 5, kind: 'bomb' }] };
  s = act(s, { type: 'power', at: 1, seat: 0, power: 'bed', field: 8 }).s;
  s = { ...s, phase: 'move', dice: 3 };
  const r = act(s, { type: 'move', at: 2, seat: 0, piece: 0 });
  assert.equal(r.s.pieces[0]![0], 8);
  assert.equal(asleep(r.s, 0, 0), true);
  assert.equal(r.ev.some((e) => e.type === 'trapSpawned'), false);
  assert.equal(trapAt(r.s, 35), 'bomb');
});

test('ludo bomba i krevet: planinska staza ih nema, stara lista (v5) ih ne izvlači', () => {
  assert.deepEqual(withLudoPowersV5(FUN).powers.list, ['shield', 'reroll', 'exit', 'freeze']);
  assert.deepEqual(withLudoPowers({ ...FUN, powers: { ...FUN.powers, list: ['shield'] } }).powers.list, ['shield', 'bomb', 'bed', 'extra']);
  const trail: LudoRules = { ...FUN, board: { shape: 'trail' }, trail: { ...FUN.trail, length: 30 } };
  const t = table({ rules: trail, colors: [0, 1], pieces: [[5, -1, -1, -1], [-1, -1, -1, -1]], pockets: [['bomb'], []] });
  assert.deepEqual(ludoPlantFields(t), []);
  assert.equal(code(t, { type: 'power', at: 1, seat: 0, power: 'bomb', field: 8 }), 'BAD_FIELD');
});

test('ludo bot postavi bombu ispred protivnika, a ne ispred svoje figure', () => {
  const rules = withLudoTraps(FUN, false);
  // bot = mjesto 0 (zelena, figura na 30); protivnik žuta (boja 2) na 15 od starta = apsolutno 35
  const s = table({ rules, pieces: [[30, -1, -1, -1], [15, -1, -1, -1]], pockets: [['bomb'], []] });
  for (const level of ['medium', 'hard'] as const) {
    const a = ludoBotAction(s, level, 1, 'bot');
    assert.equal(a.type, 'power');
    const f = (a as { field: number }).field;
    // 1–6 polja ispred žute (36–41 → 36–39 i 0–1; 0 je start), a ne 31–36 ispred svoje (zelena je na 30)
    assert.ok([37, 38, 39, 1].includes(f), `polje ${f}`);
  }
});

test('ludo zabava v6: bot partije sa bombom i krevetom prolaze replay', () => {
  let used = 0;
  for (let i = 0; i < 8; i++) {
    const g = playLudoBots(FUN, `plant-${i}`, [0, 1, 2, 3], ['hard', 'medium', 'easy', 'hard']);
    used += g.actions.filter((a) => a.type === 'power' && (a.power === 'bomb' || a.power === 'bed')).length;
    const replay: Replay<LudoAction, { colors: number[] }> = {
      gameId: 'ludo', engineVersion: LUDO_ENGINE_VERSION, matchId: 'm', playerId: 'p', ruleSetId: 'r', rulesVersion: 1, rulesHash: '', seed: `plant-${i}`,
      setup: { colors: [0, 1, 2, 3] }, setupHash: '', actions: g.actions, claimedResult: g.result,
    };
    const v = verifyReplay(LudoEngine, replay, FUN, (a, b) => JSON.stringify(a) === JSON.stringify(b));
    assert.ok(v.valid, `replay ${i}: ${!v.valid ? v.reason : ''}`);
  }
  assert.ok(used > 0, 'botovi bar nekad postave zamku');
});

// ── Odigraj opet (v6) ──

test('ludo odigraj opet: izvučeno na "?" daje izbor, iskorišteno baca odmah, sačuvano ide u džep', () => {
  const rules = withLudoTraps({ ...FUN, powers: { ...FUN.powers, list: ['extra'] } }, false);
  // zelena na 5, "?" na 8, baca 3 (nije šestica): potez bi prešao na žutu
  const base = table({ rules, pieces: [[5, -1, -1, -1], [3, -1, -1, -1]], fields: [8], dice: 3 });
  const r = act(base, { type: 'move', at: 1, seat: 0, piece: 0 });
  assert.ok(r.ev.some((e) => e.type === 'powerPicked' && e.power === 'extra'));
  assert.ok(r.ev.some((e) => e.type === 'extraOffer' && e.seat === 0));
  assert.equal(r.s.current, 0);
  assert.equal(r.s.offer, true);
  assert.deepEqual(ludoPowerOptions(r.s), [{ power: 'extra' }]);
  // dok traje ponuda nema bacanja
  assert.equal(code(r.s, { type: 'roll', at: 2, seat: 0 }), 'WRONG_PHASE');
  // iskoristi: baca odmah
  const u = act(r.s, { type: 'power', at: 2, seat: 0, power: 'extra' });
  assert.equal(u.s.current, 0);
  assert.equal(u.s.phase, 'roll');
  assert.equal(u.s.offer, false);
  assert.deepEqual(u.s.pockets[0], []);
  assert.ok(u.ev.some((e) => e.type === 'rollAgain' && e.extra));
  assert.equal(code(u.s, { type: 'roll', at: 3, seat: 0 }), 'OK');
  // sačuvaj: karta ostaje, potez ide žutoj
  const p = act(r.s, { type: 'pass', at: 2, seat: 0 });
  assert.equal(p.s.current, 1);
  assert.deepEqual(p.s.pockets[0], ['extra']);
  assert.equal(code(base, { type: 'pass', at: 1, seat: 0 }), 'NO_OFFER');
});

test('ludo odigraj opet iz džepa: poslije poteza još jedno bacanje', () => {
  const rules = withLudoTraps(FUN, false);
  let s = table({ rules, pieces: [[5, -1, -1, -1], [3, -1, -1, -1]], pockets: [['extra'], []] });
  s = act(s, { type: 'power', at: 1, seat: 0, power: 'extra' }).s;
  assert.equal(s.extra, true);
  // bacanje i potez (bez šestice): umjesto žute ponovo zelena
  s = { ...s, phase: 'move', dice: 2 };
  const r = act(s, { type: 'move', at: 2, seat: 0, piece: 0 });
  assert.equal(r.s.current, 0);
  assert.equal(r.s.phase, 'roll');
  assert.equal(r.s.extra, false);
  assert.ok(r.ev.some((e) => e.type === 'rollAgain' && e.extra));
  // drugi put nema: potez ide dalje
  const r2 = act({ ...r.s, phase: 'move', dice: 1 }, { type: 'move', at: 3, seat: 0, piece: 0 });
  assert.equal(r2.s.current, 1);
});

test('ludo odigraj opet: sat poteza za vrijeme ponude sačuva kartu, bot bira', () => {
  const rules = withLudoTraps({ ...LUDO_DEFAULT_RULES, powers: { ...LUDO_DEFAULT_RULES.powers, enabled: true, list: ['extra'] } }, false);
  const base = table({ rules, pieces: [[5, -1, -1, -1], [3, -1, -1, -1]], fields: [8], dice: 3 });
  const r = act(base, { type: 'move', at: 1000, seat: 0, piece: 0 });
  assert.equal(r.s.offer, true);
  const t = act(r.s, { type: 'timeout', at: 1000 + rules.turn.timeSec * 1000, seat: 0 });
  assert.equal(t.s.current, 1);
  assert.deepEqual(t.s.pockets[0], ['extra']);
  assert.equal(ludoBotAction(r.s, 'medium', 2000, 'b').type, 'power');
  const hard = ludoBotAction(r.s, 'hard', 2000, 'b');
  assert.ok(hard.type === 'power' || hard.type === 'pass');
});

// ── postepeno (v7) ──

test('ludo zabava v7: jedno "?" na početku, novo svakih powers.every poteza do powers.fields, uzeto ne nikne odmah', () => {
  const rules = withLudoTraps(withLudoPowers(LUDO_SOLO_RULES), false);
  assert.equal(rules.powers.every, 3);
  const s0 = LudoEngine.createGame({ rules, seed: 'polako', setup: { colors: [0, 1, 2, 3] } });
  assert.equal(s0.powerFields.length, 1);
  let s = act(s0, { type: 'start', at: 0 }).s;
  let at = 0;
  let max = 0;
  for (let i = 0; i < 400 && s.turns < 30; i++) {
    const before = s.powerFields.length;
    const r = LudoEngine.applyAction(s, { type: 'roll', at: (at += 10), seat: s.current });
    s = r.ok ? r.state : act(s, { type: 'move', at: (at += 10), seat: s.current, piece: ludoMoves(s, s.current, s.dice!)[0]! }).s;
    if (s.powerFields.length > before) assert.equal(s.turns % 3, 0);
    max = Math.max(max, s.powerFields.length);
  }
  assert.ok(max > 1 && max <= rules.powers.fields);
  // uzeto polje: novo ne nikne odmah
  const t = table({ rules, pieces: [[2, -1, -1, -1], [-1, -1, -1, -1]], dice: 3, fields: [5, 17] });
  const { s: n, ev } = act(t, { type: 'move', at: 1, seat: 0, piece: 0 });
  assert.ok(ev.some((e) => e.type === 'powerPicked'));
  assert.ok(!ev.some((e) => e.type === 'powerSpawned'));
  assert.deepEqual(n.powerFields, [17]);
});

test('ludo zabava v7: bot partije sa postepenim poljima i zamkama prolaze replay', () => {
  const rules = withLudoPowers(LUDO_SOLO_RULES);
  for (const seed of ['v7-a', 'v7-b']) {
    const g = playLudoBots(rules, seed, [0, 1, 2, 3], ['hard', 'medium', 'easy', 'medium']);
    const replay: Replay<LudoAction, { colors: number[] }> = {
      gameId: 'ludo', engineVersion: LUDO_ENGINE_VERSION, matchId: 'm', playerId: 'p', ruleSetId: 'r', rulesVersion: 1, rulesHash: '', seed,
      setup: { colors: [0, 1, 2, 3] }, setupHash: '', actions: g.actions, claimedResult: g.result,
    };
    const v = verifyReplay(LudoEngine, replay, rules, (a, b) => JSON.stringify(a) === JSON.stringify(b));
    assert.ok(v.valid, `replay ${seed}: ${!v.valid ? v.reason : ''}`);
  }
});
