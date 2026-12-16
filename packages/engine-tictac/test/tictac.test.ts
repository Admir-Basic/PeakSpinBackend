import assert from 'node:assert/strict';
import { test } from 'node:test';
import { playTictacBots, tictacBotAction, tictacForcedWin, type TictacBotLevel } from '@peakspin/bots';
import { TICTAC_DEFAULT_RULES, TICTAC_SOLO_RULES, TictacRulesSchema, tictacCampaignScore, tictacPoints, withTictacMode, type TictacMode, type TictacRules } from '@peakspin/rules-schema';
import { DRAWN, TictacEngine, type TictacAction, type TictacState } from '../src/index';

function start(rules: TictacRules = TICTAC_SOLO_RULES): TictacState {
  const s = TictacEngine.createGame({ rules, seed: 't', setup: { colors: [0, 1] } });
  const r = TictacEngine.applyAction(s, { type: 'start', at: 0 });
  assert.ok(r.ok);
  return r.state;
}

function play(s: TictacState, a: TictacAction): TictacState {
  const r = TictacEngine.applyAction(s, a);
  assert.ok(r.ok, r.ok ? '' : r.error.code);
  return r.state;
}

const put = (s: TictacState, cell: number, size?: number) => play(s, { type: 'place', at: 1, seat: s.current, cell, ...(size !== undefined ? { size } : {}) });
const mode = (m: TictacMode, extra: Partial<TictacRules> = {}) => ({ ...withTictacMode(TICTAC_SOLO_RULES, m), ...extra });

test('pravila: default prolazi šemu', () => {
  assert.doesNotThrow(() => TictacRulesSchema.parse(TICTAC_DEFAULT_RULES));
  assert.equal(TICTAC_DEFAULT_RULES.mode, 'classic');
});

test('Klasik: tri u nizu pobjeđuje, puna tabla je neriješena, zauzeto polje se odbija', () => {
  let s = start();
  for (const c of [0, 3, 1, 4]) s = put(s, c);
  assert.equal(TictacEngine.applyAction(s, { type: 'place', at: 1, seat: 0, cell: 4 }).ok, false);
  s = put(s, 2);
  assert.equal(s.status, 'ended');
  assert.equal(s.winner, 0);
  assert.deepEqual(s.line, [0, 1, 2]);
  assert.deepEqual(TictacEngine.getResult(s)!.places, [1, 2]);

  let d = start();
  for (const c of [0, 1, 2, 4, 3, 5, 7, 6, 8]) d = put(d, c);
  assert.equal(d.status, 'ended');
  assert.equal(d.endReason, 'draw');
  assert.deepEqual(TictacEngine.getResult(d)!.places, [1, 1]);
});

test('Klasik sa spužvom: četvrti znak briše najstariji', () => {
  let s = start(mode('classic', { fade: 3 }));
  for (const c of [0, 3, 1, 4, 8, 6]) s = put(s, c);
  const r = TictacEngine.applyAction(s, { type: 'place', at: 1, seat: 0, cell: 2 });
  assert.ok(r.ok);
  assert.ok(r.events.some((e) => e.type === 'faded' && e.cell === 0));
  assert.equal(r.state.cells[0], -1);
  assert.equal(r.state.status, 'playing'); // 1, 2, 8 nije niz
});

test('Babuške: veća pokrije manju, pomjeranje otkrije tuđi niz = protivnik pobjeđuje', () => {
  let s = start(mode('nesting'));
  s = put(s, 0, 0); // X mala na 0
  s = put(s, 0, 1); // O srednja pokrije
  assert.equal(s.cells[0], 1);
  assert.equal(s.stats[1]!.covers, 1);
  assert.equal(TictacEngine.applyAction(s, { type: 'place', at: 1, seat: 0, cell: 0, size: 1 }).ok, false); // ista veličina ne može
  s = put(s, 0, 2); // X velika pokrije O
  assert.equal(s.cells[0], 0);
  assert.equal(s.reserve[0]![2], 1);

  // otkriveni niz: X pomjeri veliku sa polja ispod kojeg je O, a O tada ima niz
  let r = start(mode('nesting', { preset: [{ cell: 1, seat: 1, size: 0 }, { cell: 2, seat: 1, size: 0 }, { cell: 0, seat: 1, size: 1 }, { cell: 0, seat: 0, size: 2 }] }));
  assert.equal(r.cells[0], 0);
  r = play(r, { type: 'move', at: 1, seat: 0, from: 0, to: 4 });
  assert.equal(r.status, 'ended');
  assert.equal(r.winner, 1);
});

test('Tabla u tabli: polje šalje u malu tablu, osvojena tabla, pobjeda nizom tabli', () => {
  let s = start(mode('ultimate'));
  s = put(s, 4 * 9 + 0); // X u sredini, polje 0 → O igra u tabli 0
  assert.equal(s.next, 0);
  assert.equal(TictacEngine.applyAction(s, { type: 'place', at: 1, seat: 1, cell: 5 * 9 }).ok, false);
  // X osvaja tablu 0 (polja 0, 1, 2), O šalje X uvijek nazad u tablu 0
  s = put(s, 0 * 9 + 4); // O u tabli 0, šalje X u tablu 4
  s = put(s, 4 * 9 + 1); // X → tabla 1
  s = put(s, 1 * 9 + 4); // O → tabla 4
  s = put(s, 4 * 9 + 2); // X → tabla 2
  assert.equal(s.boards[4], 0); // X: 0, 1, 2 u tabli 4
  assert.equal(s.stats[0]!.boards, 1);
  // tabla 4 je zatvorena: poslati u nju = slobodan izbor
  s = put(s, 2 * 9 + 4); // O šalje u tablu 4 → zatvorena
  assert.equal(s.next, -1);
  assert.ok(TictacEngine.applyAction(s, { type: 'place', at: 1, seat: 0, cell: 8 * 9 + 8 }).ok);
});

test('Tabla u tabli: puna mala tabla bez pobjednika ne pripada nikome', () => {
  const preset = [0, 1, 2, 4, 3, 5, 7, 6].map((k, i) => ({ cell: k, seat: i % 2 }));
  let s = start(mode('ultimate', { preset }));
  s = put(s, 8); // X dopuni tablu 0: puna, bez niza
  assert.equal(s.boards[0], DRAWN);
});

test('bodovi: pobjeda po težini, neriješeno pola (Klasik ništa), Tabla u tabli duplo; kampanja', () => {
  assert.equal(tictacPoints({ places: [1, 2], draw: false }, 'medium', 0, 'classic'), 10);
  assert.equal(tictacPoints({ places: [1, 1], draw: true }, 'hard', 0, 'classic'), 0);
  assert.equal(tictacPoints({ places: [1, 1], draw: true }, 'hard', 0, 'nesting'), 7);
  assert.equal(tictacPoints({ places: [1, 2], draw: false }, 'easy', 0, 'ultimate'), 10);
  assert.equal(tictacPoints({ places: [2, 1], draw: false }, 'hard', 0, 'ultimate'), 0);
  assert.equal(tictacCampaignScore({ places: [1, 2], draw: false, moves: [3, 2], boards: [0, 0], covers: [1, 0] }), 500 + 9 * 25 + 20);
});

test('bot: težak Klasik nikad ne gubi, dva teška = neriješeno', () => {
  for (let i = 0; i < 6; i++) {
    const g = playTictacBots(TICTAC_SOLO_RULES, `h${i}`, ['hard', 'hard']);
    assert.equal(g.result.draw, true);
    const e = playTictacBots({ ...TICTAC_SOLO_RULES, first: i % 2 }, `e${i}`, ['easy', 'hard']);
    assert.notEqual(e.result.winner, 0);
  }
});

test('bot: težak pobjeđuje laganog u Babuškama i Tabli u tabli; partije završe', () => {
  for (const m of ['nesting', 'ultimate'] as const) {
    let hardWins = 0;
    const t0 = Date.now();
    for (let i = 0; i < 4; i++) {
      const levels: TictacBotLevel[] = i % 2 ? ['hard', 'easy'] : ['easy', 'hard'];
      const g = playTictacBots({ ...mode(m), first: i % 2 }, `${m}${i}`, levels);
      if (g.result.winner !== null && levels[g.result.winner] === 'hard') hardWins++;
    }
    assert.ok(hardWins >= 3, `${m}: težak dobio ${hardWins} od 4`);
    assert.ok(Date.now() - t0 < 60_000, `${m}: botovi prespori (${Date.now() - t0} ms)`);
  }
});

test('bot: isti seed = isti potez (replay)', () => {
  let s = start(mode('ultimate'));
  s = put(s, 40);
  const a = tictacBotAction(s, 'hard', 5, 'x');
  const b = tictacBotAction(s, 'hard', 5, 'x');
  assert.deepEqual(a, b);
});

test('zagonetka: prisilna pobjeda u 2 poteza', () => {
  // X: 0 i 4, O: 1 i 8 → X igra 6 (prijetnje 3 i 2), pobjeđuje drugim potezom
  const s = start(mode('classic', { preset: [{ cell: 0, seat: 0 }, { cell: 4, seat: 0 }, { cell: 1, seat: 1 }, { cell: 8, seat: 1 }] }));
  assert.equal(tictacForcedWin(s, 2), true);
  assert.equal(tictacForcedWin(s, 1), false);
});
