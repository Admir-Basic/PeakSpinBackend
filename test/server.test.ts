import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@colyseus/sdk';
import { PeaksEngine, type PeaksAction, type PeaksState } from '@peakspin/engine-peaks';
import { SpinYambEngine } from '@peakspin/engine-spinyamb';
import { FreeCellEngine } from '@peakspin/engine-freecell';
import { ONLINE_ROOM, OnlineTransport, type OnlineRoomLike, type Transport } from '@peakspin/net';
import { PROTOCOL_VERSION, type HostMessage, type WireAction } from '@peakspin/protocol';
import { createServer } from '../src/app';
import { testDatabase } from './db';

const GAME_PORT = 25671;
const HTTP_PORT = 25672;
let server: Awaited<ReturnType<typeof createServer>>;

before(async () => {
  const { db } = await testDatabase('server');
  server = await createServer({ gamePort: GAME_PORT, httpPort: HTTP_PORT, host: '127.0.0.1', raceCountdownMs: 300, quickStartMs: 300 }, { db });
  await server.listen();
});
after(async () => {
  await server.close();
  await server.db.$disconnect();
});

/** Gost nalog preko /auth/guest: id igrača i access token za sobu. */
async function guest(): Promise<{ id: string; name: string; token: string }> {
  const s = (await fetch(`http://127.0.0.1:${HTTP_PORT}/auth/guest`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).then((r) => r.json())) as any;
  return { id: s.player.id, name: s.player.name, token: s.accessToken };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Igrač u testu: OnlineTransport + svoje engine stanje (kao telefon). */
class Player {
  inbox: HostMessage[] = [];
  state: any = null;
  startWall = 0;
  tr!: Transport;
  engine: any = null;
  /** id koji klijent pošalje u join se ignoriše; server uzima id iz tokena */
  constructor(readonly id: string) {}

  attach(room: OnlineRoomLike) {
    this.tr = new OnlineTransport(room);
    this.tr.onMessage((m) => {
      this.inbox.push(m);
      if (m.t === 'start') {
        const engine: any = m.match.gameId === 'peaks' ? PeaksEngine : m.match.gameId === 'freecell' ? FreeCellEngine : SpinYambEngine;
        this.engine = engine;
        this.startWall = Date.now() + m.startsInMs;
        this.state = engine.applyAction(engine.createGame({ rules: m.match.rules, seed: m.seed, setup: m.match.setup }), { type: 'start', at: 0 }).state;
      }
    });
    this.tr.send({ t: 'join', protocolVersion: PROTOCOL_VERSION, playerId: this.id, name: 'test', code: room.roomId });
    return this;
  }

  act(input: Record<string, unknown>) {
    const engine: any = this.engine;
    const a = { ...input, at: Math.max(this.state.nowMs, Date.now() - this.startWall) } as WireAction;
    const r = engine.applyAction(this.state, a);
    assert.ok(r.ok, `${this.id}: ${a.type} ${!r.ok && r.error.code}`);
    this.state = r.state;
    this.tr.send({ t: 'action', action: a });
  }

  async waitFor<T extends HostMessage['t']>(t: T, ms = 5000): Promise<Extract<HostMessage, { t: T }>> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const m = this.inbox.find((x) => x.t === t);
      if (m) return m as Extract<HostMessage, { t: T }>;
      await sleep(20);
    }
    throw new Error(`${this.id}: nije stiglo ${t}`);
  }
}

const client = () => new Client(`ws://127.0.0.1:${GAME_PORT}`);

test('privatna Peaks soba: kod = roomId, samo vlasnik pokreće, kraj + verifikovan replay', async () => {
  // bez tokena nema ulaza
  await assert.rejects(client().create(ONLINE_ROOM, { gameId: 'peaks', mode: 'private' }));
  const [ga, gb] = [await guest(), await guest()];
  const roomA = await client().create(ONLINE_ROOM, { gameId: 'peaks', mode: 'private', accessToken: ga.token });
  assert.match(roomA.roomId, /^[A-Z0-9]{5}$/);
  const a = new Player(ga.id).attach(roomA as unknown as OnlineRoomLike);
  await a.waitFor('welcome');

  // privatna soba se ne vidi u javnoj listi
  const list = (await (await fetch(`http://127.0.0.1:${HTTP_PORT}/rooms`)).json()) as { roomId: string }[];
  assert.ok(!list.some((r) => r.roomId === roomA.roomId));

  const roomB = await client().joinById(roomA.roomId, { accessToken: gb.token });
  const b = new Player('lazni-id').attach(roomB as unknown as OnlineRoomLike);
  const welcome = await b.waitFor('welcome');
  assert.equal(welcome.playerId, gb.id, 'server je uzeo id iz tokena, ne iz poruke');
  assert.ok(welcome.room.players.some((p) => p.name === gb.name && /^guest\d+$/.test(p.name)), 'gost se zove guest{broj}');

  b.tr.send({ t: 'start' });
  assert.equal((await b.waitFor('startFailed')).reason, 'NOT_HOST');
  // nova Solitaire soba je takmičenje; ovdje se igra jedna partija za zabavu
  assert.equal(welcome.room.settings?.ranked, true);
  const { ranked: _r, series: _s, ...single } = welcome.room.settings!;
  a.tr.send({ t: 'settings', settings: single });
  a.tr.send({ t: 'start' });
  const start = await a.waitFor('start');
  await b.waitFor('start');
  await sleep(start.startsInMs + 50);

  // par poteza, pa oba odustanu
  for (const p of [a, b]) {
    const tile = (PeaksEngine.getLegalActions(p.state as PeaksState) as PeaksAction[]).find((x) => x.type === 'playTile');
    if (tile && tile.type === 'playTile') p.act({ type: 'playTile', tileId: tile.tileId });
    p.act({ type: 'draw' });
  }
  await sleep(150);
  a.act({ type: 'forfeit' });
  b.act({ type: 'forfeit' });
  const end = await a.waitFor('end');
  assert.equal(end.ranking.length, 2);

  await sleep(100);
  const matchId = start.matchId;
  const res = await fetch(`http://127.0.0.1:${HTTP_PORT}/matches/${matchId}`);
  const rec = (await res.json()) as { verified: boolean; transport: string; ranking: { playerId: string; score: number }[] };
  assert.equal(rec.transport, 'online');
  assert.equal(rec.verified, true, 'server je ponovo odigrao replay oba igrača');
  assert.equal(rec.ranking.find((r) => r.playerId === ga.id)!.score, (a.state as PeaksState).score);
  // meč je vezan za nalog igrača u bazi
  const mp = await server.db.matchPlayer.findMany({ where: { matchId } });
  assert.deepEqual(mp.map((x) => x.playerId).sort(), [ga.id, gb.id].sort());
  // nagrade za utrku: oba igrača dobiju "završeno", pobjednik i pobjedu
  // nagrade se dijele poslije zapisa meča, jedna za drugom: sačekaj obje (pod opterećenjem kasne)
  let led = await server.db.rewardLedger.findMany({ where: { source: 'race', sourceId: matchId } });
  for (let i = 0; i < 30 && led.length < 2; i++) {
    await sleep(100);
    led = await server.db.rewardLedger.findMany({ where: { source: 'race', sourceId: matchId } });
  }
  assert.equal(led.length, 2);
  const winner = rec.ranking.find((r) => (r as any).place === 1)!.playerId;
  assert.ok(led.find((l) => l.playerId === winner)!.reason.includes('raceWin'));
  await roomA.leave();
  await roomB.leave();
});

test('zaključana soba (A13.1): lista soba bez šifre, ulaz samo sa šifrom, pozvani bez nje', async () => {
  const [go, gs, gf] = [await guest(), await guest(), await guest()];
  const roomO = await client().create(ONLINE_ROOM, { gameId: 'peaks', mode: 'private', variant: 'golf', accessToken: go.token });
  const owner = new Player(go.id).attach(roomO as unknown as OnlineRoomLike);
  const w = await owner.waitFor('welcome');
  const code = roomO.roomId;
  const openList = async () => (await (await fetch(`http://127.0.0.1:${HTTP_PORT}/rooms/open?game=peaks&variant=golf`)).text());

  // samo kod (zadano): nije na listi
  await sleep(50);
  assert.ok(!(await openList()).includes(code));

  owner.inbox = [];
  owner.tr.send({ t: 'settings', settings: { ...w.room.settings!, visibility: 'locked' }, password: 'zmaj42' });
  await owner.waitFor('room');
  await sleep(50);
  const raw = await openList();
  assert.ok(!raw.includes('zmaj42'), 'šifra nikad na listi');
  const row = (JSON.parse(raw) as any[]).find((r) => r.code === code);
  assert.ok(row, 'zaključana soba je na listi');
  assert.equal(row.locked, true);
  assert.equal(row.hostName, go.name);
  assert.equal(row.clients, 1);
  // druga igra / način je ne vide
  assert.ok(!(await (await fetch(`http://127.0.0.1:${HTTP_PORT}/rooms/open?game=peaks&variant=pyramid`)).text()).includes(code));

  await assert.rejects(client().joinById(code, { accessToken: gs.token }), /WRONG_PASSWORD/);
  await assert.rejects(client().joinById(code, { accessToken: gs.token, password: 'krivo' }), /WRONG_PASSWORD/);
  const roomS = await client().joinById(code, { accessToken: gs.token, password: 'zmaj42' });
  const s = new Player(gs.id).attach(roomS as unknown as OnlineRoomLike);
  await s.waitFor('welcome');

  // pozvani od vlasnika ulazi bez šifre
  await server.db.roomInvite.create({ data: { fromId: go.id, toId: gf.id, gameId: 'peaks', roomCode: code, expiresAt: new Date(Date.now() + 60_000) } });
  const roomF = await client().joinById(code, { accessToken: gf.token });
  const f = new Player(gf.id).attach(roomF as unknown as OnlineRoomLike);
  const wf = await f.waitFor('welcome');
  assert.equal(wf.room.players.length, 3);
  assert.equal(wf.room.settings?.visibility, 'locked');
  for (const r of [roomO, roomS, roomF]) await r.leave();
});

test('serija partija (A13.2): privatna Golf soba, sto iz generatora, tabela, Dalje, svaka partija verifikovan meč', async () => {
  const [ga, gb] = [await guest(), await guest()];
  const roomA = await client().create(ONLINE_ROOM, { gameId: 'peaks', mode: 'private', variant: 'golf', accessToken: ga.token });
  const a = new Player(ga.id).attach(roomA as unknown as OnlineRoomLike);
  const w = await a.waitFor('welcome');
  const roomB = await client().joinById(roomA.roomId, { accessToken: gb.token });
  const b = new Player(gb.id).attach(roomB as unknown as OnlineRoomLike);
  await b.waitFor('welcome');

  a.inbox = [];
  a.tr.send({ t: 'settings', settings: { ...w.room.settings!, ranked: undefined, visibility: 'open', hostTheme: 'forest', series: { games: 2, timeStepSec: 10, obstacles: ['ice'] } } });
  const room = await a.waitFor('room');
  assert.equal(room.room.settings?.series?.games, 2);
  assert.equal(room.room.settings?.hostTheme, 'forest');
  await sleep(50);
  const row = ((await (await fetch(`http://127.0.0.1:${HTTP_PORT}/rooms/open?game=peaks&variant=golf`)).json()) as any[]).find((r) => r.code === roomA.roomId);
  assert.equal(row?.games, 2, 'lista soba zna broj partija');

  const matches: string[] = [];
  for (const game of [1, 2]) {
    for (const p of [a, b]) p.inbox = [];
    if (game === 1) a.tr.send({ t: 'start' });
    else {
      b.tr.send({ t: 'next' });
      assert.equal((await b.waitFor('startFailed')).reason, 'NOT_HOST');
      a.tr.send({ t: 'next' });
    }
    const start = await a.waitFor('start');
    await b.waitFor('start');
    assert.deepEqual(start.series, { game, of: 2 });
    assert.equal(start.match.gameId === 'peaks' && start.match.setup.layout.id, `series-golf-${game}`);
    assert.equal(start.match.gameId === 'peaks' && start.match.rules.time.limitSec, w.room.settings!.timeSec - (game - 1) * 10);
    matches.push(start.matchId);
    await sleep(start.startsInMs + 50);
    a.act({ type: 'forfeit' });
    b.act({ type: 'forfeit' });
    const end = await a.waitFor('end');
    assert.equal(end.series?.game, game);
    assert.equal(end.series?.final, game === 2);
  }
  assert.notEqual(matches[0], matches[1]);
  for (const id of matches) {
    let rec: any = null;
    for (let i = 0; i < 30 && !rec?.verified; i++) {
      await sleep(100);
      rec = await (await fetch(`http://127.0.0.1:${HTTP_PORT}/matches/${id}`)).json();
    }
    assert.equal(rec.verified, true, `partija ${id} verifikovana`);
  }
  await roomA.leave();
  await roomB.leave();
});

test('brzi Spin Yamb meč: dva igrača u istoj sobi, automatski start', async () => {
  const [g1, g2, g3] = [await guest(), await guest(), await guest()];
  const r1 = await client().joinOrCreate(ONLINE_ROOM, { gameId: 'spinyamb', mode: 'quick', accessToken: g1.token });
  const p1 = new Player(g1.id).attach(r1 as unknown as OnlineRoomLike);
  await p1.waitFor('welcome');
  const room2 = await client().joinOrCreate(ONLINE_ROOM, { gameId: 'spinyamb', mode: 'quick', accessToken: g2.token });
  assert.equal(room2.roomId, r1.roomId, 'drugi igrač ulazi u istu sobu');
  const p2 = new Player(g2.id).attach(room2 as unknown as OnlineRoomLike);
  const start = await p2.waitFor('start', 3000);
  assert.equal(start.match.gameId, 'spinyamb');
  assert.equal(start.match.gameId === 'spinyamb' && start.match.rules.timer.startsOn, 'roundStart');

  // meč je zaključan: treći igrač dobija novu sobu
  const room3 = await client().joinOrCreate(ONLINE_ROOM, { gameId: 'spinyamb', mode: 'quick', accessToken: g3.token });
  assert.notEqual(room3.roomId, r1.roomId);
  await room3.leave();

  await sleep(start.startsInMs + 50);
  p1.act({ type: 'spin' });
  await p2.waitFor('progress');
  p1.act({ type: 'forfeit' });
  p2.act({ type: 'forfeit' });
  const end = await p1.waitFor('end');
  assert.equal(end.ranking.length, 2);
  await r1.leave();
  await room2.leave();
});

test('Mahjong utrka: posebna soba (variant u metapodacima), Peaks soba je druga', async () => {
  const [g1, g2] = [await guest(), await guest()];
  const mj = await client().joinOrCreate(ONLINE_ROOM, { gameId: 'peaks', mode: 'quick', variant: 'mahjong', accessToken: g1.token });
  const pk = await client().joinOrCreate(ONLINE_ROOM, { gameId: 'peaks', mode: 'quick', variant: 'classic', accessToken: g2.token });
  assert.notEqual(mj.roomId, pk.roomId);
  const a = new Player(g1.id).attach(mj as unknown as OnlineRoomLike);
  const b = new Player(g2.id).attach(pk as unknown as OnlineRoomLike);
  await a.waitFor('welcome');
  await b.waitFor('welcome');
  const rooms = (await fetch(`http://127.0.0.1:${HTTP_PORT}/rooms`).then((r) => r.json())) as any[];
  assert.equal(rooms.find((r) => r.roomId === mj.roomId)?.metadata.variant, 'mahjong');
  assert.equal(rooms.find((r) => r.roomId === pk.roomId)?.metadata.variant, 'classic');
  // izabrani način: Golf soba je odvojena od TriPeaks sobe i igra samo Golf raspored
  const [g3, g4] = [await guest(), await guest()];
  const golf = await client().joinOrCreate(ONLINE_ROOM, { gameId: 'peaks', mode: 'quick', variant: 'golf', accessToken: g3.token });
  const tri = await client().joinOrCreate(ONLINE_ROOM, { gameId: 'peaks', mode: 'quick', variant: 'tripeaks', accessToken: g4.token });
  assert.notEqual(golf.roomId, tri.roomId);
  assert.notEqual(golf.roomId, pk.roomId);
  const c = new Player(g3.id).attach(golf as unknown as OnlineRoomLike);
  const w = await c.waitFor('welcome');
  assert.equal(w.room.settings?.sub, 'golf');
  assert.equal(w.room.editable, undefined, 'javni meč: postavke se ne mijenjaju');
  await golf.leave();
  await tri.leave();
  await mj.leave();
  await pk.leave();
});

test('FreeCell utrka: privatna soba, isti seed, kraj i verifikovan replay', async () => {
  const [g1, g2] = [await guest(), await guest()];
  const room = await client().create(ONLINE_ROOM, { gameId: 'freecell', mode: 'private', accessToken: g1.token });
  const a = new Player(g1.id).attach(room as unknown as OnlineRoomLike);
  await a.waitFor('welcome');
  const room2 = await client().joinById(room.roomId, { accessToken: g2.token });
  const b = new Player(g2.id).attach(room2 as unknown as OnlineRoomLike);
  const bw = await b.waitFor('welcome');
  assert.equal(bw.room.editable, true, 'privatna soba: vlasnik mijenja postavke');
  // gost ne mijenja postavke; vlasnik bira Teško (3 ćelije) i svako svoje dijeljenje
  b.tr.send({ t: 'settings', settings: { ...bw.room.settings!, sub: 'easy' } });
  assert.equal((await b.waitFor('startFailed')).reason, 'NOT_HOST');
  a.tr.send({ t: 'settings', settings: { ...bw.room.settings!, sub: 'hard', sameDeal: false, timeSec: 300 } });
  for (let i = 0; i < 50 && b.inbox.filter((m) => m.t === 'room').at(-1)?.room.settings?.sub !== 'hard'; i++) await sleep(20);
  assert.equal((b.inbox.filter((m) => m.t === 'room').at(-1) as any).room.settings.sub, 'hard', 'gost vidi nove postavke');
  a.tr.send({ t: 'start' });
  const start = await a.waitFor('start', 3000);
  const startB = await b.waitFor('start', 3000);
  assert.notEqual(start.seed, startB.seed, 'svako svoje dijeljenje');
  assert.equal(start.match.gameId === 'freecell' && start.match.rules.deal.cells, 3);
  assert.equal(start.match.gameId === 'freecell' && start.match.rules.time.limitSec, 300);
  assert.equal(start.match.gameId, 'freecell');
  assert.equal(start.match.gameId === 'freecell' && start.match.rules.play.undos, 0);
  await sleep(start.startsInMs + 50);
  a.act({ type: 'forfeit' });
  b.act({ type: 'forfeit' });
  const end = await a.waitFor('end');
  assert.equal(end.ranking.length, 2);
  // Igraj opet: soba se vraća u lobi sa istim igračima
  a.inbox.length = 0;
  a.tr.send({ t: 'rematch' });
  for (let i = 0; i < 50 && !a.inbox.some((m) => m.t === 'room' && m.room.status === 'lobby'); i++) await sleep(20);
  const lobby = a.inbox.find((m) => m.t === 'room' && m.room.status === 'lobby') as any;
  assert.ok(lobby, 'soba je opet u lobiju');
  assert.equal(lobby.room.players.length, 2);
  assert.equal(lobby.room.settings.sub, 'hard', 'postavke ostaju');
  await room.leave();
  await room2.leave();
});

test('POST /replays: ispravan LAN meč se prihvata (neverifikovan), podmetnut se odbija', async () => {
  // napravi LAN meč lokalno: jedan igrač, nekoliko poteza, odustao
  const { RoomHost, ManualClock } = await import('@peakspin/net');
  const clock = new ManualClock();
  const match = { gameId: 'peaks' as const, rules: server.config.rules.peaks, setup: { layout: server.config.layouts[0]! } };
  let ended: { ranking: unknown; replays: any[] } | null = null;
  const room = new RoomHost({ code: 'LANX', matchId: 'lan1', seed: 'lan-seed', rulesVersion: 1, match, clock, hostPlayerId: 'h', onEnd: (ranking, replays) => (ended = { ranking, replays }) });
  const links = ['h', 'g'].map((id) => {
    const h = room.attach({ send: () => {}, close: () => {} });
    h.receive({ t: 'join', protocolVersion: PROTOCOL_VERSION, playerId: id, name: id, code: 'LANX' });
    return h;
  });
  room.start();
  clock.advance(4000);
  links[0]!.receive({ t: 'action', action: { type: 'draw', at: 1000 } });
  links[0]!.receive({ t: 'action', action: { type: 'forfeit', at: 1500 } });
  links[1]!.receive({ t: 'action', action: { type: 'forfeit', at: 1600 } });
  const e = ended as { ranking: unknown; replays: any[] } | null; // dodijeljeno u onEnd
  assert.ok(e);
  const body = { matchId: 'lan1', seed: 'lan-seed', rulesVersion: 1, match, ranking: e.ranking, replays: e.replays };

  const ok = await fetch(`http://127.0.0.1:${HTTP_PORT}/replays`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal(ok.status, 200);
  const okBody = (await ok.json()) as { verified: boolean };
  assert.equal(okBody.verified, false, 'LAN nikad nije verifikovan za rangirano');

  // podmetnut rezultat: veći bodovi nego što replay daje
  const forged = structuredClone(body);
  forged.replays[0].claimedResult.score += 100_000;
  const bad = await fetch(`http://127.0.0.1:${HTTP_PORT}/replays`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(forged) });
  assert.equal(bad.status, 422);
  const badBody = (await bad.json()) as { verdicts: { valid: boolean; reason?: string }[] };
  assert.equal(badBody.verdicts[0]!.reason, 'RESULT_MISMATCH');
});

test('takmičenje online: 10 rundi, postavke zaključane, zbir na rang listi jednom po igraču', async () => {
  const [ga, gb] = [await guest(), await guest()];
  const roomA = await client().create(ONLINE_ROOM, { gameId: 'peaks', mode: 'private', variant: 'pyramid', accessToken: ga.token });
  const a = new Player(ga.id).attach(roomA as unknown as OnlineRoomLike);
  const w = await a.waitFor('welcome');
  const b = new Player(gb.id).attach((await client().joinById(roomA.roomId, { accessToken: gb.token })) as unknown as OnlineRoomLike);
  await b.waitFor('welcome');
  a.inbox = [];
  // pokušaj izmjene (više vremena, 3 ključa) uz uključeno takmičenje: ostaje zadano
  a.tr.send({ t: 'settings', settings: { ...w.room.settings!, timeSec: 600, series: { games: 3, timeStepSec: 0, obstacles: [], keys: 3 } } });
  const s = (await a.waitFor('room')).room.settings!;
  assert.deepEqual([s.timeSec, s.series?.games, s.series?.keys, s.ranked], [90, 10, 1, true]);
  const locked: boolean[] = [];
  const totals = { [ga.id]: 0, [gb.id]: 0 } as Record<string, number>;
  for (let game = 1; game <= 10; game++) {
    for (const p of [a, b]) p.inbox = [];
    a.tr.send({ t: game === 1 ? 'start' : 'next' });
    const [sa, sb] = [await a.waitFor('start'), await b.waitFor('start')];
    assert.equal(sa.seed, sb.seed, 'isti raspored za sve u sobi');
    const { tiles } = (sa.match.setup as any).layout as { tiles: any[] };
    assert.ok(tiles.every((x) => (x.kind === 'card' || x.kind === 'key') && !x.ice && !x.bomb && !x.suitLock && !x.gold && !x.clock), `runda ${game}: samo katanac`);
    locked.push(tiles.some((x) => x.lockedByKey));
    await sleep(Math.max(0, sa.startsInMs) + 30);
    const tile = (PeaksEngine.getLegalActions(a.state as PeaksState) as PeaksAction[]).find((x) => x.type === 'playPile' || x.type === 'playTile');
    if (tile?.type === 'playTile') a.act({ type: 'playTile', tileId: tile.tileId });
    a.act({ type: 'forfeit' });
    b.act({ type: 'forfeit' });
    const end = await a.waitFor('end');
    for (const r of end.series!.rows) totals[r.playerId] = r.total;
  }
  assert.deepEqual([locked.slice(0, 2), locked.slice(6)], [[false, false], [true, true, true, true]], 'katanac: prve dvije runde bez, od 7. uvijek');
  let rows: { playerId: string; score: number }[] = [];
  for (let i = 0; i < 50 && rows.length < 2; i++) {
    await sleep(100);
    rows = await server.db.scoreEntry.findMany({ where: { gameId: 'peaks-pyramid' } });
  }
  assert.deepEqual(Object.fromEntries(rows.map((r) => [r.playerId, r.score])), totals);
  await roomA.leave();
});
