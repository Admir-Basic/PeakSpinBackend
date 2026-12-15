import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bestBlockFitPlacement } from '@peakspin/bots';
import { BlockFitEngine, placements, type BlockFitState } from '@peakspin/engine-blockfit';
import { PROTOCOL_VERSION, type HostMessage, type WireAction } from '@peakspin/protocol';
import { BLOCKFIT_RACE_RULES, applyRoomSettings, defaultRoomSettings, type BlockFitRules } from '@peakspin/rules-schema';
import { ManualClock, RoomHost, verifyMatch, type PeerHandle } from '../src/index';

/** Telefon u testu: postavlja komad svakih `moveMs`; `smart` = bot, inače prvo slobodno mjesto (loš igrač). */
class BlockFitClient {
  inbox: HostMessage[] = [];
  handle: PeerHandle | null = null;
  state: BlockFitState | null = null;
  startWall = 0;
  nextMove = 0;
  ranking: Extract<HostMessage, { t: 'end' }>['ranking'] | null = null;

  constructor(
    readonly room: RoomHost,
    readonly clock: ManualClock,
    readonly playerId: string,
    readonly moveMs: number,
    readonly smart: boolean,
  ) {}

  connect() {
    this.handle = this.room.attach({ send: (m) => this.onMessage(m), close: () => {} });
    this.handle.receive({ t: 'join', protocolVersion: PROTOCOL_VERSION, playerId: this.playerId, name: this.playerId, code: this.room.code });
  }

  elapsed() {
    return this.clock.now() - this.startWall;
  }

  private apply(a: WireAction) {
    const r = BlockFitEngine.applyAction(this.state!, a as never);
    assert.ok(r.ok, `${this.playerId}: ${a.type} odbijen lokalno`);
    this.state = r.state;
  }

  private onMessage(m: HostMessage) {
    this.inbox.push(m);
    if (m.t === 'rejected') assert.fail(`${this.playerId}: host odbio ${m.action.type}: ${m.code}`);
    if (m.t === 'start') {
      this.startWall = this.clock.now() + m.startsInMs;
      this.state = BlockFitEngine.createGame({ rules: m.match.rules as BlockFitRules, seed: m.seed, setup: {} });
      this.apply({ type: 'start', at: 0 });
    }
    if (m.t === 'end') this.ranking = m.ranking;
    // dvoboj: kamenje od protivnika ide kao svoja akcija
    if (m.t === 'attack' && this.state?.status === 'playing') this.send({ type: 'stones', count: m.lines });
  }

  send(input: Record<string, unknown>) {
    const a = { ...input, at: Math.max(this.state!.nowMs, this.elapsed()) } as WireAction;
    this.apply(a);
    this.handle!.receive({ t: 'action', action: a });
  }

  step() {
    const s = this.state;
    if (!s || s.status !== 'playing' || this.elapsed() < 0) return;
    if (this.elapsed() >= s.timeLimitMs) return this.send({ type: 'tick' });
    if (this.elapsed() < this.nextMove) return;
    this.nextMove = this.elapsed() + this.moveMs;
    if (this.smart) {
      const p = bestBlockFitPlacement(s);
      if (p) this.send({ type: 'place', slot: p.slot, x: p.x, y: p.y });
      return;
    }
    // loš igrač: prvi komad na prvo slobodno mjesto
    for (const [slot, p] of s.tray.entries()) {
      const at = p ? placements(s.board, s.size, p.shape)[0] : undefined;
      if (at) return this.send({ type: 'place', slot, x: at.x, y: at.y });
    }
  }
}

test('Slagalica utrka: isti komadi, ko ostane bez mjesta čeka kraj sata, poredak po bodovima, replay prolazi', () => {
  const clock = new ManualClock();
  const settings = defaultRoomSettings('blockfit', BLOCKFIT_RACE_RULES);
  assert.equal(settings.timeSec, 180);
  assert.equal(settings.firstEnds, false);
  const rules = applyRoomSettings('blockfit', BLOCKFIT_RACE_RULES, { ...settings, timeSec: 60 });
  assert.equal(rules.time.limitSec, 60);
  const room = new RoomHost({ code: 'FIT1', matchId: 'm-blockfit', seed: 'blockfit-seed', rulesVersion: 1, match: { gameId: 'blockfit', rules, setup: {} }, hostPlayerId: 'a', clock });
  const a = new BlockFitClient(room, clock, 'a', 2500, true);
  const b = new BlockFitClient(room, clock, 'b', 300, false);
  a.connect();
  b.connect();
  room.start();
  for (let t = 0; t < 200_000 && !(a.ranking && b.ranking); t += 100) {
    clock.advance(100);
    a.step();
    b.step();
  }
  assert.ok(a.ranking && b.ranking, 'meč završen');
  // loš igrač napuni tablu prije kraja, ali utrka traje do kraja sata
  assert.equal(b.state!.endReason, 'noMoves');
  assert.equal(a.state!.endReason, 'timeUp');
  assert.ok(room.elapsed() >= 60_000, 'utrka traje do kraja vremena');
  const better = a.state!.score >= b.state!.score ? 'a' : 'b';
  assert.equal(a.ranking![0]!.playerId, better);
  assert.equal(a.ranking!.find((r) => r.playerId === 'a')!.detail, a.state!.lines);

  // napredak = proteklo vrijeme, bodovi uživo
  const pr = [...a.inbox].reverse().find((m) => m.t === 'progress');
  assert.ok(pr && pr.t === 'progress' && pr.players.some((p) => p.playerId === 'b' && p.ended));

  const verdicts = verifyMatch({ matchId: room.matchId, seed: room.seed, rulesVersion: 1, match: room.match }, room.replays());
  for (const v of verdicts) assert.equal(v.verdict.valid, true, `${v.playerId}: ${JSON.stringify(v.verdict)}`);
});

test('Slagalica dvoboj: više linija odjednom šalje kamenje protivniku, replay sa kamenjem prolazi', () => {
  const clock = new ManualClock();
  const settings = defaultRoomSettings('blockfit', BLOCKFIT_RACE_RULES);
  assert.equal(settings.versus, false);
  const rules = applyRoomSettings('blockfit', BLOCKFIT_RACE_RULES, { ...settings, timeSec: 120, versus: true });
  assert.equal(rules.versus.enabled, true);
  assert.equal(defaultRoomSettings('blockfit', rules).versus, true);
  const room = new RoomHost({ code: 'FIT2', matchId: 'm-blockfit-vs', seed: 'blockfit-vs', rulesVersion: 1, match: { gameId: 'blockfit', rules, setup: {} }, hostPlayerId: 'a', clock });
  const a = new BlockFitClient(room, clock, 'a', 400, true);
  const b = new BlockFitClient(room, clock, 'b', 400, true);
  a.connect();
  b.connect();
  room.start();
  for (let t = 0; t < 300_000 && !(a.ranking && b.ranking); t += 100) {
    clock.advance(100);
    a.step();
    b.step();
  }
  assert.ok(a.ranking && b.ranking, 'meč završen');
  const got = (c: BlockFitClient) => c.inbox.filter((m) => m.t === 'attack');
  assert.ok(got(a).length + got(b).length > 0, 'bar jedan napad');
  assert.ok(a.state!.stonesReceived + b.state!.stonesReceived > 0, 'kamenje je palo');
  // niko ne dobija svoj napad
  assert.equal(got(a).filter((m) => m.t === 'attack' && m.from === 'a').length, 0);
  const verdicts = verifyMatch({ matchId: room.matchId, seed: room.seed, rulesVersion: 1, match: room.match }, room.replays());
  for (const v of verdicts) assert.equal(v.verdict.valid, true, `${v.playerId}: ${JSON.stringify(v.verdict)}`);
});
