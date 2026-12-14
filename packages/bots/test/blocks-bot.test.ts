import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyReplay } from '@peakspin/engine-core';
import { BLOCKS_DEFAULT_RULES, BLOCKS_ZEN_RULES } from '@peakspin/rules-schema';
import { BlocksEngine } from '@peakspin/engine-blocks';
import { playBlocks } from '@peakspin/bots';

test('blokovi bot: briše redove i odigra 3 minute bez nedozvoljenog poteza', () => {
  for (const seed of ['a', 'b', 'c']) {
    const run = playBlocks(BLOCKS_DEFAULT_RULES, seed, { msPerPiece: 900 });
    assert.equal(run.result.endReason, 'timeUp', `seed ${seed}: ${run.result.endReason}`);
    assert.ok(run.result.lines >= 20, `seed ${seed}: samo ${run.result.lines} redova`);
  }
});

test('blokovi bot: Zen dugo preživi, replay prolazi', () => {
  const rules = { ...BLOCKS_ZEN_RULES, time: { limitSec: 600 } };
  const run = playBlocks(rules, 'z', { msPerPiece: 500 });
  assert.ok(run.result.lines >= 100, `${run.result.lines} redova`);
  const verdict = verifyReplay(
    BlocksEngine,
    { gameId: 'blocks', engineVersion: BlocksEngine.engineVersion, matchId: 'm', playerId: 'p', ruleSetId: 'r', rulesVersion: 1, rulesHash: '', seed: 'z', setup: {}, setupHash: '', actions: run.actions, claimedResult: run.result },
    rules,
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  );
  assert.equal(verdict.valid, true);
});
