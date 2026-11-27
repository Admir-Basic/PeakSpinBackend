import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { playPeaks } from '@peakspin/bots';
import { PEAKS_DEFAULT_RULES } from '@peakspin/rules-schema';
import { createServer } from '../src/app';
import { testDatabase } from './db';

const HTTP = 'http://127.0.0.1:25702';
let server: Awaited<ReturnType<typeof createServer>>;

before(async () => {
  const { db } = await testDatabase('campaign');
  server = await createServer({ gamePort: 25701, httpPort: 25702, host: '127.0.0.1', adminToken: 'test-token' }, { db });
  await server.listen();
});
after(async () => {
  await server.close();
  await server.db.$disconnect();
});

const call = async (method: string, path: string, body?: unknown, token?: string, admin = false) => {
  const res = await fetch(`${HTTP}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(admin ? { 'x-admin-token': 'test-token' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as any };
};

test('kampanja: server odigra replay, čuva najbolji, odbija podmetnut i zastario', async () => {
  const g = (await call('POST', '/auth/guest', {})).body;
  const content = (await fetch(`${HTTP}/content`).then((r) => r.json())) as any;
  const level = content.layouts.find((l: any) => l.id === 'proto-1');
  assert.deepEqual(level.stars, [90000, 130000, 175000], 'nivoi imaju pragove zvjezdica');
  const rules = content.rules.peaks.campaign;
  assert.equal(rules.id, 'peaks-default');

  // bot odigra nivo (kao telefon) i pošalje replay
  const run = (seed: string) => playPeaks(PEAKS_DEFAULT_RULES, level, seed, { mistakeRate: 0.02 });
  const runs = ['c1', 'c2', 'c3', 'c4'].map((s) => ({ seed: s, run: run(s) })).sort((a, b) => b.run.result.score - a.run.result.score);
  const best = runs[0]!;
  const worse = runs.at(-1)!;
  const body = (r: typeof best) => ({ layoutId: 'proto-1', layoutVersion: level.version, ruleSetId: rules.id, rulesVersion: rules.version, seed: r.seed, actions: r.run.actions });

  const ok = await call('POST', '/campaign/results', body(best), g.accessToken);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.score, best.run.result.score, 'server izračunao iste bodove');
  assert.equal(ok.body.stars, best.run.result.stars);
  assert.equal(ok.body.improved, true);

  // slabiji pokušaj ne briše najbolji
  if (worse.run.result.score < best.run.result.score) {
    const w = await call('POST', '/campaign/results', body(worse), g.accessToken);
    assert.equal(w.body.improved, false);
    assert.equal(w.body.progress.bestScore, best.run.result.score);
    assert.equal(w.body.progress.attempts, 2);
  }

  // podmetnut replay (izmišljen potez)
  const forged = { ...body(best), actions: [...best.run.actions.slice(0, 3), { type: 'playTile', at: 99999, tileId: 'nema-te-karte' }] };
  assert.equal((await call('POST', '/campaign/results', forged, g.accessToken)).body.error, 'INVALID_REPLAY');
  // nedovršena partija
  assert.equal((await call('POST', '/campaign/results', { ...body(best), actions: best.run.actions.slice(0, 5) }, g.accessToken)).body.error, 'NOT_FINISHED');
  // bez naloga
  assert.equal((await call('POST', '/campaign/results', body(best))).status, 401);

  const progress = await call('GET', '/campaign/progress', undefined, g.accessToken);
  assert.deepEqual(progress.body.map((p: any) => [p.layoutId, p.bestScore]), [['proto-1', best.run.result.score]]);

  // admin izmijeni nivo → stari replay više ne važi (drugi sto)
  const { coveredBy: _c, ...t0 } = level.tiles[0];
  await call('PUT', '/admin/layouts/proto-1', { ...level, tiles: [{ ...t0 }, ...level.tiles.slice(1).map(({ coveredBy: _x, ...t }: any) => t)] }, undefined, true);
  const stale = await call('POST', '/campaign/results', body(best), g.accessToken);
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error, 'LAYOUT_CHANGED');
});
