import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../src/app';
import { AdminAuthService, REFRESH_GRACE_MS, readAccess } from '../src/admin-auth';
import { testDatabase } from './db';

const HTTP = 'http://127.0.0.1:26012';
const OWNER_PW = 'vlasnik-lozinka-123';
let server: Awaited<ReturnType<typeof createServer>>;

before(async () => {
  const { db } = await testDatabase('admin_accounts');
  server = await createServer(
    {
      gamePort: 26011,
      httpPort: 26012,
      host: '127.0.0.1',
      adminToken: 'test-token',
      adminAccounts: { required: true, owner: { username: 'admir', email: 'admir.basic.dev@gmail.com', password: OWNER_PW } },
    },
    { db },
  );
  await server.listen();
});
after(async () => {
  await server.close();
  await server.db.$disconnect();
});

const api = async (method: string, path: string, body?: unknown, access?: string) => {
  const res = await fetch(`${HTTP}${path}`, {
    method,
    headers: { 'x-admin-token': 'test-token', ...(access ? { authorization: `Bearer ${access}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
};
const login = (l: string, password: string, ip = '10.0.0.1') => api('POST', '/admin/auth/login', { login: l, password, ip });

test('vlasnik se napravi pri prvom pokretanju; bez prijave admin rute ne rade', async () => {
  assert.deepEqual((await api('GET', '/admin/auth/status')).body, { hasAdmins: true });
  const r = await api('GET', '/admin/rulesets');
  assert.equal(r.status, 401);
  assert.equal(r.body.error, 'ADMIN_SESSION');
  assert.equal((await api('GET', '/admin/rulesets', undefined, 'lazni.token')).status, 401);
});

test('prijava imenom ili emailom, pogrešna lozinka 401, access radi na admin rutama', async () => {
  assert.equal((await login('admir', 'pogresna-lozinka')).status, 401);
  const r = await login('Admir.Basic.Dev@gmail.com', OWNER_PW);
  assert.equal(r.status, 200);
  assert.equal(r.body.user.role, 'owner');
  assert.equal(readAccess(r.body.access, 'test-token')?.u, 'admir');
  assert.equal(readAccess(r.body.access, 'drugi-token'), null);
  assert.equal((await api('GET', '/admin/rulesets', undefined, r.body.access)).status, 200);
  const me = await api('GET', '/admin/me', undefined, r.body.access);
  assert.equal(me.body.user.email, 'admir.basic.dev@gmail.com');
  assert.equal(me.body.sessions.filter((s: any) => s.current).length, 1);
});

test('refresh se rotira; stari važi kratko, kasnije gasi sesiju', async () => {
  const first = (await login('admir', OWNER_PW)).body;
  const second = await api('POST', '/admin/auth/refresh', { refresh: first.refresh });
  assert.equal(second.status, 200);
  assert.notEqual(second.body.refresh, first.refresh);
  // paralelan zahtjev sa istim (upravo iskorištenim) tokenom prolazi
  assert.equal((await api('POST', '/admin/auth/refresh', { refresh: first.refresh })).status, 200);
  assert.equal((await api('POST', '/admin/auth/refresh', { refresh: 'nepostojeci-token-0123456789' })).status, 401);

  // poslije roka: ponovna upotreba = krađa, sesija se gasi (sat pomjeren kroz `now`)
  const now = Date.now() + REFRESH_GRACE_MS + 1000;
  const later = new AdminAuthService(server.db, { adminToken: 'test-token', now: () => now });
  await assert.rejects(later.refresh({ refresh: first.refresh }), { code: 'INVALID_REFRESH' });
  await assert.rejects(later.refresh({ refresh: second.body.refresh }), { code: 'INVALID_REFRESH' });
  assert.equal((await api('GET', '/admin/rulesets', undefined, second.body.access)).status, 401);
});

test('vlasnik pravi admine; admin ne upravlja nalozima; vlasnika niko ne dira', async () => {
  const owner = (await login('admir', OWNER_PW)).body;
  const created = await api('POST', '/admin/admins', { username: 'Zerina', email: 'zerina@example.com', password: 'zerina-lozinka-1' }, owner.access);
  assert.equal(created.status, 200);
  assert.equal(created.body.username, 'zerina');
  assert.equal(created.body.role, 'admin');
  assert.equal((await api('POST', '/admin/admins', { username: 'zerina', email: 'x@example.com', password: 'neka-lozinka-1' }, owner.access)).status, 409);
  assert.equal((await api('POST', '/admin/admins', { username: 'kratka', email: 'k@example.com', password: 'kratko' }, owner.access)).status, 400);

  const z = (await login('zerina', 'zerina-lozinka-1')).body;
  assert.equal((await api('GET', '/admin/rulesets', undefined, z.access)).status, 200);
  assert.equal((await api('POST', '/admin/admins', { username: 'treci', email: 't@example.com', password: 'treci-lozinka-1' }, z.access)).status, 403);
  const ownerId = owner.user.id as string;
  assert.equal((await api('DELETE', `/admin/admins/${ownerId}`, undefined, z.access)).status, 403);
  // ni vlasnik sam sebe: obrisati, ugasiti, resetovati
  assert.equal((await api('DELETE', `/admin/admins/${ownerId}`, undefined, owner.access)).status, 409);
  assert.equal((await api('PATCH', `/admin/admins/${ownerId}`, { disabled: true }, owner.access)).status, 409);
  assert.equal((await api('POST', `/admin/admins/${ownerId}/password`, { password: 'nova-lozinka-12' }, owner.access)).status, 409);

  // ugašen admin odmah gubi pristup, a nova prijava kaže DISABLED
  assert.equal((await api('PATCH', `/admin/admins/${created.body.id}`, { disabled: true }, owner.access)).status, 200);
  assert.equal((await api('GET', '/admin/rulesets', undefined, z.access)).status, 401);
  assert.equal((await login('zerina', 'zerina-lozinka-1')).body.error, 'DISABLED');
  assert.equal((await api('PATCH', `/admin/admins/${created.body.id}`, { disabled: false }, owner.access)).status, 200);
  // reset lozinke od vlasnika
  assert.equal((await api('POST', `/admin/admins/${created.body.id}/password`, { password: 'nova-zerina-123' }, owner.access)).status, 200);
  assert.equal((await login('zerina', 'nova-zerina-123')).status, 200);

  // dnevnik: vlasnik vidi i prijave i izmjene
  const audit = await api('GET', '/admin/audit', undefined, owner.access);
  const actions = audit.body.map((a: any) => a.action);
  assert.ok(actions.includes('login'));
  assert.ok(actions.includes('login-disabled'));
  assert.ok(actions.some((a: string) => a === 'POST /admin/admins'));

  assert.equal((await api('DELETE', `/admin/admins/${created.body.id}`, undefined, owner.access)).status, 200);
  assert.equal((await login('zerina', 'nova-zerina-123')).status, 401);
});

test('promjena svoje lozinke gasi ostale sesije, ova ostaje', async () => {
  const a = (await login('admir', OWNER_PW)).body;
  const b = (await login('admir', OWNER_PW)).body;
  assert.equal((await api('POST', '/admin/me/password', { current: 'pogresna', next: 'nova-vlasnik-123' }, a.access)).status, 401);
  assert.equal((await api('POST', '/admin/me/password', { current: OWNER_PW, next: 'nova-vlasnik-123' }, a.access)).status, 200);
  assert.equal((await api('GET', '/admin/me', undefined, a.access)).status, 200);
  assert.equal((await api('GET', '/admin/me', undefined, b.access)).status, 401);
  assert.equal((await login('admir', 'nova-vlasnik-123')).status, 200);
  // vrati, da ostali testovi u fajlu ne zavise od redoslijeda
  assert.equal((await api('POST', '/admin/me/password', { current: 'nova-vlasnik-123', next: OWNER_PW }, a.access)).status, 200);
});

test('odjava gasi sesiju; previše pogrešnih pokušaja = 429', async () => {
  const s = (await login('admir', OWNER_PW)).body;
  assert.equal((await api('POST', '/admin/auth/logout', { refresh: s.refresh })).status, 200);
  assert.equal((await api('GET', '/admin/me', undefined, s.access)).status, 401);
  assert.equal((await api('POST', '/admin/auth/refresh', { refresh: s.refresh })).status, 401);

  for (let i = 0; i < 8; i++) assert.equal((await login('nepoznat', 'pogresna', '10.9.9.9')).status, 401);
  assert.equal((await login('nepoznat', 'pogresna', '10.9.9.9')).status, 429);
});
