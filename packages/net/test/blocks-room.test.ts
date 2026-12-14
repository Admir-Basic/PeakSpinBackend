import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bestBlocksPlacement } from '@peakspin/bots';
import { BlocksEngine, type BlocksState } from '@peakspin/engine-blocks';
import { PROTOCOL_VERSION, type HostMessage, type WireAction } from '@peakspin/protocol';
import { BLOCKS_RACE_RULES, applyRoomSettings, defaultRoomSettings, type BlocksRules } from '@peakspin/rules-schema';
import { ManualClock, RoomHost, verifyMatch, type PeerHandle } from '../src/index';

/** Telefon u testu: sat lokalno (tick se šalje samo kad završi partiju), napad upiše kao svoju akciju. */
class BlocksClient {
  inbox: HostMessage[] = [];
  handle: PeerHandle | null = null;
  state: BlocksState | null = null;
  startWall = 0;
  nextMove = 0;
  ranking: Extract<HostMessage, { t: 'end' }>['ranking'] | null = null;

  constructor(
    readonly room: RoomHost,
    readonly clock: ManualClock,
    readonly playerId: string,
    /** razmak između komada (ms); 0 = loš igrač, samo baca komad gdje je */
    readonly moveMs: number,
  ) {}

  connect() {
    this.handle = this.room.attach({ send: (m) => this.onMessage(m), close: () => {} });
    this.handle.receive({ t: 'join', protocolVersion: PROTOCOL_VERSION, playerId: this.playerId, name: this.playerId, code: this.room.code });
  }

  elapsed() {
    return this.clock.now() - this.startWall;
  }

  private apply(a: WireAction) {
    const r = BlocksEngine.applyAction(this.state!, a as never);
    assert.ok(r.ok, `${this.playerId}: ${a.type} odbijen lokalno`);
    this.state = r.state;
  }

  private onMessage(m: HostMessage) {
    this.inbox.push(m);
    if (m.t === 'rejected') assert.fail(`${this.playerId}: host odbio ${m.action.type}: ${m.code}`);
    if (m.t === 'start') {
      this.startWall = this.clock.now() + m.startsInMs;
      this.state = BlocksEngine.createGame({ rules: m.match.rules as BlocksRules, seed: m.seed, setup: {} });
      this.apply({ type: 'start', at: 0 });
    }
    if (m.t === 'raceEnd' && this.state?.status === 'playing') this.apply({ type: 'raceEnd', at: Math.max(this.state.nowMs, m.at) });
    if (m.t === 'attack' && this.state?.status === 'playing') this.send({ type: 'garbage', lines: m.lines });
    if (m.t === 'end') this.ranking = m.ranking;
  }

  send(input: Record<string, unknown>) {
    const a = { ...input, at: Math.max(this.state!.nowMs, this.elapsed()) } as WireAction;
    this.apply(a);
    this.handle!.receive({ t: 'action', action: a });
  }

  step() {
    const s = this.state;
    if (!s || s.status !== 'playing' || this.elapsed() < 0) return;
    const at = Math.max(s.nowMs, this.elapsed());
    const r = BlocksEngine.applyAction(s, { type: 'tick', at });
    if (r.ok) {
      this.state = r.state;
      if (r.state.status === 'ended') return this.handle!.receive({ t: 'action', action: { type: 'tick', at } });
    }
    if (this.elapsed() < this.nextMove) return;
    this.nextMove = this.elapsed() + (this.moveMs || 400);
    if (!this.moveMs) return this.send({ type: 'hardDrop' });
    const plan = bestBlocksPlacement(this.state!);
    if (plan) for (const input of plan.inputs) this.send(input);
  }
}

function makeRoom(clock: ManualClock, versus: boolean, lastStanding: boolean) {
  const settings = { ...defaultRoomSettings('blocks', BLOCKS_RACE_RULES), versus, firstEnds: lastStanding };
  const rules = applyRoomSettings('blocks', BLOCKS_RACE_RULES, settings);
  return new RoomHost({ code: 'BLK1', matchId: 'm-blocks', seed: 'blocks-seed', rulesVersion: 1, match: { gameId: 'blocks', rules, setup: {} }, hostPlayerId: 'a', clock });
}

function run(clock: ManualClock, clients: BlocksClient[], until: () => boolean, maxMs = 200_000) {
  for (let t = 0; t < maxMs && !until(); t += 100) {
    clock.advance(100);
    for (const c of clients) c.step();
  }
}

test('Blokovi dvoboj: napad ide protivniku, on ga upiše sam, zadnji preživjeli pobjeđuje, replay prolazi', () => {
  const clock = new ManualClock();
  const room = makeRoom(clock, true, true);
  assert.equal(room.match.gameId === 'blocks' && room.match.rules.versus.enabled, true);
  // a slaže brzo, b sporije: a šalje redove, b ih dobija i puni tablu
  const a = new BlocksClient(room, clock, 'a', 450);
  const b = new BlocksClient(room, clock, 'b', 1300);
  a.connect();
  b.connect();
  room.start();
  run(clock, [a, b], () => !!a.ranking && !!b.ranking);

  assert.ok(a.ranking && b.ranking, 'meč završen');
  // b je napunio tablu prije isteka vremena, pa je partija gotova i za a (lastStanding)
  assert.equal(b.state!.endReason, 'topOut');
  assert.ok(room.elapsed() < 120_000, 'kraj prije isteka vremena');
  assert.equal(a.state!.endReason, 'raceEnded');
  assert.equal(a.ranking![0]!.playerId, 'a');
  assert.equal(a.ranking![1]!.place, 2);

  // napad: host ga šalje samo protivniku, a protivnik ga upiše kao svoju akciju
  const attacks = b.inbox.filter((m) => m.t === 'attack');
  assert.equal(a.inbox.filter((m) => m.t === 'attack' && m.from === 'a').length, 0);
  assert.ok(a.state!.sent > 0 && attacks.length > 0, `a poslao ${a.state!.sent}`);
  const sentToB = attacks.reduce((n, m) => n + (m.t === 'attack' ? m.lines : 0), 0);
  // napad koji stigne kad je b već lokalno napunio tablu se ne upiše
  assert.ok(b.state!.received <= sentToB && (sentToB === 0 || b.state!.received > 0));

  // progress nosi visine kolona za malu tablu protivnika
  const pr = [...a.inbox].reverse().find((m) => m.t === 'progress');
  assert.ok(pr && pr.t === 'progress' && pr.players.every((p) => Array.isArray(p.heights) && p.heights.length === 9));

  // server ponovo odigra oba replaya i dobije isto
  const verdicts = verifyMatch({ matchId: room.matchId, seed: room.seed, rulesVersion: 1, match: room.match }, room.replays());
  for (const v of verdicts) assert.equal(v.verdict.valid, true, `${v.playerId}: ${JSON.stringify(v.verdict)}`);
});

test('Blokovi utrka bez dvoboja: nema napada, poredak po bodovima, ko napuni tablu čeka kraj vremena', () => {
  const clock = new ManualClock();
  const room = makeRoom(clock, false, false);
  const a = new BlocksClient(room, clock, 'a', 700);
  const b = new BlocksClient(room, clock, 'b', 0);
  a.connect();
  b.connect();
  room.start();
  run(clock, [a, b], () => !!a.ranking);
  assert.ok(a.ranking);
  assert.equal(a.inbox.filter((m) => m.t === 'attack').length + b.inbox.filter((m) => m.t === 'attack').length, 0);
  assert.ok(room.elapsed() >= 120_000, 'utrka traje do kraja vremena');
  assert.equal(a.state!.endReason, 'timeUp');
  const better = a.state!.score >= b.state!.score ? 'a' : 'b';
  assert.equal(a.ranking![0]!.playerId, better);
  const verdicts = verifyMatch({ matchId: room.matchId, seed: room.seed, rulesVersion: 1, match: room.match }, room.replays());
  for (const v of verdicts) assert.equal(v.verdict.valid, true, `${v.playerId}: ${JSON.stringify(v.verdict)}`);
});
