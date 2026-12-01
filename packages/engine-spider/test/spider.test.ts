import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SPIDER_DEFAULT_RULES, SPIDER_MULTIPLAYER_RULES, SpiderRulesSchema, withBoosters, type SpiderRules } from '@peakspin/rules-schema';
import { SpiderEngine, checkMove, runLength, type SpiderAction, type SpiderEvent, type SpiderState } from '@peakspin/engine-spider';
import { playSpider } from '@peakspin/bots';

function act(s: SpiderState, a: SpiderAction) {
  const r = SpiderEngine.applyAction(s, a);
  if (!r.ok) throw new Error(`odbijeno: ${r.error.code}`);
  return { s: r.state, ev: r.events };
}
const reject = (s: SpiderState, a: SpiderAction) => {
  const r = SpiderEngine.applyAction(s, a);
  assert.equal(r.ok, false);
  return !r.ok ? r.error.code : '';
};
const has = <T extends SpiderEvent['type']>(ev: SpiderEvent[], type: T) => ev.find((e): e is Extract<SpiderEvent, { type: T }> => e.type === type);

/** karta: kopija × 13 + (rang − 1); u 1 boji su sve pik */
const C = (rank: number, copy = 0) => copy * 13 + rank - 1;

/** Ručno postavljen sto (1 boja = sve iste boje, osim ako se zada `rules`). */
function table(cols: number[][], opts: { hidden?: number[]; stock?: number[]; rules?: SpiderRules } = {}): SpiderState {
  const rules = opts.rules ?? { ...SPIDER_DEFAULT_RULES, deal: { ...SPIDER_DEFAULT_RULES.deal, suits: 1 as const } };
  const s = SpiderEngine.createGame({ rules, seed: 'x', setup: {} });
  const full = [...cols, ...Array.from({ length: 10 - cols.length }, (_, i) => [C(13, 7 - (i % 2))])];
  const st: SpiderState = { ...s, cols: full.map((c) => [...c]), hidden: opts.hidden ?? full.map(() => 0), stock: opts.stock ?? [] };
  return act(st, { type: 'start', at: 0 }).s;
}

test('spider: pravila prolaze šemu; dijeljenje 4 × 6 + 6 × 5, 50 u špilu, determinističko', () => {
  assert.ok(SpiderRulesSchema.safeParse(SPIDER_DEFAULT_RULES).success);
  assert.equal(SPIDER_MULTIPLAYER_RULES.play.undos, 0);
  const a = SpiderEngine.createGame({ rules: SPIDER_DEFAULT_RULES, seed: 's1', setup: {} });
  assert.deepEqual(a.cols.map((c) => c.length), [6, 6, 6, 6, 5, 5, 5, 5, 5, 5]);
  assert.equal(a.stock.length, 50);
  assert.deepEqual(a.hidden, [5, 5, 5, 5, 4, 4, 4, 4, 4, 4]);
  assert.equal(new Set([...a.cols.flat(), ...a.stock]).size, 104);
  assert.deepEqual(a.cols, SpiderEngine.createGame({ rules: SPIDER_DEFAULT_RULES, seed: 's1', setup: {} }).cols);
  // 2 boje: pik i herc
  assert.deepEqual([...new Set(a.suit)].sort(), [0, 1]);
});

test('spider: karta na kartu za jedan veću (bilo koja boja), niz samo iste boje, otkrivanje karte', () => {
  const rules: SpiderRules = { ...SPIDER_DEFAULT_RULES, deal: { ...SPIDER_DEFAULT_RULES.deal, suits: 2 } };
  // kopija 0 = ♠, kopija 1 = ♥
  const s = table([[C(2, 0), C(9, 0), C(8, 1)], [C(10, 1)], [C(7, 0), C(6, 0)]], { rules, hidden: [1, 0, 0] });
  assert.equal(runLength(s, s.cols[0]!, 1), 1, '8♥ na 9♠ nije niz iste boje');
  assert.equal(checkMove(s, 0, 1, 2).ok, false);
  assert.equal(reject(s, { type: 'move', at: 5, from: 0, to: 1, count: 2 }), 'NOT_A_SEQUENCE');
  assert.equal(runLength(s, s.cols[2]!, 0), 2);
  const r = act(s, { type: 'move', at: 10, from: 2, to: 0, count: 2 }); // 7♠6♠ na 8♥
  assert.deepEqual(r.s.cols[0], [C(2, 0), C(9, 0), C(8, 1), C(7, 0), C(6, 0)]);
  const r2 = act(table([[C(5, 0), C(9, 0)], [C(10, 0)]], { rules, hidden: [1, 0] }), { type: 'move', at: 10, from: 0, to: 1 });
  assert.equal(has(r2.ev, 'revealed')?.card, C(5, 0));
  assert.equal(r2.s.hidden[0], 0);
});

test('spider: niz K–A iste boje ide sam u kuću', () => {
  const run = Array.from({ length: 12 }, (_, i) => C(13 - i, 0)); // K..2
  const s = table([run, [C(1, 0)]]);
  const r = act(s, { type: 'move', at: 10, from: 1, to: 0 });
  assert.ok(has(r.ev, 'runCompleted'));
  assert.equal(r.s.runs, 1);
  assert.equal(r.s.cols[0]!.length, 0);
  assert.equal(r.s.score, SPIDER_DEFAULT_RULES.scoring.runPoints);
});

test('spider: dijeljenje (ne uz praznu kolonu), undo, legalne akcije', () => {
  const stock = Array.from({ length: 10 }, (_, i) => C((i % 12) + 1, 3));
  const s = table([[C(5)], [C(9)]], { stock });
  const d = act(s, { type: 'deal', at: 10 });
  assert.equal(d.s.stock.length, 0);
  assert.ok(d.s.cols.every((c) => c.length >= 2));
  assert.equal(reject(d.s, { type: 'deal', at: 20 }), 'STOCK_EMPTY');
  const u = act(d.s, { type: 'undo', at: 30 });
  assert.equal(u.s.stock.length, 10);
  assert.equal(u.s.undosUsed, 1);
  const empty = table([[], [C(9)]], { stock });
  assert.equal(reject(empty, { type: 'deal', at: 10 }), 'EMPTY_COLUMN');
});

test('spider: bot igra ispravnim potezima, replay daje isto stanje', () => {
  const run = playSpider({ ...SPIDER_DEFAULT_RULES, deal: { ...SPIDER_DEFAULT_RULES.deal, suits: 1 } }, 'bot', { maxMoves: 300 });
  assert.equal(run.state.status, 'ended');
  let s = SpiderEngine.createGame({ rules: { ...SPIDER_DEFAULT_RULES, deal: { ...SPIDER_DEFAULT_RULES.deal, suits: 1 } }, seed: 'bot', setup: {} });
  for (const a of run.actions) s = act(s, a).s;
  assert.deepEqual(SpiderEngine.getResult(s), run.result);
});

test('spider boosteri (A10): druga šansa i bez običnih undo-a, +vrijeme, limit', () => {
  const one = { ...SPIDER_MULTIPLAYER_RULES, deal: { ...SPIDER_MULTIPLAYER_RULES.deal, suits: 1 as const } };
  const s = table([[C(5)], [C(4)]], { rules: withBoosters(one) });
  const m = act(s, { type: 'move', at: 10, from: 1, to: 0 });
  assert.equal(reject(m.s, { type: 'undo', at: 20 }), 'NO_UNDO');
  const u = act(m.s, { type: 'useBooster', at: 20, booster: 'undo' });
  assert.deepEqual(u.s.cols, s.cols);
  assert.equal(reject(u.s, { type: 'useBooster', at: 30, booster: 'undo' }), 'BOOSTER_LIMIT');
  const t = act(u.s, { type: 'useBooster', at: 30, booster: 'addTime' });
  assert.equal(t.s.timeLimitMs, s.timeLimitMs + 15_000);
  assert.equal(reject(table([[C(5)], [C(4)]], { rules: one }), { type: 'useBooster', at: 5, booster: 'addTime' }), 'BOOSTER_DISABLED');
});

test('spider boss (A11): poslije N poteza bez dijeljenja špil sam podijeli', () => {
  const rules: SpiderRules = { ...SPIDER_DEFAULT_RULES, deal: { ...SPIDER_DEFAULT_RULES.deal, suits: 1 }, boss: { autoDealMoves: 2 } };
  assert.ok(SpiderRulesSchema.safeParse(rules).success);
  const stock = Array.from({ length: 10 }, (_, i) => C(2, 2 + (i % 4)));
  const s = table([[C(6)], [C(9, 1), C(5)], [C(9, 2), C(4)]], { rules, stock });
  const a = act(s, { type: 'move', at: 10, from: 1, to: 0 });
  assert.equal(a.s.stock.length, 10);
  const b = act(a.s, { type: 'move', at: 20, from: 2, to: 0 });
  assert.equal(has(b.ev, 'dealt')?.auto, true);
  assert.equal(b.s.stock.length, 0);
  assert.equal(b.s.movesSinceDeal, 0);
  // undo vraća i potez i samo dijeljenje
  const u = act(b.s, { type: 'undo', at: 30 });
  assert.equal(u.s.stock.length, 10);
  assert.equal(u.s.movesSinceDeal, 1);
});
