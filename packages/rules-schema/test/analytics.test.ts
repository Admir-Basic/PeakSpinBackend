import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AppEventSchema, eventKey, tallyOf, type AppEvent } from '../src/index';

const ev = (e: Partial<AppEvent>): AppEvent => AppEventSchema.parse({ q: 1, sid: 'abcdefgh12', at: 1, n: 'tap', k: 'x', ...e });

test('ključ eventa ne može nositi rečenicu, email ni prazan tekst', () => {
  assert.equal(eventKey('campaign'), 'campaign');
  assert.equal(eventKey('game:peaks'), 'game:peaks');
  for (const bad of ['', '  ', 'dva riječi', 'neko@primjer.ba', 'Šah', 'a"b']) assert.equal(eventKey(bad), null, bad);
  assert.equal(AppEventSchema.safeParse({ q: 1, sid: 'abcdefgh12', at: 1, n: 'tap', k: 'neko@primjer.ba' }).success, false);
  assert.equal(AppEventSchema.safeParse({ q: 1, sid: 'abcdefgh12', at: 1, n: 'nepoznat', k: 'x' }).success, false);
});

test('ekran: nastavak poslije pozadine sabira vrijeme, a ne posjetu', () => {
  assert.deepEqual(tallyOf(ev({ n: 'screen', k: 'home', c: 'shop', ms: 500 })), [{ name: 'screen', key: 'home', ctx: 'shop', n: 1, ms: 500 }]);
  assert.deepEqual(tallyOf(ev({ n: 'screen', k: 'home', ms: 700, r: true })), [{ name: 'screen', key: 'home', ctx: '', n: 0, ms: 700 }]);
});

test('partija sa nivoom daje i red nivoa; bez nivoa samo partiju', () => {
  assert.deepEqual(tallyOf(ev({ n: 'game_start', k: 'peaks', c: 'campaign', lv: 'p-1' })).map((t) => [t.name, t.key, t.ctx]), [
    ['game_start', 'peaks', 'campaign'],
    ['level', 'peaks/p-1', 'start'],
  ]);
  assert.deepEqual(tallyOf(ev({ n: 'game_end', k: 'peaks', c: 'campaign', lv: 'p-1', o: 'left', ms: 9 })).map((t) => [t.name, t.key, t.ctx, t.ms]), [
    ['game_left', 'peaks', 'campaign', 9],
    ['level', 'peaks/p-1', 'left', 9],
  ]);
  assert.equal(tallyOf(ev({ n: 'game_end', k: 'hexa', c: 'solo', o: 'won' })).length, 1);
});

test('reklama nosi i ekran na kojem je ponuđena', () => {
  assert.deepEqual(tallyOf(ev({ n: 'ad', k: 'energy', c: 'tap', sc: 'shop' }))[0], { name: 'ad', key: 'energy@shop', ctx: 'tap', n: 1, ms: 0 });
});
