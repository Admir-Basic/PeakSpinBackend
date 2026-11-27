import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../src/app';
import { testDatabase } from './db';

const HTTP = 'http://127.0.0.1:25712';
const codes = new Map<string, string>();
let server: Awaited<ReturnType<typeof createServer>>;

before(async () => {
  const { db } = await testDatabase('social');
  server = await createServer({ gamePort: 25711, httpPort: 25712, host: '127.0.0.1' }, { db, mailer: { sendLoginCode: async (e, c) => void codes.set(e, c) } });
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
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
};

/** Registrovan igrač sa nadimkom (email kod → nadimak → svjež token). */
async function user(nick: string) {
  const g = (await call('POST', '/auth/guest', {})).body;
  const email = `${nick.toLowerCase()}@example.com`;
  await call('POST', '/auth/email/start', { email });
  const s = (await call('POST', '/auth/email/verify', { email, code: codes.get(email) }, g.accessToken)).body;
  await call('PATCH', '/me', { nickname: nick }, s.accessToken);
  const r = (await call('POST', '/auth/refresh', { refreshToken: s.refreshToken })).body;
  return { id: r.player.id as string, token: r.accessToken as string };
}

test('prijatelji: gost ne može; zahtjev po nadimku, prihvat, uzajamni zahtjev, uklanjanje', async () => {
  const guest = (await call('POST', '/auth/guest', {})).body;
  assert.equal((await call('GET', '/friends', undefined, guest.accessToken)).body.error, 'NOT_REGISTERED');

  const [ana, bob, cid] = [await user('Ana'), await user('Bob'), await user('Cid')];
  assert.equal((await call('POST', '/friends', { nickname: 'nepostoji' }, ana.token)).status, 404);
  assert.equal((await call('POST', '/friends', { nickname: 'ana' }, ana.token)).body.error, 'SELF');

  const req = await call('POST', '/friends', { nickname: 'bob' }, ana.token); // nadimak bez obzira na velika slova
  assert.equal(req.body.status, 'pending');
  assert.equal((await call('POST', '/friends', { nickname: 'Bob' }, ana.token)).body.error, 'ALREADY_REQUESTED');
  const bobView = (await call('GET', '/friends', undefined, bob.token)).body;
  assert.deepEqual(bobView.incoming.map((x: any) => x.name), ['Ana']);
  assert.equal((await call('POST', `/friends/${ana.id}/accept`, {}, bob.token)).status, 200);
  assert.deepEqual((await call('GET', '/friends', undefined, ana.token)).body.friends.map((x: any) => x.name), ['Bob']);

  // Cid i Ana pošalju zahtjev jedno drugom: drugi zahtjev je prihvatanje
  await call('POST', '/friends', { nickname: 'Ana' }, cid.token);
  assert.equal((await call('POST', '/friends', { nickname: 'Cid' }, ana.token)).body.status, 'accepted');
  assert.equal((await call('GET', '/friends', undefined, ana.token)).body.friends.length, 2);

  assert.equal((await call('DELETE', `/friends/${cid.id}`, undefined, ana.token)).status, 200);
  assert.deepEqual((await call('GET', '/friends', undefined, cid.token)).body.friends, []);
});

test('pozivi u sobu: samo prijateljima, novi zamijeni stari, odbacivanje', async () => {
  const [dan, eva, fil] = [await user('Dan'), await user('Eva'), await user('Fil')];
  await call('POST', '/friends', { nickname: 'Eva' }, dan.token);
  await call('POST', `/friends/${dan.id}/accept`, {}, eva.token);

  assert.equal((await call('POST', `/friends/${fil.id}/invite`, { gameId: 'peaks', roomCode: 'ABCDE' }, dan.token)).body.error, 'NOT_FRIENDS');
  await call('POST', `/friends/${eva.id}/invite`, { gameId: 'peaks', roomCode: 'ABCDE' }, dan.token);
  await call('POST', `/friends/${eva.id}/invite`, { gameId: 'spinyamb', roomCode: 'XYZ23' }, dan.token);
  const inv = (await call('GET', '/invites', undefined, eva.token)).body;
  assert.deepEqual(inv.map((i: any) => [i.from.name, i.gameId, i.roomCode]), [['Dan', 'spinyamb', 'XYZ23']]);
  await call('DELETE', `/invites/${inv[0].id}`, undefined, eva.token);
  assert.deepEqual((await call('GET', '/invites', undefined, eva.token)).body, []);
});

test('grupe: kod, uloge, izbacivanje, predaja vlasništva, izlazak', async () => {
  const [own, adm, mem] = [await user('Vlasnik'), await user('Admin1'), await user('Clan1')];
  const g = (await call('POST', '/groups', { name: 'Kafić Centar' }, own.token)).body;
  assert.equal(g.myRole, 'owner');
  assert.match(g.code, /^[A-Z2-9]{6}$/);
  assert.equal((await call('POST', '/groups', { name: 'x' }, own.token)).body.error, 'BAD_NAME');

  assert.equal((await call('POST', '/groups/join', { code: g.code.toLowerCase() }, adm.token)).body.myRole, 'member');
  await call('POST', '/groups/join', { code: g.code }, mem.token);
  assert.equal((await call('POST', '/groups/join', { code: g.code }, mem.token)).body.error, 'ALREADY_MEMBER');
  assert.equal((await call('POST', '/groups/join', { code: 'NEMA00' }, mem.token)).status, 404);

  // član ne smije, vlasnik unaprijedi admina
  assert.equal((await call('DELETE', `/groups/${g.id}/members/${adm.id}`, undefined, mem.token)).body.error, 'FORBIDDEN');
  await call('PATCH', `/groups/${g.id}/members/${adm.id}`, { role: 'admin' }, own.token);
  // admin mijenja kod i naziv, ali ne može izbaciti vlasnika
  const renamed = (await call('PATCH', `/groups/${g.id}`, { name: 'Kafić Centar 2' }, adm.token)).body;
  assert.equal(renamed.name, 'Kafić Centar 2');
  const newCode = (await call('POST', `/groups/${g.id}/code`, {}, adm.token)).body.code;
  assert.notEqual(newCode, g.code);
  assert.equal((await call('POST', '/groups/join', { code: g.code }, (await user('Kasno')).token)).status, 404, 'stari kod ne važi');
  assert.equal((await call('DELETE', `/groups/${g.id}/members/${own.id}`, undefined, adm.token)).body.error, 'FORBIDDEN');
  // admin izbaci člana
  const afterKick = (await call('DELETE', `/groups/${g.id}/members/${mem.id}`, undefined, adm.token)).body;
  assert.deepEqual(afterKick.members.map((m: any) => [m.name, m.role]), [['Vlasnik', 'owner'], ['Admin1', 'admin']]);
  assert.equal((await call('GET', `/groups/${g.id}`, undefined, mem.token)).body.error, 'NOT_MEMBER');

  // vlasnik ne može otići dok ne preda vlasništvo
  assert.equal((await call('POST', `/groups/${g.id}/leave`, {}, own.token)).body.error, 'OWNER_MUST_TRANSFER');
  const transferred = (await call('PATCH', `/groups/${g.id}/members/${adm.id}`, { role: 'owner' }, own.token)).body;
  assert.deepEqual(transferred.members.map((m: any) => [m.name, m.role]), [['Admin1', 'owner'], ['Vlasnik', 'admin']]);
  assert.equal((await call('POST', `/groups/${g.id}/leave`, {}, own.token)).body.deleted, false);
  // posljednji član odlazi → grupa se briše
  assert.equal((await call('POST', `/groups/${g.id}/leave`, {}, adm.token)).body.deleted, true);
  assert.deepEqual((await call('GET', '/groups', undefined, adm.token)).body, []);
});

test('grupe: najviše 5 grupa po igraču i 30 članova po grupi', async () => {
  const p = await user('Skupljac');
  for (let i = 0; i < 5; i++) assert.equal((await call('POST', '/groups', { name: `Grupa ${i}` }, p.token)).status, 200);
  assert.equal((await call('POST', '/groups', { name: 'Šesta' }, p.token)).body.error, 'GROUP_LIMIT');
  assert.equal((await call('GET', '/groups', undefined, p.token)).body.length, 5);

  // 30 članova: vlasnik + 29, trideset prvi ne može ući
  const owner = await user('Puna');
  const g = (await call('POST', '/groups', { name: 'Mala grupa' }, owner.token)).body;
  const { DEFAULT_SOCIAL_LIMITS } = await import('../src/social');
  const others = [];
  for (let i = 0; i < DEFAULT_SOCIAL_LIMITS.maxGroupSize - 1; i++) others.push(await user(`Clan${String(i).padStart(2, '0')}x`));
  for (const o of others) assert.equal((await call('POST', '/groups/join', { code: g.code }, o.token)).status, 200);
  const late = await user('Visak');
  assert.equal((await call('POST', '/groups/join', { code: g.code }, late.token)).body.error, 'GROUP_FULL');
});
