import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KOCKICE_DEFAULT_RULES, KockiceRulesSchema, withBoosters, type KockiceRules } from '@peakspin/rules-schema';
import { KockiceEngine, bestKeep, rollDice, scoreKeep, type KockiceAction, type KockiceEvent, type KockiceState } from '@peakspin/engine-kockice';
import { playKockice } from '@peakspin/bots';

const S = KOCKICE_DEFAULT_RULES.scoring;

function act(s: KockiceState, a: KockiceAction) {
  const r = KockiceEngine.applyAction(s, a);
  if (!r.ok) throw new Error(`odbijeno: ${r.error.code}`);
  return { s: r.state, ev: r.events };
}
const reject = (s: KockiceState, a: KockiceAction) => {
  const r = KockiceEngine.applyAction(s, a);
  assert.equal(r.ok, false);
  return !r.ok ? r.error.code : '';
};
const has = <T extends KockiceEvent['type']>(ev: KockiceEvent[], type: T) => ev.find((e): e is Extract<KockiceEvent, { type: T }> => e.type === type);

/** Partija u fazi "rolled" sa zadanim kockama (zaobilazi bacanje). */
function rolled(dice: number[], over: Partial<KockiceState> = {}, rules: KockiceRules = KOCKICE_DEFAULT_RULES): KockiceState {
  let s = KockiceEngine.createGame({ rules, seed: 'x', setup: {} });
  s = act(s, { type: 'start', at: 0 }).s;
  return { ...s, phase: 'rolled', rollInTurn: 1, dice, ...over };
}

test('kockice: pravila prolaze šemu; bodovanje kocki', () => {
  assert.ok(KockiceRulesSchema.safeParse(KOCKICE_DEFAULT_RULES).success);
  assert.equal(scoreKeep([1], S), 100);
  assert.equal(scoreKeep([5, 5], S), 100);
  assert.equal(scoreKeep([1, 1, 1], S), 1000);
  assert.equal(scoreKeep([4, 4, 4], S), 400);
  assert.equal(scoreKeep([4, 4, 4, 4], S), 800);
  assert.equal(scoreKeep([2, 2, 2, 2, 2, 2], S), 1600);
  assert.equal(scoreKeep([1, 2, 3, 4, 5, 6], S), 1500);
  assert.equal(scoreKeep([2, 2, 3, 3, 6, 6], S), 750);
  assert.equal(scoreKeep([3, 3, 3, 1, 5], S), 450);
  assert.equal(scoreKeep([2, 1], S), null, 'dvojka sama ne boduje');
  assert.deepEqual(bestKeep([2, 3, 4, 6, 6, 2], S), null);
  assert.deepEqual(bestKeep([5, 3, 1, 3, 3, 2], S), { keep: [0, 1, 2, 3, 4], points: 450 });
});

test('kockice: bacanje zavisi samo od seeda, poteza i rednog broja (isto kod svih igrača)', () => {
  assert.deepEqual(rollDice('s', 1, 1, 6, 6), rollDice('s', 1, 1, 6, 6));
  assert.deepEqual(rollDice('s', 1, 2, 3, 6), rollDice('s', 1, 2, 6, 6).slice(0, 3));
  assert.notDeepEqual(rollDice('s', 1, 1, 6, 6), rollDice('s', 2, 1, 6, 6));
});

test('kockice: izdvajanje, ponovno bacanje i upis; nevaljan izbor se odbija', () => {
  const s = rolled([1, 5, 2, 3, 4, 6].map((d, i) => (i < 2 ? d : [2, 3, 4, 6][i - 2]!)));
  assert.equal(reject(s, { type: 'roll', at: 10, keep: [] }), 'MUST_KEEP');
  assert.equal(reject(s, { type: 'roll', at: 10, keep: [2] }), 'NOT_SCORING');
  assert.equal(reject(s, { type: 'roll', at: 10, keep: [0, 0] }), 'BAD_KEEP');
  const b = act(s, { type: 'bank', at: 10, keep: [0, 1] });
  assert.equal(has(b.ev, 'banked')?.points, 150);
  assert.equal(b.s.total, 150);
  assert.equal(b.s.turn, 2);
  assert.equal(b.s.phase, 'awaitRoll');
});

test('kockice: pad briše bodove poteza; vruće kocke bacaju svih 6', () => {
  // pad: tražimo seed čije sljedeće bacanje (1 kocka) ne boduje
  let seed = '';
  for (let i = 0; i < 500 && !seed; i++) if (![1, 5].includes(rollDice(`b${i}`, 1, 2, 1, 6)[0]!)) seed = `b${i}`;
  let s = KockiceEngine.createGame({ rules: KOCKICE_DEFAULT_RULES, seed, setup: {} });
  s = { ...act(s, { type: 'start', at: 0 }).s, phase: 'rolled', rollInTurn: 1, dice: [1, 1, 1, 5, 5, 3], turnPoints: 0 };
  const r = act(s, { type: 'roll', at: 10, keep: [0, 1, 2, 3, 4] });
  assert.equal(has(r.ev, 'busted')?.lost, 1100);
  assert.equal(r.s.total, 0);
  assert.equal(r.s.busts, 1);
  assert.equal(r.s.turn, 2);
  // vruće kocke: svih 6 boduje → novo bacanje od 6 kocki, bodovi ostaju
  const h = act(rolled([1, 2, 3, 4, 5, 6]), { type: 'roll', at: 10, keep: [0, 1, 2, 3, 4, 5] });
  assert.ok(has(h.ev, 'hotDice'));
  assert.equal(h.s.hotDice, 1);
  if (h.s.status === 'playing' && h.s.phase === 'rolled') assert.equal(h.s.dice.length, 6);
});

test('kockice: najmanji prvi upis, cilj sa bonusom za preostale poteze, kraj poslije zadnjeg poteza', () => {
  const rules: KockiceRules = { ...KOCKICE_DEFAULT_RULES, turns: { ...KOCKICE_DEFAULT_RULES.turns, openingMin: 500 } };
  assert.equal(reject(rolled([1, 2, 3, 4, 6, 6], {}, rules), { type: 'bank', at: 5, keep: [0] }), 'BELOW_OPENING');
  const t = act(rolled([1, 1, 1, 2, 3, 4], { total: 9500, turn: 4 }), { type: 'bank', at: 5, keep: [0, 1, 2] });
  assert.equal(t.s.status, 'ended');
  assert.equal(t.s.endReason, 'target');
  assert.equal(has(t.ev, 'targetReached')?.bonus, 6 * 500);
  assert.equal(has(t.ev, 'ended')?.result.score, 10_500 + 3000);
  const last = act(rolled([5, 2, 3, 4, 6, 6], { turn: 10 }), { type: 'bank', at: 5, keep: [0] });
  assert.equal(last.s.endReason, 'completed');
});

test('kockice: bot igra cijelu partiju ispravnim potezima, deterministički', () => {
  const a = playKockice(KOCKICE_DEFAULT_RULES, 'bot-seed');
  assert.equal(a.state.status, 'ended');
  assert.ok(a.result.score > 0);
  assert.deepEqual(playKockice(KOCKICE_DEFAULT_RULES, 'bot-seed').actions, a.actions);
  // replay daje isto stanje
  let s = KockiceEngine.createGame({ rules: KOCKICE_DEFAULT_RULES, seed: 'bot-seed', setup: {} });
  for (const x of a.actions) s = act(s, x).s;
  assert.deepEqual(KockiceEngine.getResult(s), a.result);
});

test('kockice boosteri (A10): druga šansa poništi pad i baca drugačije kocke, +vrijeme, limit', () => {
  let seed = '';
  for (let i = 0; i < 500 && !seed; i++) if (![1, 5].includes(rollDice(`b${i}`, 1, 2, 1, 6)[0]!)) seed = `b${i}`;
  const rules = withBoosters(KOCKICE_DEFAULT_RULES);
  let s = KockiceEngine.createGame({ rules, seed, setup: {} });
  s = { ...act(s, { type: 'start', at: 0 }).s, phase: 'rolled', rollInTurn: 1, dice: [1, 1, 1, 5, 5, 3], turnPoints: 0 };
  const before = s;
  const r = act(s, { type: 'roll', at: 10, keep: [0, 1, 2, 3, 4] });
  assert.ok(has(r.ev, 'busted'));
  const c = act(r.s, { type: 'useBooster', at: 11, booster: 'undo' });
  assert.ok(has(c.ev, 'secondChance'));
  assert.equal(c.s.turn, 1);
  assert.equal(c.s.busts, 0);
  assert.deepEqual(c.s.dice, before.dice);
  assert.equal(reject(c.s, { type: 'useBooster', at: 12, booster: 'undo' }), 'BOOSTER_LIMIT');
  // ponovno bacanje ide iz drugog toka (chance), pa nije isti pad
  const again = act(c.s, { type: 'roll', at: 20, keep: [0, 1, 2, 3, 4] });
  assert.equal(again.s.chances, 1);
  assert.deepEqual(has(again.ev, 'rolled')?.dice, rollDice(seed, 1, 2, 1, 6, 1));
  const t = act(again.s, { type: 'useBooster', at: 21, booster: 'addTime' });
  assert.equal(t.s.timeLimitMs, before.timeLimitMs + 15_000);
  // bez pada nema druge šanse; bez uključenih boostera ništa
  assert.equal(reject(rolled([1, 2, 3, 4, 6, 6], {}, rules), { type: 'useBooster', at: 5, booster: 'undo' }), 'NO_BUST');
  assert.equal(reject(rolled([1, 2, 3, 4, 6, 6]), { type: 'useBooster', at: 5, booster: 'addTime' }), 'BOOSTER_DISABLED');
});

test('kockice boss (A11): zabranjena trojka, jedinice i petice i dalje boduju same', () => {
  const s = { ...S, noTriples: true };
  assert.equal(scoreKeep([2, 2, 2], S), 200);
  assert.equal(scoreKeep([2, 2, 2], s), null);
  assert.equal(scoreKeep([1, 1, 1], s), 300);
  assert.equal(scoreKeep([5, 5, 5, 5], s), 200);
  assert.equal(scoreKeep([1, 2, 3, 4, 5, 6], s), S.straight);
  assert.equal(bestKeep([3, 3, 3, 4, 6, 2], s), null);
  assert.ok(KockiceRulesSchema.safeParse({ ...KOCKICE_DEFAULT_RULES, scoring: s }).success);
});
