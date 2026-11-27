import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hashJson, stableStringify, timingReport } from '../src/index';

test('stableStringify/hashJson: redoslijed ključeva nije bitan, sadržaj jeste', () => {
  assert.equal(stableStringify({ b: 1, a: [1, { d: 2, c: 3 }] }), '{"a":[1,{"c":3,"d":2}],"b":1}');
  assert.equal(hashJson({ x: 1, y: 2 }), hashJson({ y: 2, x: 1 }));
  assert.notEqual(hashJson({ x: 1 }), hashJson({ x: 2 }));
  assert.match(hashJson({ veliki: 'x'.repeat(5000) }), /^[0-9a-f]{32}$/, 'kratak hash, ne cijeli JSON');
});

test('timingReport: ljudski tempo prolazi, niz prebrzih poteza je sumnjiv', () => {
  const human = Array.from({ length: 30 }, (_, i) => ({ type: 'playTile', at: i * 350, tileId: 't' }));
  assert.equal(timingReport(human).suspicious, false);
  const bot = Array.from({ length: 30 }, (_, i) => ({ type: 'playTile', at: 1000 + i * 30, tileId: 't' }));
  const r = timingReport(bot);
  assert.equal(r.suspicious, true);
  assert.ok(r.fastestRun >= 5);
  // tick i nextRound ne broje (šalje ih sat/host)
  const ticks = Array.from({ length: 30 }, (_, i) => ({ type: 'tick', at: i * 10 }));
  assert.equal(timingReport(ticks).humanActions, 0);
});
