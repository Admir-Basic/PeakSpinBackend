import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { Client, type Room } from '@colyseus/sdk';
import { ONLINE_ROOM } from '@peakspin/net';
import { VOICE_MESSAGE, type VoiceClientMessage, type VoiceHostMessage } from '@peakspin/protocol';
import { createServer } from '../src/app';
import { testDatabase } from './db';

const GAME_PORT = 25951;
const HTTP_PORT = 25952;
let server: Awaited<ReturnType<typeof createServer>>;

before(async () => {
  const { db } = await testDatabase('voice');
  server = await createServer(
    { gamePort: GAME_PORT, httpPort: HTTP_PORT, host: '127.0.0.1', voice: { stunUrls: ['stun:stun.example:3478'], turnUrls: ['turn:turn.example:3478'], turnSecret: 'tajna', turnTtlSec: 3600 } },
    { db },
  );
  await server.listen();
});
after(async () => {
  await server.close();
  await server.db.$disconnect();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const client = () => new Client(`ws://127.0.0.1:${GAME_PORT}`);

async function guest() {
  const s = (await fetch(`http://127.0.0.1:${HTTP_PORT}/auth/guest`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).then((r) => r.json())) as any;
  return { id: s.player.id as string, token: s.accessToken as string };
}

/** Igrač u sobi: pamti poruke glasa. */
class VoicePlayer {
  inbox: VoiceHostMessage[] = [];
  constructor(
    readonly id: string,
    readonly room: Room,
  ) {
    room.onMessage(VOICE_MESSAGE, (m: VoiceHostMessage) => this.inbox.push(m));
    room.onMessage('msg', () => {});
  }
  send(m: VoiceClientMessage) {
    this.room.send(VOICE_MESSAGE, m);
  }
  lastState() {
    return [...this.inbox].reverse().find((m) => m.t === 'state') as Extract<VoiceHostMessage, { t: 'state' }> | undefined;
  }
  signals() {
    return this.inbox.filter((m) => m.t === 'signal') as Extract<VoiceHostMessage, { t: 'signal' }>[];
  }
}

test('glas: samo igrači iz iste grupe, poruke za spajanje idu samo između uključenih', async () => {
  const [a, b, c] = [await guest(), await guest(), await guest()];
  // A i B su u istoj grupi, C nije ni sa kim
  await server.db.group.create({ data: { name: 'Društvo', code: 'GLAS01', members: { create: [{ playerId: a.id, role: 'owner' }, { playerId: b.id, role: 'member' }] } } });

  const roomA = await client().create(ONLINE_ROOM, { gameId: 'peaks', mode: 'private', variant: 'classic', accessToken: a.token });
  const A = new VoicePlayer(a.id, roomA);
  const B = new VoicePlayer(b.id, await client().joinById(roomA.roomId, { accessToken: b.token }));
  const C = new VoicePlayer(c.id, await client().joinById(roomA.roomId, { accessToken: c.token }));
  await sleep(300);

  // A vidi samo B; C nema nikoga (glas mu nije dostupan, ni ICE serveri)
  assert.deepEqual(A.lastState()?.peers.map((p) => p.playerId), [b.id]);
  assert.deepEqual(B.lastState()?.peers.map((p) => p.playerId), [a.id]);
  assert.deepEqual(C.lastState()?.peers, []);
  assert.deepEqual(C.lastState()?.iceServers, []);
  // TURN lozinka po coturn REST šemi
  const turn = A.lastState()!.iceServers.find((s) => s.username)!;
  assert.match(turn.username!, new RegExp(`^\\d+:${a.id}$`));
  assert.equal(turn.credential, createHmac('sha1', 'tajna').update(turn.username!).digest('base64'));

  // C ne može uključiti glas (nema s kim)
  C.send({ t: 'voice', on: true });
  A.send({ t: 'voice', on: true });
  await sleep(200);
  assert.equal(C.lastState()?.me.on, false);
  assert.equal(B.lastState()?.peers[0]?.on, true, 'B vidi da je A uključio glas');

  // dok B nije uključio, signal se ne prenosi
  A.send({ t: 'signal', to: b.id, signal: { kind: 'offer', sdp: 'v=0 prvi' } });
  await sleep(150);
  assert.equal(B.signals().length, 0);

  B.send({ t: 'voice', on: true });
  await sleep(150);
  A.send({ t: 'signal', to: b.id, signal: { kind: 'offer', sdp: 'v=0 drugi' } });
  A.send({ t: 'signal', to: c.id, signal: { kind: 'offer', sdp: 'v=0 za C' } });
  C.send({ t: 'signal', to: a.id, signal: { kind: 'offer', sdp: 'v=0 od C' } });
  B.send({ t: 'signal', to: a.id, signal: { kind: 'ice', candidate: 'candidate:1', sdpMid: '0', sdpMLineIndex: 0 } });
  await sleep(200);
  assert.deepEqual(
    B.signals().map((s) => [s.from, s.signal.kind]),
    [[a.id, 'offer']],
  );
  assert.equal((B.signals()[0]!.signal as { sdp: string }).sdp, 'v=0 drugi');
  assert.deepEqual(
    A.signals().map((s) => [s.from, s.signal.kind]),
    [[b.id, 'ice']],
    'od C ništa',
  );
  assert.equal(C.signals().length, 0);

  // utišan mikrofon se vidi kod drugog
  B.send({ t: 'muted', muted: true });
  await sleep(150);
  assert.equal(A.lastState()?.peers[0]?.muted, true);

  // B izađe: A vidi da B više nije u glasu
  await B.room.leave(true);
  await sleep(200);
  assert.deepEqual(A.lastState()?.peers, []);
  await roomA.leave(true);
  await C.room.leave(true);
});
