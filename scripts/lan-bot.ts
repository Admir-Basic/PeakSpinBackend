/**
 * LAN bot za razvoj: igra utrku preko pravog TCP-a, kao drugi telefon.
 *
 *   pnpm lan:bot join 192.168.1.5:47820 K7QX     bot ulazi u sobu na telefonu
 *   pnpm lan:bot host spinyamb                    bot pravi sobu na ovom računaru (telefon ulazi)
 *   pnpm lan:bot online KOD                       bot ulazi u online sobu (server na localhost:2567)
 *   pnpm lan:bot online quick spinyamb            bot traži brzi meč
 *
 * Emulator: za "join" prvo `adb forward tcp:47820 tcp:47820` pa `join 127.0.0.1 KOD`;
 * za "host" emulator ulazi na adresu 10.0.2.2 (računar).
 */
import * as net from 'node:net';
import { PeaksEngine, type PeaksAction, type PeaksState } from '@peakspin/engine-peaks';
import { SpinYambEngine, availableCombinations, pickPoints, timerDeadline, type SpinYambState } from '@peakspin/engine-spinyamb';
import { Client } from '@colyseus/sdk';
import { LanClientTransport, LanHostServer, LoopbackTransport, ONLINE_ROOM, OnlineTransport, RoomHost, randomRoomCode, systemClock, type OnlineRoomLike, type TcpModuleLike, type Transport } from '@peakspin/net';
import { LAN_PORT, PROTOCOL_VERSION, parseLanInvite, type HostMessage, type WireAction } from '@peakspin/protocol';
import { generateSeed } from '@peakspin/rng';
import { PEAKS_DEFAULT_RULES, PeaksLayoutSchema, SPINYAMB_MULTIPLAYER_RULES } from '@peakspin/rules-schema';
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

  const step = () => {
    if (!state || state.status !== 'playing' || elapsed() < 0) return;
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
        engine = gameId === 'peaks' ? PeaksEngine : SpinYambEngine;
        startWall = Date.now() + m.startsInMs;
        state = engine.createGame({ rules: m.match.rules, seed: m.seed, setup: m.match.setup });
        apply({ type: 'start', at: 0 });
        for (const a of m.actions ?? []) apply(a);
        log('START', gameId, 'za', m.startsInMs, 'ms');
        loop ??= setInterval(step, 900);
        return;
      case 'progress':
        return;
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
    const gameId = a1 === 'peaks' ? 'peaks' : 'spinyamb';
    const code = randomRoomCode();
    const layout = PeaksLayoutSchema.parse(JSON.parse(readFileSync(new URL('../packages/docs/examples/layouts/proto-1.json', import.meta.url), 'utf8')));
    const room = new RoomHost({
      code,
      matchId: `bot-${code}`,
      seed: generateSeed(),
      rulesVersion: 1,
      match: gameId === 'peaks' ? { gameId, rules: PEAKS_DEFAULT_RULES, setup: { layout } } : { gameId, rules: SPINYAMB_MULTIPLAYER_RULES, setup: { streamKey: 'shared' } },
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
        : await client.joinById(String(a1).toUpperCase(), { accessToken });
    log('online soba', room.roomId);
    const tr = new OnlineTransport(room as unknown as OnlineRoomLike);
    playAsBot(tr, `bot_${generateSeed().slice(0, 6)}`, 'Bot', room.roomId, () => setTimeout(() => process.exit(0), 500));
    return;
  }
  console.log('Upotreba: lan-bot join <ip[:port]> <KOD> | lan-bot host <peaks|spinyamb>');
}

void main();
