import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_MISSION_RULES, MissionRulesSchema, periodKey } from '../src/index';

test('misije: default prolazi šemu; ISO sedmica i dan u UTC', () => {
  assert.equal(MissionRulesSchema.safeParse(DEFAULT_MISSION_RULES).success, true);
  assert.equal(periodKey('daily', new Date('2026-11-25T23:59:00Z')), '2026-11-25');
  assert.equal(periodKey('weekly', new Date('2026-11-25T12:00:00Z')), '2026-W48');
  assert.equal(periodKey('weekly', new Date('2026-01-01T12:00:00Z')), '2026-W01');
  assert.equal(periodKey('weekly', new Date('2027-01-01T12:00:00Z')), '2026-W53');
  assert.equal(periodKey('weekly', new Date('2024-12-30T12:00:00Z')), '2025-W01');
  assert.equal(periodKey('all'), 'all');
});
