import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ludoBotAction } from '@peakspin/bots';
import { ludoMoves, type LudoState } from '@peakspin/engine-ludo';
import { PROTOCOL_VERSION, type HostMessage } from '@peakspin/protocol';
import { LUDO_RACE_RULES, applyRoomSettings, defaultRoomSettings, type RoomSettings } from '@peakspin/rules-schema';
import { ManualClock, RoomHost, verifyMatch, type PeerHandle } from '../src/index';

/**
 * Telefon u testu: crta samo ono što domaćin pošalje (`shared`), a kad je na potezu pošalje bacanje ili potez
 * poslije `thinkMs`. `idle` = ne igra (sat poteza ističe), `gone` = prekinuo vezu.
 */
class LudoClient {
  inbox: HostMessage[] = [];
  handle: PeerHandle | null = null;
  state: LudoState | null = null;
  seat = -1;
  lastI = -1;
  idle = false;
  /** test sam šalje pogrešan potez: odbijanje je očekivano */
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
      assert.equal(m.seed, 'hidden', 'seed (kocka) ne ide telefonu');
      this.startWall = this.clock.now() + m.startsInMs;
      assert.equal(m.match.gameId, 'ludo');
      if (m.match.gameId === 'ludo') this.seat = m.match.setup.seats!.findIndex((x) => x.playerId === this.playerId);
    }
    if (m.t === 'shared') {
      assert.ok(m.i >= this.lastI, 'stanja stižu redom');
      assert.equal((m.state as { seed?: string }).seed, undefined, 'stanje je bez seeda');
      this.lastI = m.i;
      this.state = m.state as unknown as LudoState;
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
    const s = this.state!;
    // telefon zna legalne poteze iz stanja (pravila su u stanju), bira kao srednji bot (i pojačanja u Zabavi)
    const a = ludoBotAction({ ...s, seed: 'x' }, 'medium', 0, 'client');
    if (a.type === 'power') {
      const { seat: _seat, ...wire } = a;
      return this.handle.receive({ t: 'action', action: { ...wire, at: 0 } });
    }
    if (s.phase === 'roll') return this.handle.receive({ t: 'action', action: { type: 'roll', at: 0 } });
    assert.ok(ludoMoves(s, this.seat, s.dice!).includes((a as { piece: number }).piece));
    this.handle.receive({ t: 'action', action: { type: 'move', at: 0, piece: (a as { piece: number }).piece } });
  }

  leave() {
    this.handle!.receive({ t: 'leave' });
    this.handle = null;
  }
}

function makeRoom(clock: ManualClock, s: RoomSettings, code = 'LUDO') {
  const rules = applyRoomSettings('ludo', LUDO_RACE_RULES, s);
  return new RoomHost({
    code,
    matchId: `m-${code}`,
    seed: `seed-${code}`,
    rulesVersion: 1,
    match: { gameId: 'ludo', rules, setup: { colors: [0, 2] } },
    settings: s,
    editable: true,
    configure: (x) => ({ gameId: 'ludo', rules: applyRoomSettings('ludo', LUDO_RACE_RULES, x), setup: { colors: [0, 2] } }),
    hostPlayerId: 'a',
    clock,
  });
}

function run(clock: ManualClock, clients: LudoClient[], until: () => boolean, maxMs = 3_000_000) {
  for (let t = 0; t < maxMs && !until(); t += 100) {
    clock.advance(100);
    for (const c of clients) c.step();
  }
}

test('Ne ljuti se soba: dva čovjeka i dva bota, isto stanje svima, poredak i zajednički replay', () => {
  const clock = new ManualClock();
  const settings = defaultRoomSettings('ludo', LUDO_RACE_RULES);
  assert.deepEqual([settings.timeSec, settings.seats, settings.bots, settings.firstEnds], [15, 4, 'medium', false]);
  const room = makeRoom(clock, settings);
  const a = new LudoClient(room, clock, 'a');
  const b = new LudoClient(room, clock, 'b');
  a.connect();
  b.connect();
  assert.equal(room.start(), null);
  assert.deepEqual(
    room.seats.map((x) => [x.playerId, x.bot ?? null]),
    [
      ['a', null],
      ['b', null],
      ['bot:2', 'medium'],
      ['bot:3', 'medium'],
    ],
  );
  run(clock, [a, b], () => !!(a.ranking && b.ranking));
  assert.ok(a.ranking && b.ranking, 'partija završena');
  assert.equal(a.ranking.length, 4, 'u poretku su i botovi');
  assert.deepEqual(
    a.ranking.map((r) => r.place),
    [1, 2, 3, 4],
  );
  // oba telefona imaju isto zadnje stanje
  assert.deepEqual(a.state, b.state);
  assert.equal(a.state!.status, 'ended');
  // bodovi: 10 po igraču iza + pojedene figure
  const first = a.ranking[0]!;
  assert.ok(first.score >= 30);
  // ishod za rang listu (faza 5): plasman po mjestu, ko sjedi, Klasik
  const out = room.ludoOutcome!;
  assert.equal(out.fun, false);
  assert.deepEqual(out.kinds, ['human', 'human', 'medium', 'medium']);
  assert.deepEqual(
    out.seats.map((x) => x.place).sort(),
    [1, 2, 3, 4],
  );
  assert.equal(out.seats.find((x) => x.place === 1)!.playerId, first.playerId);

  const replays = room.replays();
  assert.deepEqual(
    replays.map((r) => r.playerId),
    ['a', 'b'],
  );
  const verdicts = verifyMatch({ matchId: room.matchId, seed: room.seed, rulesVersion: 1, match: room.match }, replays);
  for (const v of verdicts) assert.equal(v.verdict.valid, true, `${v.playerId}: ${JSON.stringify(v.verdict)}`);
  // pogrešan seed = drugačije kocke, replay ne prolazi
  const bad = verifyMatch({ matchId: room.matchId, seed: 'drugi', rulesVersion: 1, match: room.match }, replays);
  assert.equal(bad[0]!.verdict.valid, false);
});

test('Ne ljuti se soba: tuđi potez se odbija, sat poteza odigra sam, izašlog igrača mijenja bot', () => {
  const clock = new ManualClock();
  const settings: RoomSettings = { ...defaultRoomSettings('ludo', LUDO_RACE_RULES), timeSec: 10 };
  delete settings.bots;
  const room = makeRoom(clock, settings, 'LUD2');
  const a = new LudoClient(room, clock, 'a');
  const b = new LudoClient(room, clock, 'b');
  a.connect();
  b.connect();
  room.start();
  assert.equal(room.seats.length, 2, 'bez botova sjede samo ljudi');
  clock.advance(3000);
  // b nije na potezu
  const before = b.inbox.length;
  b.expectReject = true;
  b.handle!.receive({ t: 'action', action: { type: 'roll', at: 0 } });
  const rej = b.inbox.slice(before).find((m) => m.t === 'rejected');
  assert.ok(rej && rej.t === 'rejected' && rej.code === 'NOT_YOUR_TURN');
  b.expectReject = false;

  // a ne igra: poslije 10 s domaćin sam baci (timeout)
  a.idle = true;
  clock.advance(11_000);
  const timedOut = b.inbox.some((m) => m.t === 'shared' && m.events.some((e) => e.type === 'timedOut'));
  assert.ok(timedOut, 'sat poteza je istekao i domaćin je odigrao');

  // a izlazi: njegovo mjesto preuzima bot, partija ide do kraja
  a.idle = false;
  a.leave();
  run(clock, [b], () => !!b.ranking);
  assert.ok(b.ranking, 'partija završena i bez igrača a');
  assert.equal(b.ranking!.length, 2);
  const verdicts = verifyMatch({ matchId: room.matchId, seed: room.seed, rulesVersion: 1, match: room.match }, room.replays());
  for (const v of verdicts) assert.equal(v.verdict.valid, true, `${v.playerId}: ${JSON.stringify(v.verdict)}`);
});

test('Ne ljuti se soba: povratak u meč dobije trenutno stanje bez animacije, Igraj opet vraća lobi', () => {
  const clock = new ManualClock();
  const room = makeRoom(clock, { ...defaultRoomSettings('ludo', LUDO_RACE_RULES), seats: 2 }, 'LUD3');
  // soba prima onoliko ljudi koliko je mjesta za stolom
  assert.equal(room.info.maxPlayers, 2);
  const a = new LudoClient(room, clock, 'a');
  a.connect();
  // sa botovima je dovoljan jedan čovjek
  assert.equal(room.info.minPlayers, 1);
  assert.equal(room.start(), null);
  run(clock, [a], () => (a.state?.turns ?? 0) > 6, 120_000);
  const b = new LudoClient(room, clock, 'a');
  b.connect();
  const shared = b.inbox.filter((m) => m.t === 'shared');
  assert.equal(shared.length, 1);
  assert.equal(shared[0]!.t === 'shared' && shared[0]!.events.length, 0);
  assert.deepEqual(b.state, a.state);
  run(clock, [b], () => !!b.ranking);
  assert.ok(b.ranking);
  assert.equal(room.rematch(), null);
  assert.equal(room.status, 'lobby');
  assert.equal(room.seats.length, 0);
});

test('Ne ljuti se soba, Zabava: "?" polja, pojačanja od telefona i botova, replay', () => {
  const clock = new ManualClock();
  const room = makeRoom(clock, { ...defaultRoomSettings('ludo', LUDO_RACE_RULES), powers: true }, 'LUD4');
  const a = new LudoClient(room, clock, 'a');
  const b = new LudoClient(room, clock, 'b');
  a.connect();
  b.connect();
  assert.equal(room.start(), null);
  assert.equal(room.match.gameId === 'ludo' && room.match.rules.powers.enabled, true);
  run(clock, [a, b], () => !!(a.ranking && b.ranking));
  assert.ok(a.ranking, 'partija završena');
  const used = a.inbox.flatMap((m) => (m.t === 'shared' ? m.events : [])).filter((e) => e.type === 'powerUsed') as unknown as { seat: number }[];
  assert.ok(used.length > 0, 'pojačanja su korištena');
  assert.ok(used.some((e) => e.seat < 2), 'i telefoni su ih koristili');
  assert.equal(room.ludoOutcome!.fun, true, 'Zabava ne ide na rang listu');
  const verdicts = verifyMatch({ matchId: room.matchId, seed: room.seed, rulesVersion: 1, match: room.match }, room.replays());
  for (const v of verdicts) assert.equal(v.verdict.valid, true, `${v.playerId}: ${JSON.stringify(v.verdict)}`);
});
