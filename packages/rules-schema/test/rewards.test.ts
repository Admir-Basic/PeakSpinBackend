import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_REWARD_RULES, RewardRulesSchema, levelFromXp } from '../src/index';

test('nagrade: default prolazi šemu; nivo raste sa XP-om (svaki nivo +50 %)', () => {
  assert.equal(RewardRulesSchema.safeParse(DEFAULT_REWARD_RULES).success, true);
  assert.deepEqual(levelFromXp(0), { level: 1, xpIntoLevel: 0, xpForNext: 100 });
  assert.deepEqual(levelFromXp(99), { level: 1, xpIntoLevel: 99, xpForNext: 100 });
  assert.deepEqual(levelFromXp(100), { level: 2, xpIntoLevel: 0, xpForNext: 150 });
  assert.deepEqual(levelFromXp(260), { level: 3, xpIntoLevel: 10, xpForNext: 225 });
  assert.equal(RewardRulesSchema.safeParse({ ...DEFAULT_REWARD_RULES, raceWin: { coinsByPlayers: [1, 2], xp: 1 } }).success, false);
});
