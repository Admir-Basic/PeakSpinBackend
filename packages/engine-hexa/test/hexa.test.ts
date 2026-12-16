import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HEXA_DEFAULT_RULES, HEXA_RACE_RULES, HEXA_ZEN_RULES, HexaRulesSchema, type HexaRules } from '@peakspin/rules-schema';
import { verifyReplay } from '@peakspin/engine-core';
import {
  HEXA_ENGINE_VERSION,
  HEX_SHAPES,
  HONEY,
  ICE,
  ICE_CRACKED,
  HexaEngine,
  dealHexTray,
  geometryOf,
  hexGeometry,
  hexLinesThrough,
  hexPieceCells,
  hexPreviewClear,
  hexShapeCells,
  hexShapeLayout,
  type HexaAction,
  type HexaEvent,
  type HexaState,
} from '@peakspin/engine-hexa';
import { playHexaBot } from '@peakspin/bots';

const R = HEXA_DEFAULT_RULES;

function act(s: HexaState, a: HexaAction) {
  const r = HexaEngine.applyAction(s, a);
  if (!r.ok) throw new Error(`odbijeno: ${r.error.code}`);
  return { s: r.state, ev: r.events };
}
const code = (s: HexaState, a: HexaAction) => {
  const r = HexaEngine.applyAction(s, a);
  return r.ok ? 'ok' : r.error.code;
};
const started = (rules: HexaRules = R, seed = 's1') => act(HexaEngine.createGame({ rules, seed, setup: {} }), { type: 'start', at: 0 }).s;
const withTray = (s: HexaState, ids: string[]): HexaState => ({ ...s, tray: ids.map((id) => ({ shape: HEX_SHAPES.findIndex((x) => x.id === id), color: 3 })) });

test('geometrija: poluprečnik 4 = 61 polje, 27 redova u tri smjera, 6 susjeda u sredini', () => {
  const g = hexGeometry(4);
  assert.equal(g.cells.length, 61);
  assert.equal(g.lines.length, 27);
  assert.deepEqual([0, 1, 2].map((d) => g.lines.filter((l) => l.dir === d).length), [9, 9, 9]);
  const mid = g.index.get('0,0')!;
  assert.equal(g.neighbors[mid]!.filter((n) => n >= 0).length, 6);
  assert.equal(g.linesOf[mid]!.length, 3);
  // najduži red ima 9 polja
  assert.equal(Math.max(...g.lines.map((l) => l.cells.length)), 9);
  assert.equal(hexGeometry(3).cells.length, 37);
  assert.equal(hexGeometry(5).cells.length, 91);
});

test('oblici: sidro je prvo polje, polja su povezana, nema duplikata', () => {
  const keys = new Set<string>();
  HEX_SHAPES.forEach((s, i) => {
    assert.deepEqual([...hexShapeCells(i)[0]!], [0, 0], s.id);
    const key = JSON.stringify([...s.cells].map((c) => [...c]).sort());
    assert.ok(!keys.has(key), `isti oblik: ${s.id}`);
    keys.add(key);
    const L = hexShapeLayout(i);
    assert.ok(L.w > 0 && L.h > 0);
  });
});

test('postavljanje: zauzme polja, odbije preklapanje i ivicu', () => {
  const g = geometryOf(R);
  let s = withTray(started(), ['d2e', 'd2e', 'mono']);
  const mid = g.index.get('0,0')!;
  s = act(s, { type: 'place', at: 10, slot: 0, cell: mid }).s;
  assert.equal(s.board[mid], 3);
  assert.equal(s.board[g.index.get('1,0')!], 3);
  assert.equal(code(s, { type: 'place', at: 20, slot: 1, cell: mid }), 'NO_FIT');
  // desna ivica reda r = 0 je q = 4: komad od dva ne staje
  assert.equal(code(s, { type: 'place', at: 20, slot: 1, cell: g.index.get('4,0')! }), 'NO_FIT');
  assert.equal(code(s, { type: 'place', at: 20, slot: 0, cell: 0 }), 'EMPTY_SLOT');
});

test('pun red nestaje u sva tri smjera; više redova odjednom daje bonus', () => {
  const g = geometryOf(R);
  for (const dir of [0, 1, 2] as const) {
    const line = g.lines.find((l) => l.dir === dir && l.cells.length === 9)!;
    let s = started();
    const last = line.cells[4]!;
    for (const i of line.cells) if (i !== last) s.board[i] = 1;
    s = withTray(s, ['mono', 'mono', 'mono']);
    const r = act(s, { type: 'place', at: 5, slot: 0, cell: last });
    const cleared = r.ev.find((e): e is Extract<HexaEvent, { type: 'cleared' }> => e.type === 'cleared')!;
    assert.ok(cleared, `smjer ${dir}`);
    assert.equal(cleared.lines.length, 1);
    assert.ok(line.cells.every((i) => r.s.board[i] === 0));
    assert.equal(r.s.lines, 1);
    assert.equal(cleared.points, R.scoring.perLineCell * 9);
  }
  // središte: sva tri reda kroz (0, 0) odjednom
  let s = started();
  const mid = g.index.get('0,0')!;
  for (const li of g.linesOf[mid]!) for (const i of g.lines[li]!.cells) if (i !== mid) s.board[i] = 2;
  s = withTray(s, ['mono', 'mono', 'mono']);
  const r = act(s, { type: 'place', at: 5, slot: 0, cell: mid });
  const cleared = r.ev.find((e): e is Extract<HexaEvent, { type: 'cleared' }> => e.type === 'cleared')!;
  assert.equal(cleared.lines.length, 3);
  assert.equal(cleared.points, R.scoring.perLineCell * 25 + R.scoring.multiBonus * 2 * 3);
  assert.equal(hexPreviewClear(R, s.board, HEX_SHAPES.findIndex((x) => x.id === 'mono'), mid).length, 3);
});

test('prepreke: led treba dva čišćenja, med se skuplja, cvijet se pokriva, cilj završava partiju', () => {
  const rules = HexaRulesSchema.parse({
    ...R,
    board: { radius: 2 },
    start: { rows: ['IH.', 'F...', '.....', '....', '...'] },
    target: { score: 0, lines: 0, honey: 1, flowers: true, obstacles: false },
  });
  const g = geometryOf(rules);
  let s = started(rules);
  assert.equal(s.board[0], ICE);
  assert.equal(s.board[1], HONEY);
  assert.deepEqual(s.flowers, [3]);
  // gornji red: I H . → popuni treće polje
  s = withTray(s, ['mono', 'mono', 'mono']);
  let r = act(s, { type: 'place', at: 1, slot: 0, cell: 2 });
  assert.equal(r.s.board[0], ICE_CRACKED);
  assert.equal(r.s.board[1], 0);
  assert.equal(r.s.honeyCollected, 1);
  assert.ok(r.ev.some((e) => e.type === 'honeyCollected'));
  assert.equal(r.s.status, 'playing');
  // cvijet
  r = act(r.s, { type: 'place', at: 2, slot: 1, cell: 3 });
  assert.ok(r.ev.some((e) => e.type === 'flowerCollected'));
  assert.equal(r.s.status, 'ended');
  assert.equal(r.s.endReason, 'target');
  assert.equal(g.cells.length, 19);
});

test('rupe: nisu dio table ni redova', () => {
  const rules = HexaRulesSchema.parse({ ...R, board: { radius: 2 }, start: { rows: ['x..', '....', '.....', '....', '...'] } });
  const g = geometryOf(rules);
  assert.equal(g.hole[0], true);
  assert.ok(g.lines.every((l) => !l.cells.includes(0)));
  const s = withTray(started(rules), ['mono', 'mono', 'mono']);
  assert.equal(code(s, { type: 'place', at: 1, slot: 0, cell: 0 }), 'NO_FIT');
  assert.equal(hexPieceCells(g, 0, 0), null);
});

test('isti seed = isti komadi; pomoć daje komad koji staje', () => {
  const a = dealHexTray(R, 'x', 3, new Array(61).fill(0), false);
  const b = dealHexTray(R, 'x', 3, new Array(61).fill(0), false);
  assert.deepEqual(a, b);
  const full = new Array(61).fill(1);
  full[30] = 0;
  const t = dealHexTray(R, 'x', 3, full, true);
  assert.equal(HEX_SHAPES[t[0]!.shape]!.id, 'mono');
});

test('boosteri: vrati, čekić, nova tri; zaglavljena partija čeka finish', () => {
  const rules: HexaRules = { ...R, boosters: { enabled: true, maxPerMatch: { undo: 1, hammer: 1, shuffle: 1 } } };
  let s = started(rules);
  const before = s.board.slice();
  const p = HexaEngine.getLegalActions(s)[0]! as Extract<HexaAction, { type: 'place' }>;
  s = act(s, { ...p, at: 1 }).s;
  s = act(s, { type: 'useBooster', at: 2, booster: 'undo' }).s;
  assert.deepEqual(s.board, before);
  assert.equal(code(s, { type: 'useBooster', at: 3, booster: 'undo' }), 'BOOSTER_LIMIT');
  s = act(s, { ...p, at: 3 }).s;
  const filled = s.board.findIndex((c) => c !== 0);
  s = act(s, { type: 'useBooster', at: 4, booster: 'hammer', cell: filled }).s;
  assert.equal(s.board[filled], 0);
  s = act(s, { type: 'useBooster', at: 5, booster: 'shuffle' }).s;
  assert.equal(s.shuffles, 1);
});

test('vrijeme, zen i dvoboj', () => {
  let s = started(HEXA_RACE_RULES);
  s = act(s, { type: 'tick', at: 180_000 }).s;
  assert.equal(s.endReason, 'timeUp');
  // zen: nikad ne završi zbog mjesta
  const z = playHexaBot(HEXA_ZEN_RULES, 'zen', { maxMoves: 150 });
  assert.equal(z.state.endReason, 'forfeit');
  // dvoboj: kamenje na prazna polja
  const v: HexaRules = { ...HEXA_RACE_RULES, versus: { ...HEXA_RACE_RULES.versus, enabled: true } };
  let d = started(v);
  d = act(d, { type: 'stones', at: 10, count: 3 }).s;
  assert.equal(d.stonesReceived, 3);
  assert.equal(code(started(), { type: 'stones', at: 1, count: 1 }), 'VERSUS_OFF');
});

test('bot igra do kraja i replay daje isto (determinizam)', () => {
  const scores: number[] = [];
  for (let k = 0; k < 6; k++) {
    const bot = playHexaBot(R, `b${k}`);
    assert.ok(bot.result);
    scores.push(bot.result!.score);
    const v = verifyReplay(
      HexaEngine,
      { gameId: 'hexa', engineVersion: HEXA_ENGINE_VERSION, matchId: 'm', playerId: 'p', ruleSetId: 'r', rulesVersion: 1, rulesHash: '', seed: `b${k}`, setup: {}, setupHash: '', actions: bot.actions, claimedResult: bot.result },
      R,
      (a, b) => JSON.stringify(a) === JSON.stringify(b),
    );
    assert.equal(v.valid, true);
  }
  // bot treba igrati duže partije (ne završi odmah)
  assert.ok(scores.reduce((a, b) => a + b, 0) / scores.length > 300, `prosjek ${scores}`);
  assert.equal(hexLinesThrough(hexGeometry(4), new Array(61).fill(0), [30]).length, 0);
});

test('prazno saće: komad na praznoj tabli nije "prazno saće", čišćenje postojećih polja jeste (v2)', () => {
  const R3 = HexaRulesSchema.parse({ ...R, board: { ...R.board, radius: 3 } });
  const g = geometryOf(R3);
  // gornji red table poluprečnika 3 ima 4 polja, isto kao komad i4e
  const top = g.lines.find((l) => l.dir === 0 && l.cells.length === 4)!;
  let s = withTray(started(R3), ['i4e', 'mono', 'mono']);
  let r = act(s, { type: 'place', at: 5, slot: 0, cell: top.cells[0]! });
  assert.ok(r.ev.some((e) => e.type === 'cleared'));
  assert.ok(!r.ev.some((e) => e.type === 'perfectClear'));
  assert.equal(r.s.perfectClears, 0);
  // tri polja su već na tabli, zadnje ih očisti: prazno saće
  s = withTray(started(R3), ['mono', 'mono', 'mono']);
  for (const i of top.cells.slice(1)) s.board[i] = 2;
  r = act(s, { type: 'place', at: 5, slot: 0, cell: top.cells[0]! });
  assert.ok(r.ev.some((e) => e.type === 'perfectClear'));
  assert.equal(r.s.perfectClears, 1);
  assert.equal(HEXA_ENGINE_VERSION, 2);
});
