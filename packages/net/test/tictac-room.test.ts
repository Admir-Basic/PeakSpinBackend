import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tictacBotAction } from '@peakspin/bots';
import type { TictacState } from '@peakspin/engine-tictac';
import { PROTOCOL_VERSION, type HostMessage } from '@peakspin/protocol';
import { TICTAC_DEFAULT_RULES, applyRoomSettings, defaultRoomSettings, tictacPoints, type RoomSettings } from '@peakspin/rules-schema';
import { ManualClock, RoomHost, verifyMatch, type PeerHandle } from '../src/index';

/** Telefon u testu: crta samo ono što domaćin pošalje (`shared`), a na potezu igra kao srednji bot. */
class TictacClient {
  inbox: HostMessage[] = [];
  handle: PeerHandle | null = null;
  state: TictacState | null = null;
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
      assert.equal(m.match.gameId, 'tictac');
      if (m.match.gameId === 'tictac') this.seat = m.match.setup.seats!.findIndex((x) => x.playerId === this.playerId);
    }
    if (m.t === 'shared') {
      this.state = m.state as unknown as TictacState;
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
    const a = tictacBotAction({ ...this.state!, seed: 'x' }, 'medium', 0, `client-${this.playerId}`);
    this.handle.receive({ t: 'action', action: { ...a, at: 0 } as never });
  }
}

function makeRoom(clock: ManualClock, s: RoomSettings, code = 'TICT') {
  const rules = applyRoomSettings('tictac', TICTAC_DEFAULT_RULES, s);
  return new RoomHost({
    code,
    matchId: `m-${code}`,
    seed: `seed-${code}`,
    rulesVersion: 1,
    match: { gameId: 'tictac', rules, setup: { colors: [0, 1] } },
    settings: s,
    editable: true,
    configure: (x) => ({ gameId: 'tictac', rules: applyRoomSettings('tictac', TICTAC_DEFAULT_RULES, x), setup: { colors: [0, 1] } }),
    hostPlayerId: 'a',
    clock,
  });
}

function run(clock: ManualClock, clients: TictacClient[], until: () => boolean, maxMs = 2_000_000) {
  for (let t = 0; t < maxMs && !until(); t += 100) {
    clock.advance(100);
    for (const c of clients) c.step();
  }
}

for (const mode of ['classic', 'nesting', 'ultimate'] as const) {
  test(`Iks-oks soba (${mode}): dva čovjeka, isto stanje, poredak i zajednički replay`, () => {
    const clock = new ManualClock();
    const settings = { ...defaultRoomSettings('tictac', TICTAC_DEFAULT_RULES, mode) };
    assert.deepEqual([settings.sub, settings.timeSec, settings.seats], [mode, 15, 2]);
    const room = makeRoom(clock, settings, `T${mode.slice(0, 3).toUpperCase()}`);
    const a = new TictacClient(room, clock, 'a');
    const b = new TictacClient(room, clock, 'b');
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
    assert.equal(a.state!.mode, mode);
    const out = room.tictacOutcome!;
    assert.deepEqual(out.kinds, ['human', 'human']);
    assert.equal(out.mode, mode);
    const p0 = tictacPoints({ places: out.seats.map((x) => x.place), draw: out.draw }, 'human', 0, mode);
    if (!out.draw) assert.equal(p0, out.seats[0]!.place === 1 ? (mode === 'ultimate' ? 30 : 15) : 0);
    const verdicts = verifyMatch({ matchId: room.matchId, seed: room.seed, rulesVersion: 1, match: room.match }, room.replays());
    for (const v of verdicts) assert.equal(v.verdict.valid, true, `${v.playerId}: ${JSON.stringify(v.verdict)}`);
  });
}

test('Iks-oks soba: čovjek i bot, tuđi potez se odbija, sat poteza preskače, treći igrač ne sjeda', () => {
  const clock = new ManualClock();
  const settings: RoomSettings = { ...defaultRoomSettings('tictac', TICTAC_DEFAULT_RULES, 'classic'), timeSec: 5, seats: 4, bots: 'easy' };
  const room = makeRoom(clock, settings, 'TIC2');
  const a = new TictacClient(room, clock, 'a');
  a.connect();
  assert.equal(room.start(), null);
  assert.equal(room.seats.length, 2, 'iks-oks je uvijek za dvoje');
  clock.advance(3500);
  a.idle = true;
  clock.advance(6000);
  assert.ok(a.inbox.some((m) => m.t === 'shared' && m.events.some((e) => e.type === 'skipped')));
  a.expectReject = true;
  const before = a.inbox.length;
  a.handle!.receive({ t: 'action', action: { type: 'place', at: 0, cell: 99 } as never });
  assert.ok(a.inbox.slice(before).some((m) => m.t === 'rejected'));
  a.expectReject = false;
  a.idle = false;
  run(clock, [a], () => !!a.ranking);
  assert.ok(a.ranking);
  assert.equal(a.ranking!.length, 2);
});
