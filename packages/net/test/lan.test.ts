import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as net from 'node:net';
import { PROTOCOL_VERSION, type HostMessage } from '@peakspin/protocol';
import { SPINYAMB_DEFAULT_RULES } from '@peakspin/rules-schema';
import { LanClientTransport, LanHostServer, LoopbackTransport, RoomHost, systemClock, type TcpModuleLike, type Transport } from '../src/index';

const tcp = net as unknown as TcpModuleLike;

function waitFor<T extends HostMessage['t']>(tr: Transport, t: T, ms = 3000): Promise<Extract<HostMessage, { t: T }>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout čekajući ${t}`)), ms);
    const off = tr.onMessage((m) => {
      if (m.t === t) {
        clearTimeout(timer);
        off();
        resolve(m as Extract<HostMessage, { t: T }>);
      }
    });
  });
}

test('LAN preko pravog TCP-a: host (loopback) + gost (TCP), start, akcija, napredak, povratak', async () => {
  const room = new RoomHost({
    code: 'K7QX',
    matchId: 'm-tcp',
    seed: 'tcp-seed',
    rulesVersion: 1,
    match: { gameId: 'spinyamb', rules: SPINYAMB_DEFAULT_RULES, setup: { streamKey: 'shared' } },
    hostPlayerId: 'host',
    clock: systemClock,
    countdownMs: 50,
  });
  const server = new LanHostServer(room, tcp, systemClock, { port: 0, host: '127.0.0.1' });
  const port = await server.listen();

  const hostTr = new LoopbackTransport(room);
  hostTr.send({ t: 'join', protocolVersion: PROTOCOL_VERSION, playerId: 'host', name: 'Domaćin', code: 'K7QX' });
  await waitFor(hostTr, 'welcome');

  const guest = new LanClientTransport(tcp, { host: '127.0.0.1', port, code: 'K7QX' }, systemClock, { reconnectEveryMs: 50 });
  const opened = new Promise<void>((r) => guest.onStatus((s) => s === 'open' && r()));
  await opened;
  const welcome = waitFor(guest, 'welcome');
  guest.send({ t: 'join', protocolVersion: PROTOCOL_VERSION, playerId: 'guest', name: 'Gost', code: 'K7QX' });
  assert.equal((await welcome).room.players.length, 2);

  const starts = [waitFor(hostTr, 'start'), waitFor(guest, 'start')];
  assert.equal(room.start(), null);
  const [hs, gs] = await Promise.all(starts);
  assert.equal(gs!.seed, hs!.seed);
  assert.equal(gs!.match.gameId, 'spinyamb');
  await new Promise((r) => setTimeout(r, 80)); // odbrojavanje

  // gost zavrti: host javlja napredak oba igrača
  const progress = waitFor(hostTr, 'progress');
  guest.send({ t: 'action', action: { type: 'spin', at: 10 } });
  const p = await progress;
  assert.equal(p.players.length, 2);

  // prekid veze: klijent se sam vrati i dobije start sa svojom akcijom
  const rejoinStart = waitFor(guest, 'start', 4000);
  (guest as unknown as { socket: net.Socket }).socket.destroy();
  const back = await rejoinStart;
  assert.deepEqual(back.actions?.map((a) => a.type), ['spin']);
  assert.ok(back.startsInMs < 0, 'meč već traje');
  assert.ok(guest.rttMs !== null && guest.rttMs >= 0, 'ping/pong radi');

  guest.close();
  hostTr.close();
  room.close();
  await server.close();
});

test('LAN: pogrešan kod sobe zatvara vezu bez ponovnog spajanja', async () => {
  const room = new RoomHost({
    code: 'ABCD', matchId: 'm', seed: 's', rulesVersion: 1,
    match: { gameId: 'spinyamb', rules: SPINYAMB_DEFAULT_RULES, setup: { streamKey: 'shared' } },
    hostPlayerId: 'host', clock: systemClock,
  });
  const server = new LanHostServer(room, tcp, systemClock, { port: 0, host: '127.0.0.1' });
  const port = await server.listen();
  const c = new LanClientTransport(tcp, { host: '127.0.0.1', port, code: 'ZZZZ' }, systemClock, { reconnectEveryMs: 50 });
  await new Promise<void>((r) => c.onStatus((s) => s === 'open' && r()));
  const err = waitFor(c, 'error');
  const closed = new Promise<void>((r) => c.onStatus((s) => s === 'closed' && r()));
  c.send({ t: 'join', protocolVersion: PROTOCOL_VERSION, playerId: 'x', name: 'X', code: 'ZZZZ' });
  assert.equal((await err).code, 'BAD_CODE');
  await closed;
  assert.equal(c.status, 'closed');
  room.close();
  await server.close();
});

test('LAN host: pisanje na vezu koju je gost već zatvorio ne ruši host (react-native-tcp-socket baci "Socket is closed")', () => {
  const room = new RoomHost({
    code: 'K7QX',
    matchId: 'm-closed',
    seed: 'closed-seed',
    rulesVersion: 1,
    match: { gameId: 'spinyamb', rules: SPINYAMB_DEFAULT_RULES, setup: { streamKey: 'shared' } },
    hostPlayerId: 'host',
    clock: systemClock,
  });
  const handlers: Record<string, (x?: unknown) => void> = {};
  let destroyed = 0;
  const socket = {
    write: () => {
      throw new Error('Socket is closed.');
    },
    destroy: () => destroyed++,
    setEncoding: () => {},
    on: (ev: string, cb: (x?: unknown) => void) => (handlers[ev] = cb),
  };
  let onConnection: ((s: typeof socket) => void) | null = null;
  const fakeTcp = {
    createServer: (cb: (s: typeof socket) => void) => {
      onConnection = cb;
      return { listen: (_o: unknown, done?: () => void) => done?.(), close: (done?: () => void) => done?.(), on: () => {}, address: () => ({ port: 1 }) };
    },
    createConnection: () => socket,
  } as unknown as TcpModuleLike;
  const server = new LanHostServer(room, fakeTcp, systemClock, { livenessMs: 60_000 });
  void server.listen();
  onConnection!(socket);
  // join → host odgovori welcome → write baci; host zatvori vezu umjesto da greška ode dalje
  assert.doesNotThrow(() => handlers.data!(JSON.stringify({ t: 'join', protocolVersion: PROTOCOL_VERSION, playerId: 'g', name: 'Gost', code: 'K7QX' }) + '\n'));
  assert.equal(destroyed, 1);
  assert.doesNotThrow(() => handlers.data!('nije json\n'));
  void server.close();
  room.close();
});
