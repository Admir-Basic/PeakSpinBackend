import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PeaksEngine, type PeaksAction, type PeaksState } from '@peakspin/engine-peaks';
import { SpinYambEngine, availableCombinations, pickPoints, timerDeadline, type SpinYambAction, type SpinYambState } from '@peakspin/engine-spinyamb';
import { PROTOCOL_VERSION, type HostMessage, type MatchSetup, type WireAction } from '@peakspin/protocol';
import { PEAKS_DEFAULT_RULES, PeaksLayoutSchema, SPINYAMB_DEFAULT_RULES } from '@peakspin/rules-schema';
import { ManualClock, RoomHost, type PeerHandle } from '../src/index';

const layout = PeaksLayoutSchema.parse(JSON.parse(readFileSync(new URL('../../docs/examples/layouts/proto-1.json', import.meta.url), 'utf8')));

/** Klijent u testu: igra svoje engine stanje kao telefon i šalje akcije hostu. */
class FakeClient {
  inbox: HostMessage[] = [];
  handle: PeerHandle | null = null;
  closed = false;
  state: any = null;
  startWall = 0;
  ranking: Extract<HostMessage, { t: 'end' }>['ranking'] | null = null;
  errors: string[] = [];

  constructor(readonly room: RoomHost, readonly clock: ManualClock, readonly playerId: string, readonly name = playerId) {}

  connect(code = this.room.code, version = PROTOCOL_VERSION) {
    this.closed = false;
    this.handle = this.room.attach({ send: (m) => this.onMessage(m), close: () => (this.closed = true) });
    this.handle.receive({ t: 'join', protocolVersion: version, playerId: this.playerId, name: this.name, code });
  }

  disconnect() {
    this.handle?.closed();
    this.handle = null;
  }

  get engine(): any {
    return this.room.match.gameId === 'peaks' ? PeaksEngine : SpinYambEngine;
  }

  elapsed() {
    return this.clock.now() - this.startWall;
  }

  private apply(a: WireAction) {
    const r = this.engine.applyAction(this.state, a);
    assert.ok(r.ok, `${this.playerId}: ${a.type} odbijen lokalno: ${!r.ok && r.error.code}`);
    this.state = r.state;
  }

  private onMessage(m: HostMessage) {
    this.inbox.push(m);
    if (m.t === 'error') this.errors.push(m.code);
    if (m.t === 'rejected') assert.fail(`${this.playerId}: host odbio ${m.action.type}: ${m.code}`);
    if (m.t === 'start') {
      this.startWall = this.clock.now() + m.startsInMs;
      const setup = m.match.setup as any;
      this.state = this.engine.createGame({ rules: m.match.rules, seed: m.seed, setup });
      this.apply({ type: 'start', at: 0 });
      for (const a of m.actions ?? []) this.apply(a);
    }
    // ispao igrač (eliminacija) više ne prima runde
    if ((m.t === 'nextRound' || m.t === 'raceEnd') && this.state?.status !== 'ended') {
      const type = m.t === 'nextRound' ? 'nextRound' : 'raceEnd';
      this.apply({ type, at: Math.max(this.state.nowMs, m.at) });
    }
    if (m.t === 'eliminated' && m.playerIds.includes(this.playerId)) this.apply({ type: 'eliminate', at: Math.max(this.state.nowMs, m.at) });
    if (m.t === 'end') this.ranking = m.ranking;
  }

  send(input: Record<string, unknown>) {
    const a = { ...input, at: Math.max(this.state.nowMs, this.elapsed()) } as WireAction;
    this.apply(a);
    this.handle!.receive({ t: 'action', action: a });
  }

  /** Jedan "potez" jednostavnog igrača; vraća false kad nema šta raditi. */
  step(): boolean {
    const s = this.state;
    if (!s || s.status !== 'playing' || this.elapsed() < 0) return false;
    if (this.room.match.gameId === 'spinyamb') {
      const y = s as SpinYambState;
      if (y.phase === 'roundOver') return false;
      const d = timerDeadline(y);
      if (d !== null && this.elapsed() >= d) return this.send({ type: 'tick' }), true;
      if (y.phase === 'awaitingSpin') return this.send({ type: 'spin' }), true;
      const best = availableCombinations(y)
        .map((c) => ({ c, pts: pickPoints(y.rules, c, y.rollsThisTurn).points }))
        .sort((a, b) => b.pts - a.pts)[0];
      if (best && (best.pts >= 60_000 || y.rollsThisTurn >= y.rules.rolls.maxRolls)) return this.send({ type: 'pick', comboId: best.c.id }), true;
      return this.send({ type: 'spin' }), true;
    }
    const p = s as PeaksState;
    if (this.elapsed() >= p.timeLimitMs) return this.send({ type: 'tick' }), true;
    const legal = PeaksEngine.getLegalActions(p) as PeaksAction[];
    const tile = legal.find((a) => a.type === 'playTile');
    if (tile && tile.type === 'playTile') return this.send({ type: 'playTile', tileId: tile.tileId }), true;
    if (p.deck.length > 0) return this.send({ type: 'draw' }), true;
    return false;
  }
}

function makeRoom(clock: ManualClock, match: MatchSetup) {
  return new RoomHost({ code: 'K7QX', matchId: 'm1', seed: 'lan-seed-1', rulesVersion: 1, match, hostPlayerId: 'host', clock });
}

function run(clock: ManualClock, clients: FakeClient[], until: () => boolean, stepMs = 700, maxSteps = 5000) {
  for (let i = 0; i < maxSteps && !until(); i++) {
    clock.advance(stepMs);
    for (const c of clients) if (c.handle) c.step();
  }
}

test('RoomHost: lobi, greške pri ulasku, start samo sa dovoljno igrača', () => {
  const clock = new ManualClock();
  const room = makeRoom(clock, { gameId: 'spinyamb', rules: SPINYAMB_DEFAULT_RULES, setup: { streamKey: 'shared' } });
  const host = new FakeClient(room, clock, 'host');
  host.connect();
  assert.equal(room.start(), 'NOT_ENOUGH_PLAYERS');

  const bad = new FakeClient(room, clock, 'x');
  bad.connect('ZZZZ');
  assert.deepEqual(bad.errors, ['BAD_CODE']);
  const old = new FakeClient(room, clock, 'y');
  old.connect(undefined, 0);
  assert.deepEqual(old.errors, ['VERSION']);

  const guests = Array.from({ length: 6 }, (_, i) => new FakeClient(room, clock, `g${i}`));
  guests.forEach((g) => g.connect());
  assert.deepEqual(guests[5]!.errors, ['ROOM_FULL'], 'max 6 igrača');
  assert.equal(room.info.players.length, 6);
  assert.equal(room.info.players.find((p) => p.playerId === 'host')!.isHost, true);

  assert.equal(room.start(), null);
  const late = new FakeClient(room, clock, 'late');
  late.connect();
  assert.deepEqual(late.errors, ['ALREADY_STARTED']);
  // Spin Yamb u multiplayeru: tajmer kreće sa rundom bez obzira na solo pravila
  assert.equal(room.match.gameId === 'spinyamb' && room.match.rules.timer.startsOn, 'roundStart');
});

test('RoomHost Spin Yamb: 3 igrača, 5 sinhronizovanih rundi, isti nextRound za sve, poredak', () => {
  const clock = new ManualClock();
  const room = makeRoom(clock, { gameId: 'spinyamb', rules: SPINYAMB_DEFAULT_RULES, setup: { streamKey: 'shared' } });
  const clients = ['host', 'a', 'b'].map((id) => new FakeClient(room, clock, id));
  clients.forEach((c) => c.connect());
  assert.equal(room.start(), null);

  // b je spor: igra svaki drugi korak
  let n = 0;
  for (let i = 0; i < 5000 && !clients.every((c) => c.ranking); i++) {
    clock.advance(600);
    n++;
    for (const c of clients) if (c.playerId !== 'b' || n % 2 === 0) c.step();
  }
  for (const c of clients) assert.ok(c.ranking, `${c.playerId} nije dobio kraj`);

  const nextRounds = clients.map((c) => c.inbox.filter((m) => m.t === 'nextRound').map((m) => (m as { at: number }).at));
  assert.equal(nextRounds[0]!.length, 4, '4 prelaza između 5 rundi');
  assert.deepEqual(nextRounds[1], nextRounds[0]);
  assert.deepEqual(nextRounds[2], nextRounds[0]);
  assert.equal(clients[0]!.inbox.filter((m) => m.t === 'roundStandings').length, 4);

  // host i klijenti imaju isto stanje: poredak hosta = bodovi sa telefona
  const ranking = clients[0]!.ranking!;
  for (const c of clients) {
    const row = ranking.find((r) => r.playerId === c.playerId)!;
    assert.equal(row.score, (c.state as SpinYambState).totalScore, `${c.playerId}: host i klijent se slažu`);
    assert.equal((c.state as SpinYambState).rounds.length, 5);
  }
  assert.deepEqual(ranking.map((r) => r.place), [...ranking.map((r) => r.place)].sort((a, b) => a - b));
});

test('RoomHost Spin Yamb eliminacija: poslije runde ispada najslabiji, zadnji igra do kraja, host i klijenti se slažu', () => {
  const clock = new ManualClock();
  const rules = { ...SPINYAMB_DEFAULT_RULES, sync: { ...SPINYAMB_DEFAULT_RULES.sync, elimination: true } };
  const room = makeRoom(clock, { gameId: 'spinyamb', rules, setup: { streamKey: 'shared' } });
  const clients = ['host', 'a', 'b'].map((id) => new FakeClient(room, clock, id));
  clients.forEach((c) => c.connect());
  assert.equal(room.start(), null);
  let n = 0;
  for (let i = 0; i < 5000 && !clients.every((c) => c.ranking); i++) {
    clock.advance(600);
    n++;
    // b je spor (igra svaki treći korak), pa obično prvi ispada
    for (const c of clients) if (c.playerId !== 'b' || n % 3 === 0) c.step();
  }
  for (const c of clients) assert.ok(c.ranking, `${c.playerId} nije dobio kraj`);
  const elim = clients[0]!.inbox.filter((m) => m.t === 'eliminated') as Extract<HostMessage, { t: 'eliminated' }>[];
  assert.ok(elim.length >= 1, 'bar jedna eliminacija');
  const out = elim.flatMap((m) => m.playerIds);
  assert.ok(out.length <= 2, 'ne ispadaju svi');
  for (const c of clients) {
    const st = c.state as SpinYambState;
    assert.equal(st.status, 'ended');
    assert.equal(st.endReason === 'eliminated', out.includes(c.playerId), `${c.playerId}: razlog kraja`);
    const row = clients[0]!.ranking!.find((r) => r.playerId === c.playerId)!;
    assert.equal(row.score, st.totalScore, `${c.playerId}: host i klijent se slažu`);
  }
  // preživjeli je odigrao svih 5 rundi
  const survivor = clients.find((c) => !out.includes(c.playerId))!;
  assert.equal((survivor.state as SpinYambState).rounds.length, 5);
});

test('RoomHost Spin Yamb: svi spremni u pauzi = runda kreće ranije', () => {
  const clock = new ManualClock();
  const room = makeRoom(clock, { gameId: 'spinyamb', rules: SPINYAMB_DEFAULT_RULES, setup: { streamKey: 'shared' } });
  const clients = ['host', 'a'].map((id) => new FakeClient(room, clock, id));
  clients.forEach((c) => c.connect());
  room.start();
  run(clock, clients, () => clients[0]!.inbox.some((m) => m.t === 'roundStandings'));
  const standings = clients[0]!.inbox.find((m) => m.t === 'roundStandings') as Extract<HostMessage, { t: 'roundStandings' }>;
  const planned = standings.nextRoundAt!;

  for (const c of clients) c.handle!.receive({ t: 'ready', ready: true });
  clock.advance(10);
  const nr = clients[0]!.inbox.find((m) => m.t === 'nextRound') as Extract<HostMessage, { t: 'nextRound' }>;
  assert.ok(nr, 'nextRound poslan odmah');
  assert.ok(nr.at < planned, `ranije od plana (${nr.at} < ${planned})`);
  assert.ok(nr.at - room.elapsed() >= 2900, 'uz odbrojavanje od 3 s');
});

test('RoomHost Peaks: diskonekt, host tiče na isteku vremena, povratak dobija sve akcije', () => {
  const clock = new ManualClock();
  const rules = { ...PEAKS_DEFAULT_RULES, time: { limitSec: 40 } };
  const room = makeRoom(clock, { gameId: 'peaks', rules, setup: { layout } });
  const host = new FakeClient(room, clock, 'host');
  const guest = new FakeClient(room, clock, 'guest');
  host.connect();
  guest.connect();
  room.start();

  run(clock, [host, guest], () => room.elapsed() > 8000);
  const movesBefore = (guest.state as PeaksState).moves;
  assert.ok(movesBefore > 0);
  guest.disconnect();
  assert.equal(room.info.players.find((p) => p.playerId === 'guest')!.connected, false);

  // host igra do kraja vremena; guest je odsutan pa ga host sam završi (tick)
  run(clock, [host], () => !!host.ranking, 700, 200);
  assert.ok(host.ranking, 'meč završen iako guest nije poslao tick');
  assert.equal(host.ranking!.length, 2);

  // guest se vraća: dobija start sa svim svojim akcijama i kraj
  const rejoin = new FakeClient(room, clock, 'guest');
  rejoin.connect();
  const st = rejoin.state as PeaksState;
  assert.equal(st.moves, movesBefore, 'odigrao ponovo svoje akcije');
  assert.equal(st.status, 'ended');
  assert.equal(st.endReason, 'timeUp');
  assert.ok(rejoin.ranking);
  assert.equal(rejoin.ranking!.find((r) => r.playerId === 'guest')!.score, st.score);
});

test('RoomHost: akcija iz budućnosti i host-only akcije se odbijaju', () => {
  const clock = new ManualClock();
  const room = makeRoom(clock, { gameId: 'spinyamb', rules: SPINYAMB_DEFAULT_RULES, setup: { streamKey: 'shared' } });
  const got: HostMessage[] = [];
  const h = room.attach({ send: (m) => got.push(m), close: () => {} });
  h.receive({ t: 'join', protocolVersion: PROTOCOL_VERSION, playerId: 'host', name: 'H', code: 'K7QX' });
  const h2 = room.attach({ send: () => {}, close: () => {} });
  h2.receive({ t: 'join', protocolVersion: PROTOCOL_VERSION, playerId: 'g', name: 'G', code: 'K7QX' });
  room.start();
  clock.advance(4000);
  h.receive({ t: 'action', action: { type: 'spin', at: 60_000 } });
  h.receive({ t: 'action', action: { type: 'nextRound', at: 1500 } });
  const rejected = got.filter((m) => m.t === 'rejected').map((m) => (m as { code: string }).code);
  assert.deepEqual(rejected, ['TIME_AHEAD', 'HOST_ONLY']);
});

test('RoomHost Spin Yamb: povratak usred pauze dobija tabelu poretka i nastavlja u sljedećoj rundi', () => {
  const clock = new ManualClock();
  const room = makeRoom(clock, { gameId: 'spinyamb', rules: SPINYAMB_DEFAULT_RULES, setup: { streamKey: 'shared' } });
  const host = new FakeClient(room, clock, 'host');
  const guest = new FakeClient(room, clock, 'guest');
  host.connect();
  guest.connect();
  room.start();
  run(clock, [host, guest], () => host.inbox.some((m) => m.t === 'roundStandings'));
  guest.disconnect();

  const back = new FakeClient(room, clock, 'guest');
  back.connect();
  const st = back.inbox.find((m) => m.t === 'roundStandings') as Extract<HostMessage, { t: 'roundStandings' }>;
  assert.ok(st, 'tabela stigla pri povratku');
  assert.equal(st.round, 1);

  run(clock, [host, back], () => (back.state as SpinYambState).round === 2 && (back.state as SpinYambState).rollsThisTurn > 0);
  assert.equal((back.state as SpinYambState).round, 2);
});

test('RoomHost: izlazak iz meča se vidi ostalima (left), prekid veze nije izlazak, markLeft za istekao rok', () => {
  const clock = new ManualClock();
  const room = new RoomHost({ code: 'K7QX', matchId: 'm-left', seed: 'lan-seed-1', rulesVersion: 1, match: { gameId: 'peaks', rules: PEAKS_DEFAULT_RULES, setup: { layout } }, clock });
  const a = new FakeClient(room, clock, 'a');
  const b = new FakeClient(room, clock, 'b');
  const c = new FakeClient(room, clock, 'c');
  a.connect();
  b.connect();
  c.connect();
  assert.equal(room.start(), null);
  clock.advance(4000);
  const player = (id: string) => room.info.players.find((p) => p.playerId === id)!;
  const lastRoom = (cl: FakeClient) => [...cl.inbox].reverse().find((m) => m.t === 'room') as Extract<HostMessage, { t: 'room' }>;

  // b izađe (Nazad): ostali dobiju room sa left
  b.handle!.receive({ t: 'leave' });
  assert.equal(player('b').left, true);
  assert.equal(lastRoom(a).room.players.find((p) => p.playerId === 'b')!.left, true);

  // c izgubi vezu: samo connected = false, nije izašao
  c.disconnect();
  assert.equal(player('c').connected, false);
  assert.equal(player('c').left, undefined);
  // online: rok za povratak istekao
  room.markLeft('c');
  assert.equal(player('c').left, true);
  // povratak briše oznaku
  const c2 = new FakeClient(room, clock, 'c');
  c2.connect();
  assert.ok(!player('c').left);
  // a je i dalje spojen i nije izašao
  assert.equal(player('a').left, undefined);
  room.markLeft('a');
  assert.equal(player('a').left, undefined, 'spojen igrač nije izašao');
});

test('RoomHost glas (LAN): stanje svima, signal samo između uključenih; bez opcije voice se ignoriše', () => {
  const clock = new ManualClock();
  const mk = (voice: boolean) =>
    new RoomHost({ code: 'K7QX', matchId: 'm-voice', seed: 's', rulesVersion: 1, match: { gameId: 'peaks', rules: PEAKS_DEFAULT_RULES, setup: { layout } }, hostPlayerId: 'a', clock, ...(voice ? { voice: { iceServers: [{ urls: 'stun:x' }] } } : {}) });
  const room = mk(true);
  const [a, b, c] = ['a', 'b', 'c'].map((id) => new FakeClient(room, clock, id));
  a!.connect();
  b!.connect();
  c!.connect();
  type VoiceMsg = Extract<HostMessage, { t: 'voice' }>['m'];
  const voice = (cl: FakeClient) => cl.inbox.filter((m) => m.t === 'voice').map((m) => (m as Extract<HostMessage, { t: 'voice' }>).m as VoiceMsg);
  const state = (cl: FakeClient) => [...voice(cl)].reverse().find((m) => m.t === 'state') as Extract<VoiceMsg, { t: 'state' }>;
  const signals = (cl: FakeClient) => voice(cl).filter((m) => m.t === 'signal') as Extract<VoiceMsg, { t: 'signal' }>[];

  // na LAN-u svi u sobi smiju pričati
  assert.deepEqual(state(a!).peers.map((p) => p.playerId).sort(), ['b', 'c']);
  assert.deepEqual(state(a!).iceServers, [{ urls: 'stun:x' }]);

  a!.handle!.receive({ t: 'voice', m: { t: 'voice', on: true } });
  assert.equal(state(b!).peers.find((p) => p.playerId === 'a')!.on, true);
  // b još nije uključio: signal ne ide
  a!.handle!.receive({ t: 'voice', m: { t: 'signal', to: 'b', signal: { kind: 'offer', sdp: 'v=0' } } });
  assert.equal(signals(b!).length, 0);
  b!.handle!.receive({ t: 'voice', m: { t: 'voice', on: true } });
  a!.handle!.receive({ t: 'voice', m: { t: 'signal', to: 'b', signal: { kind: 'offer', sdp: 'v=0' } } });
  a!.handle!.receive({ t: 'voice', m: { t: 'signal', to: 'c', signal: { kind: 'offer', sdp: 'v=0' } } });
  assert.deepEqual(signals(b!).map((s) => s.from), ['a']);
  assert.equal(signals(c!).length, 0, 'c nije uključio glas');
  b!.handle!.receive({ t: 'voice', m: { t: 'muted', muted: true } });
  assert.equal(state(a!).peers.find((p) => p.playerId === 'b')!.muted, true);
  // b izađe iz sobe: više nije u glasu
  b!.disconnect();
  assert.deepEqual(state(a!).peers.map((p) => p.playerId), ['c']);

  // online soba (bez opcije voice): poruke glasa se ignorišu
  const plain = mk(false);
  const x = new FakeClient(plain, clock, 'a');
  x.connect();
  x.handle!.receive({ t: 'voice', m: { t: 'voice', on: true } });
  assert.equal(x.inbox.filter((m) => m.t === 'voice').length, 0);
});

test('RoomHost postavke sobe: samo vlasnik mijenja, svako svoje spinove (seed po igraču), replay prolazi, Igraj opet', async () => {
  const { applyRoomSettings, defaultRoomSettings } = await import('@peakspin/rules-schema');
  const { verifyMatch } = await import('../src/index');
  const clock = new ManualClock();
  const build = (s: any): MatchSetup => ({ gameId: 'spinyamb', rules: applyRoomSettings('spinyamb', SPINYAMB_DEFAULT_RULES, s), setup: { streamKey: 'shared' } });
  const settings = defaultRoomSettings('spinyamb', SPINYAMB_DEFAULT_RULES, 'sprint');
  assert.equal(settings.sameDeal, false, 'Spin Yamb: po zadanom svako svoje spinove');
  let ended: any = null;
  let n = 1;
  const room = new RoomHost({
    code: 'K7QX', matchId: 'm1', seed: 'lan-seed-1', rulesVersion: 1, match: build(settings), hostPlayerId: 'host', clock,
    settings, editable: true, configure: build,
    onRematch: () => ({ seed: `lan-seed-${++n}`, matchId: `m${n}` }),
    onEnd: (ranking, replays) => (ended = { ranking, replays }),
  });
  const host = new FakeClient(room, clock, 'host');
  const a = new FakeClient(room, clock, 'a');
  host.connect();
  a.connect();

  a.handle!.receive({ t: 'settings', settings: { ...settings, rounds: 1 } });
  assert.ok(a.inbox.some((m) => m.t === 'startFailed' && m.reason === 'NOT_HOST'), 'gost ne mijenja postavke');
  host.handle!.receive({ t: 'settings', settings: { ...settings, rounds: 2, timeSec: 20 } });
  assert.equal(room.info.settings?.rounds, 2);
  assert.equal(room.info.editable, true);
  assert.equal(room.match.gameId === 'spinyamb' && room.match.rules.rounds.count, 2);
  assert.equal(room.match.gameId === 'spinyamb' && room.match.rules.rounds.goalIncreasePercent.length, 2);
  const lastRoom = a.inbox.filter((m) => m.t === 'room').at(-1) as Extract<HostMessage, { t: 'room' }>;
  assert.equal(lastRoom.room.settings?.timeSec, 20, 'gost vidi nove postavke');

  assert.equal(room.start(), null);
  const seedOf = (c: FakeClient) => (c.inbox.find((m) => m.t === 'start') as Extract<HostMessage, { t: 'start' }>).seed;
  assert.notEqual(seedOf(host), seedOf(a), 'svako ima svoj seed');
  run(clock, [host, a], () => !!host.ranking && !!a.ranking, 600);
  assert.ok(ended, 'meč završen');
  assert.ok(ended.replays.every((r: any) => r.seed), 'replay nosi seed igrača');
  const verdicts = verifyMatch({ matchId: room.matchId, seed: room.seed, rulesVersion: 1, match: room.match }, ended.replays);
  assert.ok(verdicts.every((v) => v.verdict.valid), JSON.stringify(verdicts.map((v) => v.verdict)));

  // Igraj opet: samo vlasnik, soba se vrati u lobi sa istim igračima i novim seedom
  a.handle!.receive({ t: 'rematch' });
  assert.equal(room.status, 'ended');
  host.handle!.receive({ t: 'rematch' });
  assert.equal(room.status, 'lobby');
  assert.equal(room.matchId, 'm2');
  assert.equal(room.info.players.length, 2);
  assert.equal(room.info.settings?.rounds, 2, 'postavke ostaju');
  host.ranking = a.ranking = null;
  host.inbox = [];
  a.inbox = [];
  assert.equal(room.start(), null);
  assert.notEqual(seedOf(host), 'lan-seed-1~host');
  run(clock, [host, a], () => !!host.ranking && !!a.ranking, 600);
  assert.ok(host.ranking && a.ranking, 'druga partija završena');
});

test('Zaključana soba (A13.1): šifra za nove igrače, ko je u sobi ostaje, pozvani bez šifre, limit pokušaja', async () => {
  const { applyRoomSettings, defaultRoomSettings } = await import('@peakspin/rules-schema');
  const clock = new ManualClock();
  const build = (s: any): MatchSetup => ({ gameId: 'peaks', rules: applyRoomSettings('peaks', PEAKS_DEFAULT_RULES, s), setup: { layout } });
  const settings = defaultRoomSettings('peaks', PEAKS_DEFAULT_RULES, 'tripeaks');
  const room = new RoomHost({ code: 'LOCK1', matchId: 'm1', seed: 's', rulesVersion: 1, match: build(settings), hostPlayerId: 'host', clock, settings, editable: true, configure: build });
  const join = (c: FakeClient, password?: string) => {
    c.closed = false;
    c.handle = room.attach({ send: (m) => (c as any).onMessage(m), close: () => (c.closed = true) });
    c.handle.receive({ t: 'join', protocolVersion: PROTOCOL_VERSION, playerId: c.playerId, name: c.name, code: room.code, ...(password !== undefined ? { password } : {}) });
  };
  const host = new FakeClient(room, clock, 'host');
  const early = new FakeClient(room, clock, 'early');
  host.connect();
  early.connect();

  // zaključana bez šifre ne prolazi; sa šifrom prolazi, a šifra se ne vidi u sobi
  assert.equal(room.changeSettings({ ...settings, visibility: 'locked' }), 'NO_PASSWORD');
  host.handle!.receive({ t: 'settings', settings: { ...settings, visibility: 'locked' }, password: ' tajna1 ' });
  assert.equal(room.locked, true);
  assert.equal(room.info.settings?.visibility, 'locked');
  assert.ok(!JSON.stringify(room.info).includes('tajna1'), 'šifra ne ide u RoomInfo');

  const stranger = new FakeClient(room, clock, 'stranger');
  join(stranger);
  assert.deepEqual(stranger.errors, ['WRONG_PASSWORD']);
  assert.ok(stranger.closed);
  join(stranger, 'tajna2');
  assert.deepEqual(stranger.errors, ['WRONG_PASSWORD', 'WRONG_PASSWORD']);
  join(stranger, 'tajna1');
  assert.equal(stranger.errors.length, 2, 'tačna šifra (razmaci se ne broje)');
  assert.ok(room.info.players.some((p) => p.playerId === 'stranger'));

  // izašao iz lobija pa se vraća: ne treba šifru ponovo; ko je bio u sobi prije zaključavanja isto
  stranger.disconnect();
  join(stranger);
  assert.equal(stranger.errors.length, 2);
  early.disconnect();
  join(early);
  assert.deepEqual(early.errors, []);

  // pozvani (online: server ga pusti) ulazi bez šifre
  const friend = new FakeClient(room, clock, 'friend');
  room.admit('friend');
  join(friend);
  assert.deepEqual(friend.errors, []);

  // 5 pogrešnih u minuti: i tačna šifra čeka
  const bad = new FakeClient(room, clock, 'bad');
  for (let k = 0; k < 5; k++) join(bad, 'nije');
  join(bad, 'tajna1');
  assert.equal(bad.errors.at(-1), 'TOO_MANY_TRIES');
  clock.advance(60_000);
  join(bad, 'tajna1');
  assert.equal(bad.errors.at(-1), 'TOO_MANY_TRIES', 'prije je bilo TOO_MANY_TRIES');
  assert.ok(room.info.players.some((p) => p.playerId === 'bad'), 'poslije minute ulazi');

  // otključavanje briše šifru: svako ulazi
  host.handle!.receive({ t: 'settings', settings: { ...settings, visibility: 'open' } });
  assert.equal(room.locked, false);
  const late = new FakeClient(room, clock, 'late');
  join(late);
  assert.deepEqual(late.errors, []);
  // ponovo zaključana bez nove šifre: stara je obrisana
  assert.equal(room.changeSettings({ ...settings, visibility: 'locked' }), 'NO_PASSWORD');
});

test('Postavke sobe: primjena na pravila svake igre i isto dijeljenje = isti seed', async () => {
  const rs = await import('@peakspin/rules-schema');
  const pk = rs.applyRoomSettings('peaks', rs.PEAKS_DEFAULT_RULES, { sub: 'golf', sameDeal: true, timeSec: 120, firstEnds: true });
  assert.equal(pk.time.limitSec, 120);
  assert.equal(pk.race.endMode, 'firstClear');
  const mj = rs.applyRoomSettings('peaks', rs.PEAKS_DEFAULT_RULES, { sub: 'mahjong', sameDeal: true, timeSec: 480, firstEnds: false });
  assert.equal(mj.mahjong.limitSec, 480);
  const sp = rs.applyRoomSettings('spider', rs.SPIDER_DEFAULT_RULES, { sub: 'hard', sameDeal: true, timeSec: 600, firstEnds: false });
  assert.equal(sp.deal.suits, 4);
  const fc = rs.applyRoomSettings('freecell', rs.FREECELL_DEFAULT_RULES, { sub: 'easy', sameDeal: true, timeSec: 300, firstEnds: true });
  assert.equal(fc.deal.cells, 5);
  assert.equal(fc.race.endMode, 'firstSolve');
  const kk = rs.applyRoomSettings('kockice', rs.KOCKICE_DEFAULT_RULES, { sameDeal: false, timeSec: 300, firstEnds: true, target: 5000 });
  assert.equal(kk.target.points, 5000);
  const sy = rs.applyRoomSettings('spinyamb', rs.SPINYAMB_DEFAULT_RULES, { sub: 'classic', sameDeal: false, timeSec: 40, firstEnds: false, rounds: 7, elimination: true });
  assert.equal(sy.rounds.count, 7);
  assert.equal(sy.rounds.goalIncreasePercent.length, 7);
  assert.equal(sy.rounds.goalEndsRound, false);
  assert.equal(sy.sync.elimination, true);
  for (const r of [pk, mj, sp, fc, kk]) assert.ok(r);
  assert.equal(rs.playerSeed('s', 'p', true), 's');
  assert.equal(rs.playerSeed('s', 'p', undefined), 's');
  assert.equal(rs.playerSeed('s', 'p', false), 's~p');
  assert.equal(rs.validRoomSub('peaks', 'golf'), true);
  assert.equal(rs.validRoomSub('peaks', 'hard'), false);
  assert.equal(rs.validRoomSub('kockice', undefined), true);
});

test('Serija partija (A13.2): 3 partije, tabela poslije svake, pauza ili Dalje, sto raste, svaka partija svoj meč, zbir na kraju', async () => {
  const { applyRoomSettings, defaultRoomSettings, seriesGameSettings } = await import('@peakspin/rules-schema');
  const { seriesLayout } = await import('@peakspin/engine-peaks');
  const { verifyMatch, SERIES_PAUSE_MS } = await import('../src/index');
  const clock = new ManualClock();
  const base = { ...PEAKS_DEFAULT_RULES, time: { ...PEAKS_DEFAULT_RULES.time, limitSec: 60 } };
  const build = (s: any, game?: { index: number; of: number; seed: string }): MatchSetup => ({
    gameId: 'peaks',
    rules: applyRoomSettings('peaks', base, s),
    setup: { layout: game ? seriesLayout({ variant: s.sub, seed: game.seed, index: game.index, of: game.of, obstacles: s.series?.obstacles ?? [], keys: s.series?.keys }) : layout },
  });
  const settings = { ...defaultRoomSettings('peaks', base, 'tripeaks'), series: { games: 3, timeStepSec: 15, obstacles: ['ice', 'keys', 'group'] as const } };
  const ends: { ranking: any[]; replays: any[]; match: MatchSetup; matchId: string; seed: string }[] = [];
  let n = 1;
  const room: RoomHost = new RoomHost({
    code: 'K7QX', matchId: 'm1', seed: 'series-seed', rulesVersion: 1, match: build(settings), hostPlayerId: 'host', clock,
    settings: settings as any, editable: true, configure: build,
    onRematch: () => ({ seed: `series-seed-${++n}`, matchId: `m${n}` }),
    onEnd: (ranking, replays) => ends.push({ ranking, replays, match: room.match, matchId: room.matchId, seed: room.seed }),
  });
  const host = new FakeClient(room, clock, 'host');
  const a = new FakeClient(room, clock, 'a');
  host.connect();
  a.connect();
  assert.equal(room.seriesOf, 3);
  assert.equal(room.start(), null);

  const starts = () => host.inbox.filter((m): m is Extract<HostMessage, { t: 'start' }> => m.t === 'start');
  const tables = () => host.inbox.filter((m): m is Extract<HostMessage, { t: 'end' }> => m.t === 'end' && !!m.series).map((m) => m.series!);
  assert.deepEqual(starts()[0]!.series, { game: 1, of: 3 });
  assert.equal((starts()[0]!.match.rules as any).time.limitSec, 60);

  // partija 1 do kraja: tabela, pauza 10 s, pa partija 2 sama
  run(clock, [host, a], () => tables().length === 1, 600);
  assert.equal(tables()[0]!.game, 1);
  assert.equal(tables()[0]!.nextInMs, SERIES_PAUSE_MS);
  assert.equal(tables()[0]!.final, false);
  assert.equal(room.status, 'playing', 'serija traje');
  a.handle!.receive({ t: 'next' });
  assert.ok(a.inbox.some((m) => m.t === 'startFailed' && m.reason === 'NOT_HOST'), 'samo vlasnik preskače pauzu');
  clock.advance(SERIES_PAUSE_MS + 10);
  assert.equal(starts().length, 2, 'partija 2 krenula poslije pauze');
  assert.deepEqual(starts()[1]!.series, { game: 2, of: 3 });
  assert.equal((starts()[1]!.match.rules as any).time.limitSec, 45, 'svaka partija 15 s kraća');

  // partija 2, pa vlasnik pritisne Dalje odmah
  run(clock, [host, a], () => tables().length === 2, 600);
  host.handle!.receive({ t: 'next' });
  assert.equal(starts().length, 3);
  assert.equal(seriesGameSettings(settings as any, 2).timeSec, 30);
  run(clock, [host, a], () => tables().length === 3, 600);

  const last = tables()[2]!;
  assert.equal(last.final, true);
  assert.equal(last.nextInMs, null);
  assert.equal(room.status, 'ended');
  // tri meča, svaki se verifikuje sa svojim seedom i rasporedom; sto raste
  assert.equal(ends.length, 3);
  const sizes = ends.map((e) => (e.match.setup as any).layout.tiles.length);
  assert.ok(sizes[0] < sizes[2], `sto raste: ${sizes}`);
  assert.equal(new Set(ends.map((e) => e.matchId)).size, 3);
  for (const e of ends) {
    const v = verifyMatch({ matchId: e.matchId, seed: e.seed, rulesVersion: 1, match: e.match }, e.replays);
    assert.ok(v.every((x) => x.verdict.valid), JSON.stringify(v.map((x) => x.verdict)));
  }
  // zbir: konačni poredak po zbiru partija
  for (const p of ['host', 'a']) {
    const sum = ends.reduce((acc, e) => acc + (e.ranking.find((r: any) => r.playerId === p)?.score ?? 0), 0);
    assert.equal(last.rows.find((r) => r.playerId === p)!.total, sum);
    assert.equal(host.ranking!.find((r) => r.playerId === p)!.score, sum);
  }
  // povratak u meč usred pauze dobija tabelu (ovdje: kraj serije)
  const again = new FakeClient(room, clock, 'a');
  again.connect();
  assert.ok(again.inbox.some((m) => m.t === 'end' && m.series?.final));

  // Igraj opet: serija kreće iz početka
  host.handle!.receive({ t: 'rematch' });
  assert.equal(room.status, 'lobby');
  host.inbox = [];
  assert.equal(room.start(), null);
  assert.deepEqual(starts()[0]!.series, { game: 1, of: 3 });
});

test('Serija za ostale igre (2026-12-15): Pickup serija od 2 partije, težina raste u FreeCellu / Spideru, Mahjong od manjeg rasporeda', async () => {
  const rs = await import('@peakspin/rules-schema');
  const { SERIES_PAUSE_MS } = await import('../src/index');
  // težina raste od izabrane do Teško u zadnjoj partiji
  assert.deepEqual([0, 1, 2].map((i) => rs.seriesDifficulty('easy', i, 3)), ['easy', 'medium', 'hard']);
  assert.deepEqual([0, 1, 2, 3, 4].map((i) => rs.seriesDifficulty('medium', i, 5)), ['medium', 'medium', 'hard', 'hard', 'hard']);
  assert.equal(rs.seriesDifficulty('hard', 0, 3), 'hard');
  const fc = { ...rs.defaultRoomSettings('freecell', rs.FREECELL_DEFAULT_RULES, 'easy'), series: { games: 3, timeStepSec: 0, obstacles: [], ramp: true } };
  assert.equal(rs.seriesGameSettings(fc, 2, 'freecell', 3).sub, 'hard');
  assert.equal(rs.seriesGameSettings({ ...fc, series: { ...fc.series, ramp: false } }, 2, 'freecell', 3).sub, 'easy', 'bez ramp težina ostaje');
  assert.equal(rs.seriesGameSettings(fc, 2, 'kockice', 3).sub, 'easy', 'ramp samo FreeCell i Spider');
  assert.equal(rs.seriesGames('kockice', { ...fc, series: { ...fc.series, games: 5 } }), 5, 'serija u svim igrama');
  // Pickup ne skraćuje vrijeme runde u seriji
  assert.equal(rs.seriesGameSettings({ ...fc, timeSec: 60, series: { ...fc.series, timeStepSec: 15 } }, 2, 'spinyamb', 3).timeSec, 60);
  // Mahjong: prva partija najmanji, zadnja najveći raspored
  const ls = [{ id: 'b', tiles: [1, 2, 3, 4] }, { id: 'a', tiles: [1, 2] }, { id: 'c', tiles: [1, 2, 3] }];
  assert.deepEqual([0, 1, 2].map((i) => rs.seriesMahjongLayout(ls, i, 3).id), ['a', 'c', 'b']);
  assert.deepEqual([0, 1, 2, 3].map((i) => rs.seriesMahjongLayout(ls.slice(0, 2), i, 4).id), ['a', 'a', 'b', 'b']);

  // Pickup serija kroz RoomHost: 2 partije po jednu rundu, tabela, zbir
  const clock = new ManualClock();
  const base = { ...SPINYAMB_DEFAULT_RULES };
  const build = (s: any): MatchSetup => ({ gameId: 'spinyamb', rules: rs.applyRoomSettings('spinyamb', base, s), setup: { streamKey: 'shared' } });
  const settings = { ...rs.defaultRoomSettings('spinyamb', base, 'sprint'), rounds: 1, timeSec: 20, series: { games: 2, timeStepSec: 0, obstacles: [] } };
  const configured: any[] = [];
  const room = new RoomHost({
    code: 'K7QX', matchId: 'm1', seed: 'sy-series', rulesVersion: 1, match: build(settings), hostPlayerId: 'host', clock,
    settings: settings as any, editable: true, configure: (s, g) => (configured.push({ s, g }), build(s)),
  });
  const host = new FakeClient(room, clock, 'host');
  const a = new FakeClient(room, clock, 'a');
  host.connect();
  a.connect();
  assert.equal(room.seriesOf, 2);
  assert.equal(room.start(), null);
  const tables = () => host.inbox.filter((m): m is Extract<HostMessage, { t: 'end' }> => m.t === 'end' && !!m.series).map((m) => m.series!);
  run(clock, [host, a], () => tables().length === 1, 500);
  assert.equal(tables()[0]!.final, false);
  clock.advance(SERIES_PAUSE_MS + 10);
  run(clock, [host, a], () => tables().length === 2, 500);
  const last = tables()[1]!;
  assert.equal(last.final, true);
  assert.deepEqual(configured.map((c) => c.g.index), [0, 1]);
  assert.equal(room.status, 'ended');
  assert.ok(last.rows.every((r) => r.total >= r.gameScore));
});

test('Zabavni mod (A13.5): efekt šalje samo ko je završio, samo onima koji igraju, limiti pošiljaoca i primaoca, bez fun ništa', async () => {
  const { defaultRoomSettings } = await import('@peakspin/rules-schema');
  const { TEASE_MAX_PER_GAME, TEASE_SENDER_GAP_MS } = await import('@peakspin/protocol');
  const clock = new ManualClock();
  const match: MatchSetup = { gameId: 'peaks', rules: { ...PEAKS_DEFAULT_RULES, time: { ...PEAKS_DEFAULT_RULES.time, limitSec: 600 } }, setup: { layout } };
  const make = (fun: boolean, editable = true) =>
    new RoomHost({ code: 'K7QX', matchId: 'm1', seed: 'fun-seed', rulesVersion: 1, match, hostPlayerId: 'host', clock, settings: { ...defaultRoomSettings('peaks', match.rules as any, 'tripeaks'), fun } as any, editable, configure: () => match });
  const room = make(true);
  const [host, a, b] = ['host', 'a', 'b'].map((id) => new FakeClient(room, clock, id));
  for (const c of [host!, a!, b!]) c.connect();
  assert.equal(room.start(), null);
  clock.advance(3100);
  const teased = (c: FakeClient) => c.inbox.filter((m): m is Extract<HostMessage, { t: 'teased' }> => m.t === 'teased');
  const acks = (c: FakeClient) => c.inbox.filter((m): m is Extract<HostMessage, { t: 'teaseAck' }> => m.t === 'teaseAck');
  const tease = (c: FakeClient, to: string, kind: 'emoji' | 'shake' | 'sound' | 'blot' = 'emoji', pick?: number) => {
    c.handle!.receive({ t: 'tease', to, kind, ...(pick !== undefined ? { pick } : {}) });
    return acks(c).at(-1)!;
  };

  // dok igra ne smije
  assert.equal(tease(a!, 'all').sent, 0);
  assert.equal(teased(b!).length, 0);
  // a završi (odustane), pa smeta svima koji još igraju
  a!.send({ type: 'forfeit' });
  const first = tease(a!, 'all', 'emoji', 2);
  assert.deepEqual([first.sent, first.left], [2, TEASE_MAX_PER_GAME - 1]);
  assert.deepEqual(teased(b!)[0], { t: 'teased', from: 'a', name: 'a', kind: 'emoji', pick: 2 });
  assert.equal(teased(host!).length, 1);
  assert.equal(teased(a!).length, 0, 'sebi ne');
  // pošiljalac: jedan na 3 s
  assert.equal(tease(a!, 'b', 'shake').sent, 0);
  clock.advance(TEASE_SENDER_GAP_MS);
  assert.equal(tease(a!, 'b', 'shake').sent, 1);
  // primalac: drugi pošiljalac odmah poslije = preskočen (jedan efekt u 2 s)
  host!.send({ type: 'forfeit' });
  assert.equal(tease(host!, 'b', 'blot').sent, 0, 'b je upravo dobio efekt');
  assert.equal(tease(host!, 'a', 'blot').sent, 0, 'a ne igra');
  clock.advance(2000);
  assert.equal(tease(host!, 'b', 'sound', 1).sent, 1);
  // najviše 15 po partiji
  for (let i = 0; i < 20; i++) {
    clock.advance(TEASE_SENDER_GAP_MS);
    tease(a!, 'b');
  }
  assert.equal(acks(a!).at(-1)!.left, 0);
  assert.equal(teased(b!).filter((m) => m.from === 'a').length, TEASE_MAX_PER_GAME);
  // efekti ne ulaze u replay
  assert.ok(room.replays().every((r) => r.actions.every((x) => x.type !== 'tease')));

  // bez zabavnog moda, ili soba koja nije privatna (javni meč), ništa
  for (const other of [make(false), make(true, false)]) {
    const [h2, x] = ['host', 'x'].map((id) => new FakeClient(other, clock, id));
    h2!.connect();
    x!.connect();
    assert.equal(other.start(), null);
    clock.advance(3100);
    x!.send({ type: 'forfeit' });
    assert.equal(tease(x!, 'all').sent, 0);
    assert.equal(teased(h2!).length, 0);
  }
});
