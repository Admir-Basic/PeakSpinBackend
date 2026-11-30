import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SPINYAMB_MULTIPLAYER_RULES } from '@peakspin/rules-schema';
import { LAN_PORT, LineDecoder, PROTOCOL_VERSION, encodeLine, lanInviteUrl, parseClientMessage, parseHostMessage, parseLanInvite } from '../src/index';

test('LineDecoder: poruke rasute po komadima i više u jednom komadu', () => {
  const d = new LineDecoder();
  const a = encodeLine({ t: 'ready', ready: true });
  const b = encodeLine({ t: 'leave' });
  assert.deepEqual(d.push(a.slice(0, 5)), []);
  assert.deepEqual(d.push(a.slice(5) + b.slice(0, 3)), [a.trim()]);
  assert.deepEqual(d.push(b.slice(3)), [b.trim()]);
  assert.throws(() => d.push('x'.repeat(300 * 1024)), /LINE_TOO_LONG/);
});

test('parseClientMessage: host odbija nepoznato i neispravno', () => {
  const ok = parseClientMessage(JSON.stringify({ t: 'join', protocolVersion: PROTOCOL_VERSION, playerId: 'p1', name: 'Admir', code: 'K7QX' }));
  assert.equal(ok.ok, true);
  assert.equal(parseClientMessage('{nije json').ok, false);
  assert.equal(parseClientMessage(JSON.stringify({ t: 'hack' })).ok, false);
  assert.equal(parseClientMessage(JSON.stringify({ t: 'join', protocolVersion: 1, playerId: 'p1', name: '', code: 'K7QX' })).ok, false);
  assert.equal(parseClientMessage(JSON.stringify({ t: 'action', action: { type: 'spin', at: -5 } })).ok, false);
  // polja akcije prolaze (provjerava ih engine na hostu)
  const act = parseClientMessage(JSON.stringify({ t: 'action', action: { type: 'pick', at: 100, comboId: 'yamb' } }));
  assert.ok(act.ok && act.msg.t === 'action' && act.msg.action.comboId === 'yamb');
});

test('start poruka nosi i provjerava pravila', () => {
  const msg = { t: 'start', matchId: 'm1', seed: 'abc', rulesVersion: 1, startsInMs: 3000, match: { gameId: 'spinyamb', rules: SPINYAMB_MULTIPLAYER_RULES, setup: { streamKey: 'shared' } } };
  assert.equal(parseHostMessage(JSON.stringify(msg)).ok, true);
  const bad = { ...msg, match: { ...msg.match, rules: { ...SPINYAMB_MULTIPLAYER_RULES, reels: { ...SPINYAMB_MULTIPLAYER_RULES.reels, count: 99 } } } };
  assert.equal(parseHostMessage(JSON.stringify(bad)).ok, false);
});

test('LAN poziv: QR link i ručni unos', () => {
  const inv = { host: '192.168.1.5', port: 47820, code: 'K7QX' };
  assert.deepEqual(parseLanInvite(lanInviteUrl(inv)), inv);
  assert.deepEqual(parseLanInvite('192.168.1.5:47820 k7qx'), inv);
  assert.deepEqual(parseLanInvite('10.0.0.2 ABCD'), { host: '10.0.0.2', port: LAN_PORT, code: 'ABCD' });
  assert.equal(parseLanInvite('peakspin://lan?h=1.2.3.4&p=99999&c=ABCD'), null);
  assert.equal(parseLanInvite('samo tekst'), null);
});

test('glas: poruke za spajanje se provjeravaju, offer šalje manji playerId', async () => {
  const { VoiceClientMessageSchema, VoiceHostMessageSchema, voiceOfferer } = await import('../src/index');
  assert.ok(VoiceClientMessageSchema.safeParse({ t: 'signal', to: 'p2', signal: { kind: 'offer', sdp: 'v=0' } }).success);
  assert.ok(VoiceClientMessageSchema.safeParse({ t: 'signal', to: 'p2', signal: { kind: 'ice', candidate: 'c', sdpMid: '0', sdpMLineIndex: 0 } }).success);
  assert.ok(!VoiceClientMessageSchema.safeParse({ t: 'signal', to: 'p2', signal: { kind: 'offer', sdp: 'x'.repeat(30_000) } }).success, 'predugačak SDP');
  assert.ok(!VoiceClientMessageSchema.safeParse({ t: 'signal', to: '', signal: { kind: 'answer', sdp: 'v=0' } }).success);
  assert.ok(VoiceHostMessageSchema.safeParse({ t: 'state', iceServers: [{ urls: 'stun:stun.l.google.com:19302' }], peers: [{ playerId: 'b', on: true, muted: false }], me: { on: false, muted: false } }).success);
  assert.equal(voiceOfferer('b', 'a'), 'a');
  assert.equal(voiceOfferer('a', 'b'), 'a');
});
