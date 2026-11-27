import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../src/app';
import { testDatabase } from './db';

let server: Awaited<ReturnType<typeof createServer>>;
const HTTP = 'http://127.0.0.1:25752';

before(async () => {
  const { db } = await testDatabase('account_delete');
  server = await createServer({ gamePort: 25751, httpPort: 25752, host: '127.0.0.1' }, { db, mailer: { sendLoginCode: async () => {} } });
  await server.listen();
});
after(async () => {
  await server.close();
  await server.db.$disconnect();
});

const mk = async (nick: string) => {
  const p = await server.db.player.create({ data: { nickname: nick, nicknameKey: nick.toLowerCase() } });
  await server.db.identity.create({ data: { playerId: p.id, provider: 'email', subject: `${nick.toLowerCase()}@x.com` } });
  return p;
};

test('brisanje naloga: igrač i podaci nestaju, grupa dobija novog vlasnika ili se briše', async () => {
  const db = server.db;
  const [owner, admin, member, other] = [await mk('Del_O'), await mk('Del_A'), await mk('Del_M'), await mk('Del_X')];
  const shared = await db.group.create({ data: { name: 'Zajednička', code: 'DELGR1' } });
  await db.groupMember.createMany({
    data: [
      { groupId: shared.id, playerId: owner.id, role: 'owner', joinedAt: new Date(1000) },
      { groupId: shared.id, playerId: member.id, role: 'member', joinedAt: new Date(2000) },
      { groupId: shared.id, playerId: admin.id, role: 'admin', joinedAt: new Date(3000) },
    ],
  });
  const solo = await db.group.create({ data: { name: 'Samo ja', code: 'DELGR2', members: { create: { playerId: owner.id, role: 'owner' } } } });
  await db.friendship.create({ data: { requesterId: owner.id, addresseeId: other.id, status: 'accepted' } });
  await db.scoreEntry.create({ data: { playerId: owner.id, gameId: 'peaks', score: 1234, seed: 'del-seed' } });
  await db.emailCode.create({ data: { email: 'del_o@x.com', codeHash: 'x', expiresAt: new Date(Date.now() + 60_000) } });

  const token = await server.tokens.signAccess({ sub: owner.id, gn: owner.guestNumber, reg: true, nick: 'Del_O' });
  assert.equal((await fetch(`${HTTP}/me`, { method: 'DELETE' })).status, 401);
  const res = await fetch(`${HTTP}/me`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { deleted: true });

  assert.equal(await db.player.findUnique({ where: { id: owner.id } }), null);
  assert.equal(await db.identity.count({ where: { playerId: owner.id } }), 0);
  assert.equal(await db.scoreEntry.count({ where: { seed: 'del-seed' } }), 0);
  assert.equal(await db.friendship.count({ where: { OR: [{ requesterId: owner.id }, { addresseeId: owner.id }] } }), 0);
  assert.equal(await db.emailCode.count({ where: { email: 'del_o@x.com' } }), 0);
  // admin naslijedi vlasništvo (iako se član pridružio ranije), grupa bez drugih članova nestane
  assert.equal((await db.groupMember.findUniqueOrThrow({ where: { groupId_playerId: { groupId: shared.id, playerId: admin.id } } })).role, 'owner');
  assert.equal((await db.groupMember.findUniqueOrThrow({ where: { groupId_playerId: { groupId: shared.id, playerId: member.id } } })).role, 'member');
  assert.equal(await db.group.findUnique({ where: { id: solo.id } }), null);
  // drugi put: nalog više ne postoji
  assert.equal((await fetch(`${HTTP}/me`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } })).status, 404);
});
