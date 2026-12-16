import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fiveBotAction } from '@peakspin/bots';
import type { FiveState } from '@peakspin/engine-five';
import { PROTOCOL_VERSION, type HostMessage } from '@peakspin/protocol';
import { FIVE_RACE_RULES, applyRoomSettings, defaultRoomSettings, type RoomSettings } from '@peakspin/rules-schema';
import { ManualClock, RoomHost, verifyMatch, type PeerHandle } from '../src/index';

/** Telefon u testu: crta samo ono što domaćin pošalje (`shared`), a na potezu stavi kamenčić kao srednji bot. */
class FiveClient {
  inbox: HostMessage[] = [];
  handle: PeerHandle | null = null;
  state: FiveState | null = null;
  seat = -1;
  idle = false;
  expectReject = false;
  startWall = 0;
  ranking: Extract<HostMessage, { t: 'end' }>['ranking'] | null = null;
  private due = Infinity;

  constructor(
    readonly room: RoomHost,
    readonly clock: ManualClock,
    readonly playerId: string,
    readonly thinkMs = 300,
  ) {}

  connect() {
    this.handle = this.room.attach({ send: (m) => this.onMessage(m), close: () => {} });
    this.handle.receive({ t: 'join', protocolVersion: PROTOCOL_VERSION, playerId: this.playerId, name: this.playerId, code: this.room.code });
  }

  private onMessage(m: HostMessage) {
    this.inbox.push(m);
    if (m.t === 'rejected' && !this.expectReject) assert.fail(`${this.playerId}: domaćin odbio ${m.action.type}: ${m.code}`);
    if (m.t === 'start') {
      this.startWall = this.clock.now() + m.startsInMs;
      assert.equal(m.match.gameId, 'five');
      if (m.match.gameId === 'five') this.seat = m.match.setup.seats!.findIndex((x) => x.playerId === this.playerId);
    }
    if (m.t === 'shared') {
      this.state = m.state as unknown as FiveState;
      this.due = this.myTurn() ? this.clock.now() + this.thinkMs : Infinity;
    }
    if (m.t === 'end') this.ranking = m.ranking;
  }

  myTurn() {
    const s = this.state;
    return !!s && s.status === 'playing' && s.current === this.seat;
  }

  step() {
    if (this.idle || !this.handle || this.clock.now() < Math.max(this.due, this.startWall) || !this.myTurn()) return;
    this.due = Infinity;
    const a = fiveBotAction({ ...this.state!, seed: 'x' }, 'medium', 0, `client-${this.playerId}`);
    if (a.type !== 'place') return;
    this.handle.receive({ t: 'action', action: { type: 'place', at: 0, x: a.x, y: a.y } });
  }
}

function makeRoom(clock: ManualClock, s: RoomSettings, code = 'FIVE') {
  const rules = applyRoomSettings('five', FIVE_RACE_RULES, s);
  return new RoomHost({
    code,
    matchId: `m-${code}`,
    seed: `seed-${code}`,
    rulesVersion: 1,
    match: { gameId: 'five', rules, setup: { colors: [0, 1] } },
    settings: s,
    editable: true,
    configure: (x) => ({ gameId: 'five', rules: applyRoomSettings('five', FIVE_RACE_RULES, x), setup: { colors: [0, 1] } }),
    hostPlayerId: 'a',
    clock,
  });
}

function run(clock: ManualClock, clients: FiveClient[], until: () => boolean, maxMs = 2_000_000) {
  for (let t = 0; t < maxMs && !until(); t += 100) {
    clock.advance(100);
    for (const c of clients) c.step();
  }
}

test('Pet u nizu soba: dva čovjeka, isto stanje, poredak i zajednički replay', () => {
  const clock = new ManualClock();
  const settings = { ...defaultRoomSettings('five', FIVE_RACE_RULES) };
  assert.deepEqual([settings.timeSec, settings.seats, settings.bots], [10, 2, 'medium']);
  const room = makeRoom(clock, settings);
  const a = new FiveClient(room, clock, 'a');
  const b = new FiveClient(room, clock, 'b');
  a.connect();
  b.connect();
  assert.equal(room.start(), null);
  assert.deepEqual(
    room.seats.map((x) => x.playerId),
    ['a', 'b'],
  );
  run(clock, [a, b], () => !!(a.ranking && b.ranking));
  assert.ok(a.ranking && b.ranking, 'partija završena');
  assert.deepEqual(a.state, b.state);
  const out = room.fiveOutcome!;
  assert.deepEqual(out.kinds, ['human', 'human']);
  const verdicts = verifyMatch({ matchId: room.matchId, seed: room.seed, rulesVersion: 1, match: room.match }, room.replays());
  for (const v of verdicts) assert.equal(v.verdict.valid, true, `${v.playerId}: ${JSON.stringify(v.verdict)}`);
});

test('Pet u nizu soba: jedan čovjek i bot, tuđi potez se odbija, sat poteza preskače', () => {
  const clock = new ManualClock();
  const settings: RoomSettings = { ...defaultRoomSettings('five', FIVE_RACE_RULES), timeSec: 5, seats: 3, bots: 'easy' };
  const room = makeRoom(clock, settings, 'FIV2');
  const a = new FiveClient(room, clock, 'a');
  a.connect();
  assert.equal(room.start(), null);
  assert.equal(room.seats.length, 3);
  assert.equal(room.match.gameId === 'five' && room.match.setup.colors.length, 3);
  clock.advance(3500);
  // a je prvi; ne igra, pa poslije 5 s domaćin preskoči
  a.idle = true;
  clock.advance(6000);
  assert.ok(a.inbox.some((m) => m.t === 'shared' && m.events.some((e) => e.type === 'skipped')));
  // a nije na potezu: odbijeno
  a.expectReject = true;
  const before = a.inbox.length;
  a.handle!.receive({ t: 'action', action: { type: 'place', at: 0, x: 9, y: 9 } });
  assert.ok(a.inbox.slice(before).some((m) => m.t === 'rejected'));
  a.expectReject = false;
  a.idle = false;
  run(clock, [a], () => !!a.ranking);
  assert.ok(a.ranking);
  assert.equal(a.ranking!.length, 3);
  assert.equal(a.state!.lineLength, 4, 'tri igrača slažu četiri');
});
