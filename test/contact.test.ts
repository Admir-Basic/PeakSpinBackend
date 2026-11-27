import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../src/app';
import { RateLimiter, type ContactMessageDto } from '../src/contact';
import { testDatabase } from './db';

const HTTP = 'http://127.0.0.1:25762';
let server: Awaited<ReturnType<typeof createServer>>;
const notified: ContactMessageDto[] = [];

before(async () => {
  const { db } = await testDatabase('contact');
  server = await createServer({ gamePort: 25761, httpPort: 25762, host: '127.0.0.1', adminToken: 'test-token' }, { db, contactNotifier: async (m) => void notified.push(m) });
  await server.listen();
});
after(async () => {
  await server.close();
  await server.db.$disconnect();
});

const send = async (method: string, path: string, body?: unknown, admin = false) => {
  const res = await fetch(`${HTTP}${path}`, {
    method,
    headers: { ...(admin ? { 'x-admin-token': 'test-token' } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as any };
};

const valid = { name: 'Ana', email: 'ana@example.com', topic: 'bug', message: 'Karta se ne pomjera u Piramidi.', lang: 'bs' };

test('kontakt: poruka se spremi, admin je vidi, mijenja status i briše; zamka i loši podaci', async () => {
  assert.equal((await send('POST', '/contact', valid)).status, 200);
  assert.equal(notified.length, 1);
  assert.equal(notified[0]!.email, 'ana@example.com');

  // bot popuni skriveno polje: isti odgovor, ništa se ne sprema
  assert.equal((await send('POST', '/contact', { ...valid, website: 'http://spam' })).status, 200);
  assert.equal((await send('POST', '/contact', { ...valid, email: 'nije-email' })).status, 400);
  assert.equal((await send('POST', '/contact', { ...valid, message: 'kratko' })).status, 400);
  assert.equal((await send('POST', '/contact', { ...valid, topic: 'casino' })).status, 400);

  assert.equal((await send('GET', '/admin/contact')).status, 401);
  const list = await send('GET', '/admin/contact', undefined, true);
  assert.equal(list.body.length, 1);
  const m = list.body[0];
  assert.equal(m.status, 'new');
  assert.equal(m.message, valid.message);

  const done = await send('PATCH', `/admin/contact/${m.id}`, { status: 'done' }, true);
  assert.equal(done.body.status, 'done');
  assert.equal((await send('GET', '/admin/contact?status=new', undefined, true)).body.length, 0);

  assert.equal((await send('DELETE', `/admin/contact/${m.id}`, undefined, true)).status, 200);
  assert.equal((await send('DELETE', `/admin/contact/${m.id}`, undefined, true)).status, 404);
  assert.equal((await send('GET', '/admin/contact', undefined, true)).body.length, 0);
});

test('kontakt: ograničenje po IP adresi', () => {
  const lim = new RateLimiter(2, 1000);
  assert.ok(lim.allow('a', 0));
  assert.ok(lim.allow('a', 10));
  assert.equal(lim.allow('a', 20), false);
  assert.ok(lim.allow('b', 20));
  assert.ok(lim.allow('a', 1500));
});
