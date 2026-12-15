import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BLOCKFIT_DEFAULT_RULES, BLOCKFIT_RACE_RULES, BLOCKFIT_ZEN_RULES, BlockFitRulesSchema, type BlockFitRules } from '@peakspin/rules-schema';
import { verifyReplay } from '@peakspin/engine-core';
import {
  BLOCKFIT_ENGINE_VERSION,
  BlockFitEngine,
  SHAPES,
  anyFits,
  clearPoints,
  dealTray,
  fits,
  previewClear,
  shapeCells,
  type BlockFitAction,
  type BlockFitEvent,
  type BlockFitState,
} from '@peakspin/engine-blockfit';
import { playBlockFitBot } from '@peakspin/bots';

const R = BLOCKFIT_DEFAULT_RULES;
const shapeId = (id: string) => SHAPES.findIndex((s) => s.id === id);

function act(s: BlockFitState, a: BlockFitAction) {
  const r = BlockFitEngine.applyAction(s, a);
  if (!r.ok) throw new Error(`odbijeno: ${r.error.code}`);
  return { s: r.state, ev: r.events };
}
const code = (s: BlockFitState, a: BlockFitAction) => {
  const r = BlockFitEngine.applyAction(s, a);
  assert.equal(r.ok, false);
  return !r.ok ? r.error.code : '';
};
const has = <T extends BlockFitEvent['type']>(ev: BlockFitEvent[], type: T) => ev.find((e): e is Extract<BlockFitEvent, { type: T }> => e.type === type);
const started = (rules: BlockFitRules = R, seed = 'test') => act(BlockFitEngine.createGame({ rules, seed, setup: {} }), { type: 'start', at: 0 }).s;

/** stanje sa zadanom tablom i ladicom (za testove pravila) */
function withBoard(rows: string[], tray: string[], rules: BlockFitRules = R): BlockFitState {
  const s = started(rules);
  const size = s.size;
  const board = new Array<number>(size * size).fill(0);
  rows.forEach((row, y) => [...row].forEach((ch, x) => ch !== '.' && (board[y * size + x] = 3)));
  return { ...s, board, tray: tray.map((id) => ({ shape: shapeId(id), color: SHAPES[shapeId(id)]!.color })) };
}

test('slagalica: pravila prolaze šemu, oblici su ispravni', () => {
  assert.ok(BlockFitRulesSchema.safeParse(R).success);
  assert.ok(BlockFitRulesSchema.safeParse(BLOCKFIT_ZEN_RULES).success);
  assert.ok(BlockFitRulesSchema.safeParse(BLOCKFIT_RACE_RULES).success);
  const ids = new Set(SHAPES.map((s) => s.id));
  assert.equal(ids.size, SHAPES.length, 'id-jevi oblika su jedinstveni');
  for (let i = 0; i < SHAPES.length; i++) {
    const cells = shapeCells(i);
    assert.ok(cells.length >= 1 && cells.length <= 9, SHAPES[i]!.id);
    assert.ok(SHAPES[i]!.color >= 1 && SHAPES[i]!.color <= 7);
  }
  assert.equal(BLOCKFIT_ENGINE_VERSION, 3);
});

test('slagalica: start dijeli tri komada, ista partija za isti seed', () => {
  const a = started(R, 'abc');
  const b = started(R, 'abc');
  const c = started(R, 'xyz');
  assert.equal(a.tray.length, 3);
  assert.deepEqual(a.tray, b.tray);
  assert.equal(a.board.length, 64);
  assert.ok(a.board.every((x) => x === 0));
  assert.notDeepEqual([a.tray, started(R, 'abc2').tray], [c.tray, c.tray]);
});

test('slagalica: postavljanje, pogrešno mjesto i prazno mjesto ladice se odbijaju', () => {
  let s = withBoard(['x.......'], ['o2', 'dot', 'i3h']);
  assert.equal(code(s, { type: 'place', at: 10, slot: 0, x: 0, y: 0 }), 'NO_FIT');
  assert.equal(code(s, { type: 'place', at: 10, slot: 0, x: 7, y: 0 }), 'NO_FIT');
  assert.equal(code(s, { type: 'place', at: 10, slot: 5, x: 0, y: 0 }), 'BAD_SLOT');
  const r = act(s, { type: 'place', at: 10, slot: 0, x: 1, y: 0 });
  s = r.s;
  assert.equal(s.tray[0], null);
  assert.equal(s.cells, 4);
  assert.equal(s.score, 4 * R.scoring.perCell);
  assert.equal(code(s, { type: 'place', at: 20, slot: 0, x: 4, y: 4 }), 'EMPTY_SLOT');
  assert.equal(code(s, { type: 'place', at: 5, slot: 1, x: 4, y: 4 }), 'TIME_ORDER');
});

test('slagalica: pun red i kolona nestaju zajedno, više linija = bonus', () => {
  // red 0 ima 7 kocki (rupa na x = 3), kolona 3 ima 7 kocki (rupa na y = 0): jedna kocka puni oboje
  const rows = ['xxx.xxxx', '...x....', '...x....', '...x....', '...x....', '...x....', '...x....', '...x....'];
  const s = withBoard(rows, ['dot', 'i2h', 'i2h']);
  const { s: n, ev } = act(s, { type: 'place', at: 10, slot: 0, x: 3, y: 0 });
  const c = has(ev, 'cleared');
  assert.ok(c);
  assert.deepEqual(c.rows, [0]);
  assert.deepEqual(c.cols, [3]);
  assert.equal(c.cells.length, 15);
  assert.equal(n.lines, 2);
  assert.equal(c.points, clearPoints(R, 2, 1));
  assert.equal(c.points, R.scoring.perLine * 2 + R.scoring.multiBonus * 2);
  assert.ok(n.board.every((x) => x === 0));
  assert.ok(has(ev, 'perfectClear'), 'tabla je prazna');
  assert.equal(n.score, 1 + c.points + R.scoring.perfectClear);
});

test('slagalica: niz raste dok se čisti, a prekida ga postavljanje bez čišćenja', () => {
  const rows = ['xxxxxxx.', 'xxxxxxx.', '........', '........', '........', '........', '........', 'x.......'];
  let s = withBoard(rows, ['dot', 'dot', 'dot']);
  let r = act(s, { type: 'place', at: 10, slot: 0, x: 7, y: 0 });
  assert.equal(r.s.combo, 1);
  assert.equal(has(r.ev, 'combo'), undefined);
  r = act(r.s, { type: 'place', at: 20, slot: 1, x: 7, y: 1 });
  assert.equal(r.s.combo, 2);
  assert.equal(has(r.ev, 'combo')?.combo, 2);
  assert.equal(has(r.ev, 'cleared')?.points, clearPoints(R, 1, 2));
  assert.equal(r.s.maxCombo, 2);
  r = act(r.s, { type: 'place', at: 30, slot: 2, x: 4, y: 4 });
  assert.equal(r.s.combo, 0);
  // ladica je prazna: dolaze nova tri komada
  assert.ok(has(r.ev, 'trayDealt'));
  assert.equal(r.s.tray.filter(Boolean).length, 3);
  s = r.s;
  assert.equal(s.trays, 2);
});

test('slagalica: kraj kad nijedan komad ne staje; Zen umjesto kraja daje nova tri', () => {
  // tabla puna osim jednog polja u uglu i dijagonale (nijedna linija nije puna); ostaje samo komad 3 × 3
  const rows = ['.xxxxxxx', 'x.xxxxxx', 'xx.xxxxx', 'xxx.xxxx', 'xxxx.xxx', 'xxxxx.xx', 'xxxxxx.x', 'xxxxxxx.'];
  const s = withBoard(rows, ['dot', 'o3', 'o3'], { ...R, pieces: { ...R.pieces, assist: false } });
  const { s: n, ev } = act(s, { type: 'place', at: 10, slot: 0, x: 0, y: 0 });
  assert.equal(n.status, 'ended');
  assert.equal(n.endReason, 'noMoves');
  assert.equal(has(ev, 'ended')?.reason, 'noMoves');
  assert.equal(BlockFitEngine.getResult(n)?.endReason, 'noMoves');

  const z = withBoard(rows, ['dot', 'o3', 'o3'], BLOCKFIT_ZEN_RULES);
  const zr = act(z, { type: 'place', at: 10, slot: 0, x: 0, y: 0 });
  assert.equal(zr.s.status, 'playing');
  assert.equal(zr.s.refills, 1);
  assert.equal(has(zr.ev, 'trayDealt')?.refill, true);
  assert.ok(anyFits(zr.s), 'Zen: bar jedan novi komad staje');
});

test('slagalica: pomoć (assist) daje bar jedan komad koji staje', () => {
  const rows = ['.xxxxxxx', 'x.xxxxxx', 'xx.xxxxx', 'xxx.xxxx', 'xxxx.xxx', 'xxxxx.xx', 'xxxxxx.x', 'xxxxxxx.'];
  const s = withBoard(rows, []);
  for (let n = 0; n < 40; n++) {
    const tray = dealTray(R, `seed${n}`, 3, s.board, s.size, false);
    assert.ok(tray.some((p) => fits(s.board, s.size, p.shape, 0, 0) || s.board.some((_, i) => fits(s.board, s.size, p.shape, i % 8, Math.floor(i / 8)))));
  }
});

test('slagalica: sat završava partiju (utrka), predaja i kraj utrke', () => {
  const s = started(BLOCKFIT_RACE_RULES);
  assert.equal(s.timeLimitMs, 180_000);
  const t = act(s, { type: 'tick', at: 180_000 });
  assert.equal(t.s.endReason, 'timeUp');
  assert.equal(code(t.s, { type: 'tick', at: 180_001 }), 'ENDED');
  assert.equal(act(started(), { type: 'forfeit', at: 5 }).s.endReason, 'forfeit');
  assert.equal(act(started(), { type: 'raceEnd', at: 5 }).s.endReason, 'raceEnded');
});

test('slagalica: pregled čišćenja dok se komad drži iznad table', () => {
  const s = withBoard(['xxxxxx..'], ['i2h']);
  assert.deepEqual(previewClear(s.board, s.size, shapeId('i2h'), 6, 0), { rows: [0], cols: [] });
  assert.deepEqual(previewClear(s.board, s.size, shapeId('i2h'), 5, 0), { rows: [], cols: [] });
});

test('slagalica: bot odigra partiju, a replay daje isti rezultat', () => {
  const { actions, result, state } = playBlockFitBot(R, 'bot-1', { maxMoves: 400 });
  assert.ok(result);
  assert.ok(state.placed > 20, `bot je postavio ${state.placed}`);
  assert.ok(state.lines > 5, `bot je očistio ${state.lines}`);
  const verdict = verifyReplay(
    BlockFitEngine,
    { gameId: 'blockfit', engineVersion: BLOCKFIT_ENGINE_VERSION, matchId: 'm', playerId: 'p', ruleSetId: 'r', rulesVersion: 1, rulesHash: '', seed: 'bot-1', setup: {}, setupHash: '', actions, claimedResult: result },
    R,
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  );
  assert.equal(verdict.valid, true);
});

// ─────────────────────────── kampanja: prepreke, cilj, boosteri (faza 5) ───────────────────────────

/** pravila sa početnom tablom i izmjenama; ladica se postavi ručno */
function level(rows: string[], tray: string[], patch: Partial<BlockFitRules> = {}): BlockFitState {
  const rules = BlockFitRulesSchema.parse({ ...R, ...patch, start: { rows } });
  const s = started(rules);
  return { ...s, tray: tray.map((id) => ({ shape: shapeId(id), color: SHAPES[shapeId(id)]!.color })) };
}
const E = '........';

test('slagalica prepreke: početna tabla, led treba dva čišćenja, zlato i ključ sa lokotom', () => {
  // red 0: 7 kocki i led; dot na (7,0)... ne: led je na (0,0), prazno (7,0)
  let s = level(['I111111.', 'L.......', 'K222222.', E, E, E, E, E], ['dot', 'dot', 'dot']);
  assert.equal(s.obstaclesStart, 3);
  let r = act(s, { type: 'place', at: 10, slot: 0, x: 7, y: 0 });
  assert.ok(has(r.ev, 'iceCracked'));
  assert.equal(r.s.board[0], 10, 'napukao led ostaje');
  assert.deepEqual(has(r.ev, 'cleared')!.cells.length, 7);
  // red sa ključem: ključ nestane, lokot postane kamen
  r = act(r.s, { type: 'place', at: 20, slot: 1, x: 7, y: 2 });
  assert.ok(has(r.ev, 'keyCollected'));
  assert.deepEqual(has(r.ev, 'unlocked')!.cells, [8]);
  assert.equal(r.s.board[8], 8);
  s = r.s;
  assert.equal(BlockFitEngine.getResult(s), null);
  // zlato
  const g = act(level(['G111111.', E, E, E, E, E, E, E], ['dot', 'dot', 'dot']), { type: 'place', at: 5, slot: 0, x: 7, y: 0 });
  assert.equal(g.s.goldCollected, 1);
  assert.equal(has(g.ev, 'goldCollected')!.points, R.obstacles.goldPoints);
});

test('slagalica prepreke: lokot ostaje dok ima ključa, pa linija kroz lokot ne čisti lokot', () => {
  const s = level(['L111111.', E, E, '.......K', E, E, E, E], ['dot', 'dot', 'dot']);
  const r = act(s, { type: 'place', at: 10, slot: 0, x: 7, y: 0 });
  assert.equal(r.s.board[0], 14, 'lokot je ostao');
  assert.equal(has(r.ev, 'cleared')!.cells.length, 7);
  // red sa samim lokotom nije pun, pa se ne čisti ponovo sam od sebe
  const r2 = act(r.s, { type: 'place', at: 20, slot: 1, x: 3, y: 5 });
  assert.equal(has(r2.ev, 'cleared'), undefined);
});

test('slagalica prepreke: bomba odbrojava komade i eksplodira; čišćenje je gasi; cilj završava partiju', () => {
  const rules = { obstacles: { bombMoves: 2, goldPoints: 50 } };
  let s = level(['B111111.', E, E, E, E, E, E, E], ['dot', 'dot', 'dot'], rules);
  assert.equal(s.bombLeft, 2);
  let r = act(s, { type: 'place', at: 10, slot: 0, x: 0, y: 5 });
  assert.equal(has(r.ev, 'bombTick')!.left, 1);
  r = act(r.s, { type: 'place', at: 20, slot: 1, x: 1, y: 5 });
  assert.ok(has(r.ev, 'bombExploded'));
  assert.equal(r.s.endReason, 'exploded');
  // ugašena bomba + cilj "ukloni prepreke" = pobjeda
  s = level(['B111111.', E, E, E, E, E, E, E], ['dot', 'dot', 'dot'], { ...rules, target: { score: 0, lines: 0, obstacles: true } });
  r = act(s, { type: 'place', at: 10, slot: 0, x: 7, y: 0 });
  assert.ok(has(r.ev, 'bombDefused'));
  assert.equal(r.s.endReason, 'target');
  const res = BlockFitEngine.getResult(r.s)!;
  assert.equal(res.targetReached, true);
  assert.equal(res.obstaclesLeft, 0);
});

test('slagalica: ograničenje komada i boss kamenje', () => {
  let s = level([], ['dot', 'dot', 'dot'], { limits: { pieces: 2 }, target: { score: 0, lines: 5, obstacles: false } });
  let r = act(s, { type: 'place', at: 10, slot: 0, x: 0, y: 0 });
  r = act(r.s, { type: 'place', at: 20, slot: 1, x: 2, y: 0 });
  assert.equal(r.s.endReason, 'outOfPieces');
  assert.equal(BlockFitEngine.getResult(r.s)!.targetReached, false);
  s = level([], ['dot', 'dot', 'dot'], { boss: { stoneEvery: 2, stones: 3 } });
  r = act(s, { type: 'place', at: 10, slot: 0, x: 0, y: 0 });
  assert.equal(has(r.ev, 'stonesDropped'), undefined);
  r = act(r.s, { type: 'place', at: 20, slot: 1, x: 2, y: 0 });
  const st = has(r.ev, 'stonesDropped')!;
  assert.equal(st.cells.length, 3);
  for (const i of st.cells) assert.equal(r.s.board[i], 8);
});

test('slagalica boosteri: vrati potez, čekić, nova tri; zaglavljena partija čeka booster', () => {
  const on = { boosters: { enabled: true, maxPerMatch: { undo: 1, hammer: 1, shuffle: 1 } } };
  assert.equal(code(level([], ['dot', 'dot', 'dot']), { type: 'useBooster', at: 1, booster: 'shuffle' }), 'BOOSTERS_OFF');
  let s = level([], ['dot', 'o2', 'dot'], on);
  assert.equal(code(s, { type: 'useBooster', at: 1, booster: 'undo' }), 'NOTHING_TO_UNDO');
  let r = act(s, { type: 'place', at: 10, slot: 1, x: 3, y: 3 });
  r = act(r.s, { type: 'useBooster', at: 20, booster: 'undo' });
  assert.equal(r.s.board.filter((c) => c).length, 0);
  assert.equal(r.s.tray[1]!.shape, shapeId('o2'));
  assert.equal(r.s.placed, 0);
  assert.equal(code(r.s, { type: 'useBooster', at: 30, booster: 'undo' }), 'BOOSTER_LIMIT');
  // čekić
  s = level(['1.......', E, E, E, E, E, E, E], ['dot', 'dot', 'dot'], on);
  assert.equal(code(s, { type: 'useBooster', at: 1, booster: 'hammer', x: 3, y: 3 }), 'BAD_CELL');
  r = act(s, { type: 'useBooster', at: 1, booster: 'hammer', x: 0, y: 0 });
  assert.equal(r.s.board[0], 0);
  // zaglavljeno: poslije o2 u gornji lijevi ugao ostanu samo dva para polja (nijedan 2 × 2)
  const full = ['..11111.', '..11111.', ...Array.from({ length: 5 }, () => '12121212'), '..111111'];
  const off = act(level(full, ['o2', 'o2', 'o2']), { type: 'place', at: 5, slot: 0, x: 0, y: 0 });
  assert.equal(off.s.endReason, 'noMoves');
  const st = act(level(full, ['o2', 'o2', 'o2'], on), { type: 'place', at: 5, slot: 0, x: 0, y: 0 });
  assert.equal(st.s.status, 'playing');
  assert.equal(st.s.stuck, true);
  assert.ok(has(st.ev, 'stuck'));
  assert.equal(code(st.s, { type: 'place', at: 6, slot: 1, x: 6, y: 0 }), 'NO_FIT');
  const fin = act(st.s, { type: 'finish', at: 7 });
  assert.equal(fin.s.endReason, 'noMoves');
  // nova tri sa pomoći: bar jedan staje, pa partija ide dalje
  const sh = act(st.s, { type: 'useBooster', at: 7, booster: 'shuffle' });
  assert.equal(sh.s.stuck, false);
  assert.ok(anyFits(sh.s));
  assert.equal(code(level([], ['dot', 'dot', 'dot']), { type: 'finish', at: 1 }), 'NOT_STUCK');
});

test('slagalica dvoboj: dvije linije šalju kamenje, primljeno kamenje pada na prazna polja', () => {
  const on = { versus: { enabled: true, double: 1, triple: 2, quad: 4, perfectClear: 4, comboEvery: 3 } };
  // red 0 i kolona 7 čekaju jedno polje (7,0): dot ih čisti odjednom = 2 linije = 1 kamen
  const col = (y: number) => (y === 0 ? '1111111.' : '.......1');
  let s = level(Array.from({ length: 8 }, (_, y) => col(y)), ['dot', 'dot', 'dot'], on);
  let r = act(s, { type: 'place', at: 10, slot: 0, x: 7, y: 0 });
  assert.equal(has(r.ev, 'attack')!.stones, 1 + 4, 'dvije linije + prazna tabla');
  // jedna linija ne šalje ništa; bez dvoboja nema napada
  s = level(['1111111.', '1.......', E, E, E, E, E, E], ['dot', 'dot', 'dot'], on);
  r = act(s, { type: 'place', at: 10, slot: 0, x: 7, y: 0 });
  assert.equal(has(r.ev, 'attack'), undefined);
  s = level(Array.from({ length: 8 }, (_, y) => col(y)), ['dot', 'dot', 'dot']);
  assert.equal(has(act(s, { type: 'place', at: 10, slot: 0, x: 7, y: 0 }).ev, 'attack'), undefined);
  assert.equal(code(s, { type: 'stones', at: 10, count: 2 }), 'VERSUS_OFF');

  // primljeno kamenje: 3 kamena na prazna polja, ista polja za isti seed
  s = level([], ['dot', 'dot', 'dot'], on);
  assert.equal(code(s, { type: 'stones', at: 10, count: 0 }), 'BAD_COUNT');
  r = act(s, { type: 'stones', at: 10, count: 3 });
  const got = has(r.ev, 'stonesReceived')!;
  assert.equal(got.cells.length, 3);
  for (const i of got.cells) assert.equal(r.s.board[i], 8);
  assert.deepEqual(act(s, { type: 'stones', at: 10, count: 3 }).ev, r.ev);
  assert.equal(r.s.stonesReceived, 3);
  // drugi napad ima svoj tok
  const r2 = act(r.s, { type: 'stones', at: 20, count: 3 });
  assert.notDeepEqual(has(r2.ev, 'stonesReceived')!.cells, got.cells);
  // kad komad više ne staje, partija je gotova (nema boostera u utrci)
  // jedino polje koje ne puni liniju je (0,0), a samo tu staje i2h
  const full = '########';
  s = level(['..######', '.#######', full, full, full, full, full, full], ['i2h'], on);
  r = act({ ...s, tray: [s.tray[0]!, null, null] }, { type: 'stones', at: 30, count: 1 });
  assert.deepEqual(has(r.ev, 'stonesReceived')!.cells, [0]);
  assert.equal(r.s.status, 'ended');
  assert.equal(r.s.endReason, 'noMoves');
});
