/**
 * LAN bot za razvoj: igra utrku preko pravog TCP-a, kao drugi telefon.
 *
 *   pnpm lan:bot join 192.168.1.5:47820 K7QX     bot ulazi u sobu na telefonu
 *   pnpm lan:bot host spinyamb                    bot pravi sobu na ovom računaru (telefon ulazi)
 *   pnpm lan:bot online KOD                       bot ulazi u online sobu (server na localhost:2567)
 *   pnpm lan:bot online quick spinyamb            bot traži brzi meč
 *   pnpm lan:bot online create forest 3           bot pravi privatnu Peaks sobu sa svojom temom (A13.3) i serijom od 3 partije (A13.2), kreće kad neko uđe
 *   pnpm lan:bot online create classic 1 fun      isto sa zabavnim modom (A13.5)
 *   pnpm lan:bot online create classic 1 fun spinyamb   Spin Yamb soba (3 runde ili BOT_ROUNDS, eliminacija) sa zabavnim modom
 *   BOT_FORFEIT_SEC=15                            bot odustane poslije 15 s, pa (u zabavnom modu) smeta ostalima svakih 3,2 s
 *   BOT_TEASE=emoji                               šalje samo tu vrstu efekta (emoji | shake | sound | blot)
 *   BOT_ROUNDS=10                                 broj rundi Spin Yamb sobe u "create"
 *   pnpm lan:bot host blocks                      soba padajućih blokova sa dvobojem (BOT_VERSUS=0: obična utrka)
 *   pnpm lan:bot host blockfit                    soba Slagalice sa dvobojem (kamenje; BOT_VERSUS=0: obična utrka)
 *   pnpm lan:bot host hexa                        soba Saća sa dvobojem (BOT_VERSUS=0: obična utrka)
 *   Bot igra Peaks, Spin Yamb, blokove i Slagalicu; u drugim igrama samo stoji u sobi.
 *
 * Emulator: za "join" prvo `adb forward tcp:47820 tcp:47820` pa `join 127.0.0.1 KOD`;
 * za "host" emulator ulazi na adresu 10.0.2.2 (računar).
 */
import * as net from 'node:net';
import { bestBlockFitPlacement, bestBlocksPlacement, bestHexaPlacement } from '@peakspin/bots';
import { HexaEngine, type HexaState } from '@peakspin/engine-hexa';
import { BlockFitEngine, type BlockFitState } from '@peakspin/engine-blockfit';
import { BlocksEngine, type BlocksState } from '@peakspin/engine-blocks';
import { PeaksEngine, type PeaksAction, type PeaksState } from '@peakspin/engine-peaks';
import { SpinYambEngine, availableCombinations, pickPoints, timerDeadline, type SpinYambState } from '@peakspin/engine-spinyamb';
import { Client } from '@colyseus/sdk';
import { LanClientTransport, LanHostServer, LoopbackTransport, ONLINE_ROOM, OnlineTransport, RoomHost, randomRoomCode, systemClock, type OnlineRoomLike, type TcpModuleLike, type Transport } from '@peakspin/net';
import { LAN_PORT, PROTOCOL_VERSION, parseLanInvite, type HostMessage, type WireAction } from '@peakspin/protocol';
import { generateSeed } from '@peakspin/rng';
import { BLOCKFIT_RACE_RULES, BLOCKS_RACE_RULES, HEXA_RACE_RULES, PEAKS_DEFAULT_RULES, PeaksLayoutSchema, SPINYAMB_MULTIPLAYER_RULES } from '@peakspin/rules-schema';
import { readFileSync } from 'node:fs';

const tcp = net as unknown as TcpModuleLike;
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);

/** Bot igrač: drži svoje engine stanje, igra jednostavno i šalje akcije kroz transport. */
function playAsBot(tr: Transport, playerId: string, name: string, code: string, onEnd: () => void) {
  let state: any = null;
  let engine: any = null;
  let startWall = 0;
  let gameId = '';
  let loop: ReturnType<typeof setInterval> | null = null;
  const elapsed = () => Date.now() - startWall;

  const apply = (a: WireAction) => {
    const r = engine.applyAction(state, a);
    if (!r.ok) return log('lokalno odbijeno', a.type, r.error.code), false;
    state = r.state;
    return true;
  };
  const send = (input: Record<string, unknown>) => {
    const a = { ...input, at: Math.max(state.nowMs, elapsed()) } as WireAction;
    if (apply(a)) tr.send({ t: 'action', action: a });
  };

  // zabavni mod (A13.5): poslije odustajanja efekti svima, redom kroz sve vrste
  const forfeitSec = Number(process.env.BOT_FORFEIT_SEC) || 0;
  let teaseN = 0;
  let lastTease = 0;
  const all = [{ kind: 'emoji', pick: 0 }, { kind: 'shake' }, { kind: 'sound', pick: 1 }, { kind: 'blot' }, { kind: 'emoji', pick: 2 }, { kind: 'sound', pick: 0 }] as const;
  // BOT_TEASE=emoji: samo ta vrsta (za snimanje jednog efekta)
  const kinds = process.env.BOT_TEASE ? all.filter((k) => k.kind === process.env.BOT_TEASE) : all;
  let teaseLeft = 1;
  let nextMoveWall = 0;
  const step = () => {
    if (!engine) return;
    if (state && state.status === 'ended' && forfeitSec && teaseLeft > 0 && Date.now() - lastTease > 3200) {
      lastTease = Date.now();
      const k = kinds[teaseN++ % kinds.length]!;
      tr.send({ t: 'tease', to: 'all', ...k });
      return;
    }
    if (!state || state.status !== 'playing' || elapsed() < 0) return;
    if (forfeitSec && elapsed() > forfeitSec * 1000) return send({ type: 'forfeit' });
    if (gameId === 'blocks') {
      // sat lokalno (kao BlocksSession: tick se šalje samo kad završi partiju), potez svakih BOT_STEP_MS
      const b = state as BlocksState;
      const at = Math.max(b.nowMs, elapsed());
      const r = BlocksEngine.applyAction(b, { type: 'tick', at });
      if (r.ok) {
        state = r.state;
        if (state.status === 'ended') return log('kraj:', state.endReason), tr.send({ t: 'action', action: { type: 'tick', at } as WireAction });
      }
      if (Date.now() < nextMoveWall) return;
      nextMoveWall = Date.now() + (Number(process.env.BOT_STEP_MS) || 1300) * (0.7 + Math.random() * 0.6);
      const plan = bestBlocksPlacement(state as BlocksState);
      if (plan) for (const input of plan.inputs) send(input);
      return;
    }
    if (gameId === 'blockfit') {
      // Slagalica: kraj sata javi tick, inače postavi najbolji komad svakih BOT_STEP_MS
      const b = state as BlockFitState;
      if (b.timeLimitMs > 0 && elapsed() >= b.timeLimitMs) return send({ type: 'tick' });
      const plan = bestBlockFitPlacement(b);
      if (plan) return send({ type: 'place', slot: plan.slot, x: plan.x, y: plan.y });
      return;
    }
    if (gameId === 'hexa') {
      // Saće: isto kao Slagalica
      const h = state as HexaState;
      if (h.timeLimitMs > 0 && elapsed() >= h.timeLimitMs) return send({ type: 'tick' });
      const plan = bestHexaPlacement(h);
      if (plan) return send({ type: 'place', slot: plan.slot, cell: plan.cell });
      return;
    }
    if (gameId === 'spinyamb') {
      const y = state as SpinYambState;
      if (y.phase === 'roundOver') return;
      const d = timerDeadline(y);
      if (d !== null && elapsed() >= d) return send({ type: 'tick' });
      if (y.phase === 'awaitingSpin') return send({ type: 'spin' });
      const best = availableCombinations(y)
        .map((c) => ({ c, pts: pickPoints(y.rules, c, y.rollsThisTurn).points }))
        .sort((a, b) => b.pts - a.pts)[0];
      if (best && (best.pts >= 60_000 || y.rollsThisTurn >= y.rules.rolls.maxRolls)) return send({ type: 'pick', comboId: best.c.id });
      return send({ type: 'spin' });
    }
    const p = state as PeaksState;
    if (elapsed() >= p.timeLimitMs) return send({ type: 'tick' });
    const tile = (PeaksEngine.getLegalActions(p) as PeaksAction[]).find((a) => a.type === 'playTile');
    if (tile && tile.type === 'playTile') return send({ type: 'playTile', tileId: tile.tileId });
    if (p.deck.length > 0) return send({ type: 'draw' });
  };

  tr.onMessage((m: HostMessage) => {
    switch (m.t) {
      case 'welcome':
        return log('u sobi', m.room.code, 'igrači:', m.room.players.map((p) => p.name).join(', '));
      case 'room':
        return log('soba:', m.room.status, m.room.players.map((p) => `${p.name}${p.connected ? '' : '(off)'}`).join(', '));
      case 'start':
        gameId = m.match.gameId;
        engine = gameId === 'peaks' ? PeaksEngine : gameId === 'spinyamb' ? SpinYambEngine : gameId === 'blocks' ? BlocksEngine : gameId === 'blockfit' ? BlockFitEngine : gameId === 'hexa' ? HexaEngine : null;
        // druge igre bot ne zna igrati: samo stoji u sobi (za probu sobe i izgleda)
        if (!engine) return log('START', gameId, '(bot samo stoji u sobi)');
        startWall = Date.now() + m.startsInMs;
        state = engine.createGame({ rules: m.match.rules, seed: m.seed, setup: m.match.setup });
        apply({ type: 'start', at: 0 });
        for (const a of m.actions ?? []) apply(a);
        log('START', gameId, 'za', m.startsInMs, 'ms');
        // BOT_STEP_MS: koliko često bot igra potez (sporiji bot = vidi se čekanje ostalih na kraju utrke)
        loop ??= setInterval(step, gameId === 'blocks' ? 100 : Number(process.env.BOT_STEP_MS) || 900);
        return;
      case 'progress':
        return;
      case 'attack':
        // dvoboj: sivi redovi (Blokovi) ili kamenje (Slagalica) od protivnika, bot ih upiše kao svoju akciju (kao telefon)
        log('napad od', m.from.slice(0, 8), m.lines);
        if (state?.status === 'playing') send(gameId === 'blockfit' || gameId === 'hexa' ? { type: 'stones', count: m.lines } : { type: 'garbage', lines: m.lines });
        return;
      case 'teased':
        return log('EFEKT od', m.name, m.kind, m.pick ?? '');
      case 'teaseAck':
        teaseLeft = m.left;
        return log('efekt poslan:', m.sent, 'preostalo', m.left);
      case 'roundStandings':
        log(`runda ${m.round}:`, m.standings.map((s) => `${s.place}. ${s.playerId.slice(0, 8)} ${s.roundScore}`).join(' | '));
        setTimeout(() => tr.send({ t: 'ready', ready: true }), 1500);
        return;
      case 'nextRound':
      case 'raceEnd': {
        const a = { type: m.t, at: m.at } as WireAction;
        setTimeout(() => apply({ ...a, at: Math.max(state.nowMs, a.at) }), Math.max(0, m.at - elapsed()));
        return;
      }
      case 'end':
        log('KRAJ:', m.ranking.map((r) => `${r.place}. ${r.name} ${r.score}`).join(' | '));
        if (loop) clearInterval(loop);
        loop = null;
        teaseN = 0;
        teaseLeft = 1;
        // serija (A13.2): tabela poslije partije, bot čeka sljedeći start
        if (m.series && !m.series.final) return log(`serija ${m.series.game}/${m.series.of}:`, m.series.rows.map((r) => `${r.place}. ${r.name} ${r.total}`).join(' | '));
        return onEnd();
      case 'error':
        log('GREŠKA', m.code, m.message);
        return;
      case 'rejected':
        return log('host odbio', m.action.type, m.code);
    }
  });
  const join = () => tr.send({ t: 'join', protocolVersion: PROTOCOL_VERSION, playerId, name, code });
  let joined = false;
  tr.onStatus((s, r) => {
    log('veza:', s, r ?? '');
    if (s === 'open' && !joined) {
      joined = true;
      join();
    }
  });
  if (tr.status === 'open') {
    joined = true;
    join();
  }
}

async function main() {
  const [mode, a1, a2] = process.argv.slice(2);
  if (mode === 'join') {
    const inv = parseLanInvite(`${a1} ${a2}`);
    if (!inv) throw new Error('Upotreba: join <ip[:port]> <KOD>');
    const tr = new LanClientTransport(tcp, inv, systemClock);
    playAsBot(tr, `bot_${generateSeed().slice(0, 6)}`, 'Bot', inv.code, () => setTimeout(() => process.exit(0), 500));
    return;
  }
  if (mode === 'host') {
    const gameId = a1 === 'peaks' ? 'peaks' : a1 === 'blocks' ? 'blocks' : a1 === 'blockfit' ? 'blockfit' : a1 === 'hexa' ? 'hexa' : 'spinyamb';
    const code = randomRoomCode();
    const layout = PeaksLayoutSchema.parse(JSON.parse(readFileSync(new URL('../packages/docs/examples/layouts/proto-1.json', import.meta.url), 'utf8')));
    const room = new RoomHost({
      code,
      matchId: `bot-${code}`,
      seed: generateSeed(),
      rulesVersion: 1,
      match:
        gameId === 'peaks'
          ? { gameId, rules: PEAKS_DEFAULT_RULES, setup: { layout } }
          : gameId === 'blocks'
            ? { gameId, rules: { ...BLOCKS_RACE_RULES, versus: { ...BLOCKS_RACE_RULES.versus, enabled: process.env.BOT_VERSUS !== '0' } }, setup: {} }
            : gameId === 'blockfit'
              ? { gameId, rules: { ...BLOCKFIT_RACE_RULES, versus: { ...BLOCKFIT_RACE_RULES.versus, enabled: process.env.BOT_VERSUS !== '0' } }, setup: {} }
              : gameId === 'hexa'
                ? { gameId, rules: { ...HEXA_RACE_RULES, versus: { ...HEXA_RACE_RULES.versus, enabled: process.env.BOT_VERSUS !== '0' } }, setup: {} }
                : { gameId, rules: SPINYAMB_MULTIPLAYER_RULES, setup: { streamKey: 'shared' } },
      hostPlayerId: 'bot-host',
      clock: systemClock,
      onChange: (r) => {
        // kreni čim neko uđe
        if (r.status === 'lobby' && r.players.filter((p) => p.connected).length >= 2) {
          setTimeout(() => log('start:', room.start() ?? 'ok'), 3000);
        }
      },
    });
    const server = new LanHostServer(room, tcp, systemClock, { port: Number(a2) || LAN_PORT });
    const port = await server.listen();
    log(`Soba ${code} (${gameId}) na portu ${port}. Emulator: 10.0.2.2 ${code}`);
    playAsBot(new LoopbackTransport(room), 'bot-host', 'Bot domaćin', code, () => setTimeout(() => process.exit(0), 1000));
    return;
  }
  if (mode === 'online') {
    const url = process.env.SERVER_URL ?? 'ws://127.0.0.1:2567';
    const http = process.env.SERVER_HTTP ?? 'http://127.0.0.1:2568';
    // online traži nalog: bot je gost
    const session = (await fetch(`${http}/auth/guest`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"deviceName":"lan-bot"}' }).then((r) => r.json())) as { accessToken: string; player: { name: string } };
    log('nalog', session.player.name);
    const client = new Client(url);
    const accessToken = session.accessToken;
    const room =
      a1 === 'quick'
        ? await client.joinOrCreate(ONLINE_ROOM, { gameId: a2 === 'peaks' ? 'peaks' : 'spinyamb', mode: 'quick', accessToken })
        : a1 === 'create'
          ? await client.create(ONLINE_ROOM, { gameId: process.argv[7] === 'spinyamb' ? 'spinyamb' : 'peaks', mode: 'private', accessToken, variant: process.argv[7] === 'spinyamb' ? 'sprint' : 'tripeaks' })
          : await client.joinById(String(a1).toUpperCase(), { accessToken });
    log('online soba', room.roomId);
    const tr = new OnlineTransport(room as unknown as OnlineRoomLike);
    if (a1 === 'create') {
      // vlasnik: tema domaćina i serija, pa start čim uđe drugi igrač
      let configured = false;
      let started = false;
      tr.onMessage((m: HostMessage) => {
        if ((m.t !== 'welcome' && m.t !== 'room') || !m.room.settings) return;
        if (!configured) {
          configured = true;
          const games = Number(process.argv[5]) || 1;
          const fun = process.argv[6] === 'fun';
          const settings = { ...m.room.settings, ...(a2 && a2 !== 'classic' ? { hostTheme: a2 } : {}), ...(games > 1 ? { series: { games, timeStepSec: 0, obstacles: ['wild', 'gold'] as const } } : {}), ...(fun ? { fun: true } : {}), ...(process.argv[7] === 'spinyamb' ? { rounds: Number(process.env.BOT_ROUNDS) || 3, elimination: true } : {}) };
          tr.send({ t: 'settings', settings: settings as never });
          return log('postavke: tema', settings.hostTheme ?? '-', 'partija', games, fun ? 'zabavni mod' : '');
        }
        if (!started && m.room.status === 'lobby' && m.room.players.filter((p) => p.connected).length >= 2) {
          started = true;
          setTimeout(() => tr.send({ t: 'start' }), 8000);
        }
      });
    }
    playAsBot(tr, `bot_${generateSeed().slice(0, 6)}`, 'Bot', room.roomId, () => setTimeout(() => process.exit(0), 500));
    return;
  }
  console.log('Upotreba: lan-bot join <ip[:port]> <KOD> | lan-bot host <peaks|spinyamb|blocks|blockfit|hexa>');
}

void main();
