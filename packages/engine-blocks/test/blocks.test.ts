import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BLOCKS_DEFAULT_RULES, BLOCKS_ZEN_RULES, BlocksRulesSchema, type BlocksRules } from '@peakspin/rules-schema';
import { createRng } from '@peakspin/rng';
import { verifyReplay } from '@peakspin/engine-core';
import {
  BLOCK_KINDS,
  BlocksEngine,
  activeCells,
  attackLines,
  dropDistance,
  garbageHole,
  obstaclesLeft,
  fallInterval,
  pieceCells,
  pieceSequence,
  type BlocksAction,
  type BlocksEvent,
  type BlocksState,
} from '@peakspin/engine-blocks';

const R = BLOCKS_DEFAULT_RULES;
const obstaclesLeftOf = (s: BlocksState) => obstaclesLeft(s.board);

function act(s: BlocksState, a: BlocksAction) {
  const r = BlocksEngine.applyAction(s, a);
  if (!r.ok) throw new Error(`odbijeno: ${r.error.code}`);
  return { s: r.state, ev: r.events };
}
const code = (s: BlocksState, a: BlocksAction) => {
  const r = BlocksEngine.applyAction(s, a);
  assert.equal(r.ok, false);
  return !r.ok ? r.error.code : '';
};
const has = <T extends BlocksEvent['type']>(ev: BlocksEvent[], type: T) => ev.find((e): e is Extract<BlocksEvent, { type: T }> => e.type === type);
const started = (rules: BlocksRules = R, seed = 'test') => act(BlocksEngine.createGame({ rules, seed, setup: {} }), { type: 'start', at: 0 }).s;

test('blokovi: pravila prolaze šemu; komadi imaju 4 kocke i 4 okreta', () => {
  assert.ok(BlocksRulesSchema.safeParse(R).success);
  assert.ok(BlocksRulesSchema.safeParse(BLOCKS_ZEN_RULES).success);
  for (const k of BLOCK_KINDS) {
    for (let r = 0; r < 4; r++) assert.equal(new Set(pieceCells(k, r).map((c) => c.join())).size, 4);
    assert.deepEqual(pieceCells(k, 4), pieceCells(k, 0));
  }
});

test('blokovi: vreća od 7 i isti niz za isti seed', () => {
  const seq = pieceSequence('abc', 0, 70);
  for (let b = 0; b < 10; b++) assert.equal(new Set(seq.slice(b * 7, b * 7 + 7)).size, 7);
  assert.deepEqual(pieceSequence('abc', 0, 70), seq);
  assert.notDeepEqual(pieceSequence('xyz', 0, 70), seq);
});

test('blokovi: komad pada po vremenu, a sat smije kucati koliko hoće (isto stanje)', () => {
  const s0 = started();
  const y0 = s0.active!.y;
  const step = fallInterval(R, 1);
  const a = act(s0, { type: 'tick', at: step }).s;
  assert.equal(a.active!.y, y0 + 1);
  // jedan tick na 40 s = mnogo malih tickova do 40 s
  const big = act(s0, { type: 'tick', at: 40_000 }).s;
  let small = s0;
  for (let t = 37; t <= 40_000; t += 37) small = act(small, { type: 'tick', at: t }).s;
  small = act(small, { type: 'tick', at: 40_000 }).s;
  assert.deepEqual(small, big);
  assert.ok(big.pieces >= 1, 'bar jedan komad se zaključao sam');
});

test('blokovi: pomjeranje do zida, okret i bacanje dole', () => {
  let s = started();
  while (BlocksEngine.applyAction(s, { type: 'move', at: 0, dx: -1 }).ok) s = act(s, { type: 'move', at: 0, dx: -1 }).s;
  assert.equal(code(s, { type: 'move', at: 0, dx: -1 }), 'BLOCKED');
  assert.ok(activeCells(s.active!).some(([x]) => x === 0));
  const d = dropDistance(s, s.active!);
  const r = act(s, { type: 'hardDrop', at: 10 });
  assert.equal(r.s.score, d * R.scoring.hardDropPerCell);
  assert.equal(r.s.pieces, 1);
  assert.ok(has(r.ev, 'locked') && has(r.ev, 'spawned'));
});

test('blokovi: pun red se obriše i boduje (× nivo), niz i prazna tabla', () => {
  const s0 = started(R, 'clear');
  const s = { ...s0, board: [...s0.board] };
  const bottom = (s.rows - 1) * s.cols;
  // dno puno osim kolona 3–6; komad I vodoravno u kolone 3–6
  for (let x = 0; x < s.cols; x++) if (x < 3 || x > 6) s.board[bottom + x] = 2;
  s.active = { kind: 'I', rot: 0, x: 3, y: -1 };
  const r = act(s, { type: 'hardDrop', at: 5 });
  const c = has(r.ev, 'cleared')!;
  assert.equal(c.count, 1);
  assert.deepEqual(c.rows, [s.rows - 1]);
  assert.equal(c.perfect, true, 'cijela tabla prazna');
  assert.equal(c.points, R.scoring.single + R.scoring.perfectClear);
  assert.equal(r.s.lines, 1);
  assert.equal(r.s.combo, 0);
  assert.ok(r.s.board.every((v) => v === 0));
});

test('blokovi: čuvaj zamijeni komad jednom po komadu', () => {
  let s = started(R, 'hold');
  const first = s.active!.kind;
  const r = act(s, { type: 'hold', at: 0 });
  s = r.s;
  assert.equal(s.hold, first);
  assert.equal(code(s, { type: 'hold', at: 0 }), 'HOLD_USED');
  s = act(s, { type: 'hardDrop', at: 1 }).s;
  const now = s.active!.kind;
  s = act(s, { type: 'hold', at: 2 }).s;
  assert.equal(s.active!.kind, first);
  assert.equal(s.hold, now);
  assert.equal(code(started({ ...R, pieces: { ...R.pieces, hold: false } }), { type: 'hold', at: 0 }), 'HOLD_DISABLED');
});

test('blokovi: puna tabla završi partiju (topOut), vrijeme (timeUp), cilj redova (target)', () => {
  let s = started(R, 'top');
  for (let i = 0; i < 60 && s.status === 'playing'; i++) s = act(s, { type: 'hardDrop', at: i }).s;
  assert.equal(s.status, 'ended');
  assert.equal(s.endReason, 'topOut');
  assert.equal(code(s, { type: 'tick', at: 100 }), 'ENDED');

  const short: BlocksRules = { ...R, time: { limitSec: 10 } };
  const t = act(started(short), { type: 'tick', at: 10_005 });
  assert.equal(t.s.endReason, 'timeUp');
  assert.equal(BlocksEngine.getResult(t.s)!.durationMs, 10_000);

  // Zen nema vremena: bez poteza se tabla napuni, ali vrijeme ne istekne
  const z = act(started(BLOCKS_ZEN_RULES), { type: 'tick', at: 2_000_000 }).s;
  assert.equal(z.endReason, 'topOut');

  const s0 = started({ ...R, target: { lines: 1 } }, 'target');
  const g = { ...s0, board: [...s0.board] };
  for (let x = 0; x < g.cols; x++) if (x < 3 || x > 6) g.board[(g.rows - 1) * g.cols + x] = 3;
  g.active = { kind: 'I', rot: 0, x: 3, y: -1 };
  const e = act(g, { type: 'hardDrop', at: 5 }).s;
  assert.equal(e.endReason, 'target');
  assert.equal(BlocksEngine.getResult(e)!.targetReached, true);
});

test('blokovi: nasumična partija prolazi replay provjeru', () => {
  const rng = createRng('bot', 1);
  const rules: BlocksRules = { ...R, time: { limitSec: 60 } };
  let s = BlocksEngine.createGame({ rules, seed: 'replay', setup: {} });
  const actions: BlocksAction[] = [];
  const push = (a: BlocksAction) => {
    const r = BlocksEngine.applyAction(s, a);
    if (r.ok) {
      s = r.state;
      actions.push(a);
    }
  };
  push({ type: 'start', at: 0 });
  let at = 0;
  while (s.status === 'playing') {
    at += rng.int(20, 400);
    const legal = BlocksEngine.getLegalActions(s);
    const pick = legal.length ? rng.pick(legal) : { type: 'tick' as const, at };
    push({ ...pick, at } as BlocksAction);
    if (at > 70_000) push({ type: 'tick', at });
  }
  const result = BlocksEngine.getResult(s)!;
  assert.ok(result.pieces > 5);
  const verdict = verifyReplay(
    BlocksEngine,
    { gameId: 'blocks', engineVersion: BlocksEngine.engineVersion, matchId: 'm', playerId: 'p', ruleSetId: 'r', rulesVersion: 1, rulesHash: '', seed: 'replay', setup: {}, setupHash: '', actions, claimedResult: result },
    rules,
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  );
  assert.deepEqual(verdict, { valid: true, result });
});

const VS: BlocksRules = { ...R, versus: { ...R.versus, enabled: true } };

/** Dno puno osim kolona 3–6 i komad I iznad rupe: hardDrop briše `rows` redova (I uspravno za 4). */
function readyToClear(rules: BlocksRules, seed: string, rows: 1 | 4) {
  const s0 = started(rules, seed);
  const s = { ...s0, board: [...s0.board] };
  for (let r = 0; r < rows; r++)
    for (let x = 0; x < s.cols; x++) if (rows === 4 ? x !== 4 : x < 3 || x > 6) s.board[(s.rows - 1 - r) * s.cols + x] = 6;
  s.active = rows === 4 ? { kind: 'I', rot: 1, x: 2, y: -1 } : { kind: 'I', rot: 0, x: 3, y: -1 };
  return s;
}

test('blokovi dvoboj: bez dvoboja sivi redovi se odbijaju; tablica napada', () => {
  assert.equal(code(started(), { type: 'garbage', at: 0, lines: 2 }), 'VERSUS_OFF');
  assert.equal(code(started(VS), { type: 'garbage', at: 0, lines: 0 }), 'BAD_LINES');
  assert.equal(attackLines(VS, 1, 0, false), 0);
  assert.equal(attackLines(VS, 2, 0, false), 1);
  assert.equal(attackLines(VS, 4, 0, false), 4);
  assert.equal(attackLines(VS, 1, 4, true), VS.versus.perfectClear + 2);
});

test('blokovi dvoboj: četiri reda šalju napad, brisanje prvo poništi redove koji čekaju', () => {
  const s = readyToClear(VS, 'vs4', 4);
  const r = act(s, { type: 'hardDrop', at: 5 });
  const c = has(r.ev, 'cleared')!;
  assert.equal(c.count, 4);
  assert.equal(has(r.ev, 'attack')!.lines, VS.versus.quad + VS.versus.perfectClear);
  assert.equal(r.s.sent, VS.versus.quad + VS.versus.perfectClear);

  let w = act(readyToClear(VS, 'vs4', 4), { type: 'garbage', at: 1, lines: 3 }).s;
  assert.equal(w.incoming, 3);
  const r2 = act(w, { type: 'hardDrop', at: 5 });
  assert.equal(has(r2.ev, 'garbageCancelled')!.lines, 3);
  assert.equal(has(r2.ev, 'attack')!.lines, VS.versus.quad + VS.versus.perfectClear - 3);
  assert.equal(r2.s.incoming, 0);
  w = r2.s;
  assert.equal(w.received, 0);
});

test('blokovi dvoboj: komad bez brisanja pusti sive redove sa rupom (ista rupa za isti seed)', () => {
  let s = act(started(VS, 'gb'), { type: 'garbage', at: 0, lines: 2 }).s;
  const r = act(s, { type: 'hardDrop', at: 3 });
  const g = has(r.ev, 'garbageAdded')!;
  assert.equal(g.lines, 2);
  assert.equal(g.hole, garbageHole('gb', 0, s.cols));
  s = r.s;
  for (const y of [s.rows - 1, s.rows - 2])
    for (let x = 0; x < s.cols; x++) assert.equal(s.board[y * s.cols + x], x === g.hole ? 0 : 8, `red ${y} kolona ${x}`);
  assert.equal(s.received, 2);
  assert.equal(s.incoming, 0);
  // komad koji je pao je podignut za dva reda
  assert.ok(s.board.slice(0, (s.rows - 2) * s.cols).some((c) => c !== 0 && c !== 8));
});

test('blokovi dvoboj: sivi redovi koji izguraju kocke preko vrha završe partiju', () => {
  const s0 = started(VS, 'over');
  const s = { ...s0, board: [...s0.board] };
  // kolona 0 puna do vrha, komad pada desno
  for (let y = 0; y < s.rows; y++) s.board[y * s.cols] = 3;
  s.active = { kind: 'O', rot: 0, x: s.cols - 2, y: -1 };
  const w = act(s, { type: 'garbage', at: 0, lines: 1 }).s;
  const r = act(w, { type: 'hardDrop', at: 2 });
  assert.equal(r.s.endReason, 'topOut');
  assert.ok(has(r.ev, 'garbageAdded'));
});

// ─────────────── prepreke (faza 4, kampanja) ───────────────

const withStart = (rows: string[], extra: Partial<BlocksRules> = {}): BlocksRules => ({ ...R, ...extra, start: { rows, garbageRows: 0 } });
/** I vodoravno u kolone 3–6 i baci dole */
const dropI = (s: BlocksState, at = 5) => act({ ...s, active: { kind: 'I', rot: 0, x: 3, y: -1 } }, { type: 'hardDrop', at });
const cell = (s: BlocksState, x: number, fromBottom: number) => s.board[(s.rows - 1 - fromBottom) * s.cols + x];

test('blokovi prepreke: početna tabla na dnu, kamen sa rupom iz seeda', () => {
  const r = { ...R, start: { rows: ['G.......B'], garbageRows: 2 } };
  const a = BlocksEngine.createGame({ rules: r, seed: 'st', setup: {} });
  const b = BlocksEngine.createGame({ rules: r, seed: 'st', setup: {} });
  assert.deepEqual(a.board, b.board);
  assert.equal(cell(a, 0, 2), 12);
  assert.equal(cell(a, 8, 2), 11);
  for (const y of [0, 1]) assert.equal(Array.from({ length: a.cols }, (_, x) => cell(a, x, y)).filter((c) => c === 0).length, 1, 'jedna rupa');
  assert.equal(a.goldTotal, 1);
  assert.equal(a.obstaclesStart, 2);
  assert.equal(a.bombLeft, R.obstacles.bombPieces);
});

test('blokovi prepreke: led napukne i odbaci kocke komada, drugo popunjavanje obriše red', () => {
  const r = dropI(started(withStart(['###....#I']), 'ice'));
  assert.equal(has(r.ev, 'iceCracked')!.count, 1);
  assert.equal(has(r.ev, 'cleared'), undefined, 'red nije obrisan');
  assert.equal(r.s.lines, 0);
  assert.equal(cell(r.s, 8, 0), 10, 'napukao led');
  assert.equal(cell(r.s, 0, 0), 8, 'kamen ostaje');
  for (const x of [3, 4, 5, 6]) assert.equal(cell(r.s, x, 0), 0, 'rupe su ponovo otvorene');
  const r2 = dropI(r.s, 10);
  assert.equal(has(r2.ev, 'iceCracked'), undefined);
  assert.equal(has(r2.ev, 'cleared')!.count, 1);
  assert.equal(obstaclesLeftOf(r2.s), 0);
  assert.equal(r2.s.lines, 1);
});

test('blokovi prepreke: zlato daje bonus, bomba se gasi brisanjem ili eksplodira', () => {
  const g = dropI(started(withStart(['###....#G']), 'gold'));
  assert.equal(has(g.ev, 'goldCollected')!.points, R.obstacles.goldPoints);
  assert.equal(g.s.goldCollected, 1);

  const d = dropI(started(withStart(['B##....##']), 'bomb'));
  assert.ok(has(d.ev, 'bombDefused'));
  assert.equal(d.s.bombLeft, null);
  assert.equal(has(d.ev, 'bombTick'), undefined);

  let s = started(withStart(['B.......#'], { obstacles: { ...R.obstacles, bombPieces: 2 } }), 'boom');
  const t1 = act(s, { type: 'hardDrop', at: 1 });
  assert.equal(has(t1.ev, 'bombTick')!.left, 1);
  s = t1.s;
  const t2 = act(s, { type: 'hardDrop', at: 2 });
  assert.ok(has(t2.ev, 'bombExploded'));
  assert.equal(t2.s.endReason, 'exploded');
  assert.equal(BlocksEngine.getResult(t2.s)!.cleared, false);
});

test('blokovi prepreke: lokot drži red, ključ ga otvori i red se obriše u istom potezu', () => {
  const rules = withStart(['###....#K', 'L########'], { obstacles: { ...R.obstacles, clearToWin: true } });
  const r = dropI(started(rules, 'key'));
  assert.equal(has(r.ev, 'unlocked')!.locks, 1);
  assert.equal(r.s.lines, 2, 'red sa ključem i otključan red');
  assert.equal(r.s.endReason, 'cleared');
  const res = BlocksEngine.getResult(r.s)!;
  assert.equal(res.cleared, true);
  assert.equal(res.obstaclesLeft, 0);

  // bez ključa red sa lokotom nije pun
  const l = dropI(started(withStart(['###....#L']), 'lock'));
  assert.equal(has(l.ev, 'cleared'), undefined);
});

test('blokovi boss: red kamenja izlazi odozdo svakih riseSec i digne tablu', () => {
  const rules = { ...R, boss: { riseSec: 2 } };
  let s = started(rules, 'rise');
  const r = act(s, { type: 'tick', at: 2000 });
  const e = has(r.ev, 'rose')!;
  assert.ok(e);
  s = r.s;
  for (let x = 0; x < s.cols; x++) assert.equal(cell(s, x, 0), x === e.hole ? 0 : 8);
  assert.equal(s.riseAt, 4000);
  // isto stanje bez obzira koliko često sat kuca
  let a = started(rules, 'rise');
  for (let t = 100; t <= 9000; t += 100) a = act(a, { type: 'tick', at: t }).s;
  const b = act(started(rules, 'rise'), { type: 'tick', at: 9000 }).s;
  assert.deepEqual(a.board, b.board);
  assert.equal(a.rises, b.rises);
});
