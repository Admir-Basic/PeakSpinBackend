import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_ECONOMY_RULES as E } from '@peakspin/rules-schema';
import { createServer } from '../src/app';
import { EnergyService } from '../src/energy';
import { testDatabase } from './db';

const HTTP = 'http://127.0.0.1:25912';
let server: Awaited<ReturnType<typeof createServer>>;

before(async () => {
  const { db } = await testDatabase('energy');
  server = await createServer({ gamePort: 25911, httpPort: 25912, host: '127.0.0.1', adminToken: 'test-token' }, { db });
  await server.listen();
});
after(async () => {
  await server.close();
  await server.db.$disconnect();
});

const call = async (method: string, path: string, body?: unknown, token?: string) => {
  const res = await fetch(`${HTTP}${path}`, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as any };
};
const guest = async () => {
  const g = (await call('POST', '/auth/guest', {})).body;
  const me = (await call('GET', '/me', undefined, g.accessToken)).body;
  return { accessToken: g.accessToken as string, player: { id: me.player?.id ?? me.id }, wallet: me.wallet };
};

test('energija: novi igrač je pun, kampanja skida ⚡ na početku, bez energije NO_ENERGY', async () => {
  const g = await guest();
  assert.equal(g.wallet.energy, E.energyMax);
  assert.equal(g.wallet.energyNextInMs, null);
  const content = (await fetch(`${HTTP}/content`).then((r) => r.json())) as any;
  assert.deepEqual(content.economy, E, '/content šalje ekonomiju');

  let last: any;
  for (let i = 0; i < E.energyMax / E.campaignCost; i++) {
    last = await call('POST', '/energy/spend', { kind: 'campaign', game: 'peaks', levelId: `proto-${i}` }, g.accessToken);
    assert.equal(last.status, 200);
    assert.ok(last.body.ticket);
  }
  assert.equal(last.body.wallet.energy, 0);
  assert.ok(last.body.wallet.energyNextInMs > 0 && last.body.wallet.energyNextInMs <= E.energyRegenMinutes * 60_000);
  const no = await call('POST', '/energy/spend', { kind: 'campaign', game: 'peaks', levelId: 'proto-1' }, g.accessToken);
  assert.equal(no.status, 409);
  assert.equal(no.body.error, 'NO_ENERGY');
  // pokušaj bez interneta se ne odbija, samo ne ide ispod 0
  const off = await call('POST', '/energy/spend', { kind: 'offline', game: 'peaks', levelId: 'proto-1', attemptId: 'attempt-0001' }, g.accessToken);
  assert.equal(off.status, 200);
  assert.equal(off.body.wallet.energy, 0);
});

test('energija: povrat za pređen nivo samo sa kartom tog nivoa i samo jednom', async () => {
  const g = await guest();
  const energy = new EnergyService(server.db);
  const s = await call('POST', '/energy/spend', { kind: 'campaign', game: 'freecell', levelId: 'fc-1' }, g.accessToken);
  assert.equal(s.body.wallet.energy, E.energyMax - E.campaignCost);
  assert.equal(await energy.refundCampaign(g.player.id, s.body.ticket, 'freecell', 'fc-2'), false, 'karta drugog nivoa');
  assert.equal(await energy.refundCampaign(g.player.id, s.body.ticket, 'freecell', 'fc-1'), true);
  assert.equal(await energy.refundCampaign(g.player.id, s.body.ticket, 'freecell', 'fc-1'), false, 'drugi put ništa');
  assert.equal(await energy.current(g.player.id), E.energyMax);
  // offline pokušaj sa istim id-om skida samo jednom
  await call('POST', '/energy/spend', { kind: 'offline', game: 'spider', levelId: 'sp-1', attemptId: 'same-attempt' }, g.accessToken);
  const twice = await call('POST', '/energy/spend', { kind: 'offline', game: 'spider', levelId: 'sp-1', attemptId: 'same-attempt' }, g.accessToken);
  assert.equal(twice.body.wallet.energy, E.energyMax - E.campaignCost);
});

test('energija: javni meč skida na startu, pobjednik dobije nazad', async () => {
  const g = await guest();
  const energy = new EnergyService(server.db);
  assert.equal(await energy.canPlayOnline(g.player.id), true);
  await energy.spendOnline(g.player.id, 'on-TEST-1');
  await energy.spendOnline(g.player.id, 'on-TEST-1');
  assert.equal(await energy.current(g.player.id), E.energyMax - E.onlineCost, 'isti meč skida jednom');
  await energy.refundOnline(g.player.id, 'on-TEST-1');
  await energy.refundOnline(g.player.id, 'on-TEST-1');
  assert.equal(await energy.current(g.player.id), E.energyMax);
  await energy.refundOnline(g.player.id, 'on-OTHER');
  assert.equal(await energy.current(g.player.id), E.energyMax, 'bez skidanja nema povrata');
  await server.db.player.update({ where: { id: g.player.id }, data: { energy: 0, energyAt: new Date() } });
  assert.equal(await energy.canPlayOnline(g.player.id), false);
});

test('prodavnica za coinse: cijena, dvostruki zahtjev, dopuna do maksimuma', async () => {
  const g = await guest();
  const poor = await call('POST', '/shop/buy', { item: 'hints3', requestId: 'req-poor-1' }, g.accessToken);
  assert.equal(poor.status, 409);
  assert.equal(poor.body.error, 'NOT_ENOUGH_COINS');
  await server.db.player.update({ where: { id: g.player.id }, data: { coins: 2000, energy: 1, energyAt: new Date() } });

  const h = await call('POST', '/shop/buy', { item: 'hints3', requestId: 'req-hints-1' }, g.accessToken);
  assert.equal(h.status, 200);
  assert.equal(h.body.bought, true);
  assert.equal(h.body.wallet.coins, 2000 - E.shop.hints3.coins);
  assert.equal(h.body.wallet.hints, g.wallet.hints + 3);
  const again = await call('POST', '/shop/buy', { item: 'hints3', requestId: 'req-hints-1' }, g.accessToken);
  assert.equal(again.body.bought, false, 'isti requestId = jedna kupovina');
  assert.equal(again.body.wallet.coins, 2000 - E.shop.hints3.coins);

  const one = await call('POST', '/shop/buy', { item: 'energy1', requestId: 'req-energy-1' }, g.accessToken);
  assert.equal(one.body.wallet.energy, 1 + E.shop.energy1.energy);
  const fill = await call('POST', '/shop/buy', { item: 'energyRefill', requestId: 'req-fill-1' }, g.accessToken);
  assert.equal(fill.body.wallet.energy, E.energyMax);
  assert.equal(fill.body.wallet.energyNextInMs, null);
  const full = await call('POST', '/shop/buy', { item: 'energyRefill', requestId: 'req-fill-2' }, g.accessToken);
  assert.equal(full.status, 409);
  assert.equal(full.body.error, 'ENERGY_FULL');
  // +1 ⚡ smije preći maksimum
  const over = await call('POST', '/shop/buy', { item: 'energy1', requestId: 'req-energy-2' }, g.accessToken);
  assert.equal(over.body.wallet.energy, E.energyMax + E.shop.energy1.energy);
  const bad = await call('POST', '/shop/buy', { item: 'gems', requestId: 'req-bad-item' }, g.accessToken);
  assert.equal(bad.status, 400);
});
