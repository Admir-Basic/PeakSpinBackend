import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { verifyReplay, type Replay } from '@peakspin/engine-core';
import { PEAKS_DEFAULT_RULES, PeaksLayoutSchema, SPINYAMB_DEFAULT_RULES, SPINYAMB_MULTIPLAYER_RULES } from '@peakspin/rules-schema';
import { PeaksEngine, type PeaksAction, type PeaksResult, type PeaksSetup } from '@peakspin/engine-peaks';
import { SpinYambEngine, type SpinYambAction, type SpinYambResult, type SpinYambSetup } from '@peakspin/engine-spinyamb';
import { playPeaks, playSpinYamb } from '@peakspin/bots';

const layout = (n: number) =>
  PeaksLayoutSchema.parse(JSON.parse(readFileSync(new URL(`../../docs/examples/layouts/proto-${n}.json`, import.meta.url), 'utf8')));
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

test('Peaks bot završava partije na sva 3 prototipna nivoa', () => {
  for (const n of [1, 2, 3]) {
    for (let i = 0; i < 20; i++) {
      const run = playPeaks(PEAKS_DEFAULT_RULES, layout(n), `p${n}-${i}`, { mistakeRate: 0.05 });
      assert.equal(run.state.status, 'ended');
      assert.ok(['cleared', 'noMoves', 'timeUp'].includes(run.result.endReason));
    }
  }
});

test('Peaks replay: bot partija prolazi verifikaciju, lažni rezultat ne prolazi', () => {
  const run = playPeaks(PEAKS_DEFAULT_RULES, layout(3), 'replay-1', { mistakeRate: 0.1 });
  const replay: Replay<PeaksAction, PeaksSetup> = {
    gameId: 'peaks', engineVersion: PeaksEngine.engineVersion, matchId: 'm1', playerId: 'u1',
    ruleSetId: 'rs', rulesVersion: 1, rulesHash: 'h', seed: 'replay-1', setup: { layout: layout(3) }, setupHash: 'h',
    actions: run.actions, claimedResult: run.result,
  };
  const ok = verifyReplay<typeof PEAKS_DEFAULT_RULES, PeaksSetup, any, PeaksAction, any, PeaksResult>(PeaksEngine, replay, PEAKS_DEFAULT_RULES, same);
  assert.equal(ok.valid, true);
  const fake = verifyReplay(PeaksEngine, { ...replay, claimedResult: { ...run.result, score: run.result.score + 1 } }, PEAKS_DEFAULT_RULES, same);
  assert.deepEqual(fake, { valid: false, reason: 'RESULT_MISMATCH' });
  const wrongSeed = verifyReplay(PeaksEngine, { ...replay, seed: 'drugi' }, PEAKS_DEFAULT_RULES, same);
  assert.equal(wrongSeed.valid, false);
});

test('Spin Yamb bot odigra svih 5 rundi (solo i multiplayer pravila)', () => {
  for (const rules of [SPINYAMB_DEFAULT_RULES, SPINYAMB_MULTIPLAYER_RULES]) {
    for (let i = 0; i < 20; i++) {
      const run = playSpinYamb(rules, `s-${i}`);
      assert.equal(run.result.endReason, 'completed');
      assert.equal(run.result.rounds.length, 5);
    }
  }
});

test('Spin Yamb replay prolazi verifikaciju', () => {
  const run = playSpinYamb(SPINYAMB_MULTIPLAYER_RULES, 'replay-sy');
  const replay: Replay<SpinYambAction, SpinYambSetup> = {
    gameId: 'spinyamb', engineVersion: SpinYambEngine.engineVersion, matchId: 'm2', playerId: 'u1',
    ruleSetId: 'rs', rulesVersion: 1, rulesHash: 'h', seed: 'replay-sy', setup: { streamKey: 'shared' }, setupHash: 'h',
    actions: run.actions, claimedResult: run.result,
  };
  assert.equal(verifyReplay(SpinYambEngine, replay, SPINYAMB_MULTIPLAYER_RULES, same).valid, true);
  // podmetnuta vrtnja više (pokušaj da se dobije bolji ishod) ruši replay
  const extra = [...run.actions];
  const i = extra.findIndex((a) => a.type === 'pick');
  extra.splice(i, 0, { type: 'spin', at: extra[i]!.at }, { type: 'spin', at: extra[i]!.at }, { type: 'spin', at: extra[i]!.at });
  assert.equal(verifyReplay(SpinYambEngine, { ...replay, actions: extra }, SPINYAMB_MULTIPLAYER_RULES, same).valid, false);
});

test('Ne ljuti se, Planinska staza: prijedlog ciljeva je deterministički (gen:campaign i dashboard isto)', async () => {
  const { suggestLudoGoals } = await import('@peakspin/bots');
  const { ludoTrailRules } = await import('@peakspin/rules-schema');
  const rules = ludoTrailRules({ trail: { length: 24, fields: [{ at: 10, kind: 'crystal' }], bounce: false, fog: 0, avalanche: { every: 0, zone: 0 } }, opponents: { count: 1, level: 'easy' } } as never);
  const a = suggestLudoGoals(rules, 8, 'test');
  assert.deepEqual(a, suggestLudoGoals(rules, 8, 'test'));
  assert.equal(a.goals.length, 3);
  assert.deepEqual(a.goals[2], { metric: 'crystals', op: 'gte', value: 1 });
  assert.ok(a.goals[1]!.value >= 10);
});
