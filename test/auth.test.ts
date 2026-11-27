import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { createServer } from '../src/app';
import { jwksVerifier } from '../src/auth/idtoken';
import { testDatabase } from './db';

const HTTP = 'http://127.0.0.1:25692';
const sent: { email: string; code: string }[] = [];
let server: Awaited<ReturnType<typeof createServer>>;
let googleKey: CryptoKey;

before(async () => {
  const { db } = await testDatabase('auth');
  // lažni "Google": vlastiti ključ i JWKS, isti verifikator kao za pravi Google
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  googleKey = privateKey;
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' };
  const google = jwksVerifier({ jwks: createLocalJWKSet({ keys: [jwk] }), issuers: ['https://accounts.google.com'], audiences: ['peakspin-android'] });
  server = await createServer(
    { gamePort: 25691, httpPort: 25692, host: '127.0.0.1' },
    { db, mailer: { sendLoginCode: async (email, code) => void sent.push({ email, code }) }, verifiers: { google, apple: async () => null } },
  );
  await server.listen();
});
after(async () => {
  await server.close();
  await server.db.$disconnect();
});

const call = async (method: string, path: string, body?: unknown, token?: string) => {
  const res = await fetch(`${HTTP}${path}`, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as any };
};

const googleToken = (sub: string, email: string, aud = 'peakspin-android') =>
  new SignJWT({ email, email_verified: true })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setIssuer('https://accounts.google.com')
    .setAudience(aud)
    .setSubject(sub)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(googleKey);

test('gost: guest{broj}, /me, refresh rotira token, ponovna upotreba gasi sesije', async () => {
  const g1 = (await call('POST', '/auth/guest', { deviceName: 'Pixel' })).body;
  const g2 = (await call('POST', '/auth/guest', {})).body;
  assert.match(g1.player.name, /^guest\d+$/);
  assert.equal(g2.player.guestNumber, g1.player.guestNumber + 1, 'brojevi gostiju idu redom');
  assert.equal(g1.player.registered, false);

  const me = await call('GET', '/me', undefined, g1.accessToken);
  assert.equal(me.body.id, g1.player.id);
  assert.equal((await call('GET', '/me', undefined, 'lose')).status, 401);

  const r1 = await call('POST', '/auth/refresh', { refreshToken: g1.refreshToken });
  assert.equal(r1.status, 200);
  assert.notEqual(r1.body.refreshToken, g1.refreshToken);
  // stari token je iskorišten: ponovna upotreba = krađa → sve sesije tog igrača se gase
  assert.equal((await call('POST', '/auth/refresh', { refreshToken: g1.refreshToken })).status, 401);
  assert.equal((await call('POST', '/auth/refresh', { refreshToken: r1.body.refreshToken })).status, 401);
});

test('email: gost se registruje i zadržava id; drugi telefon ulazi u isti nalog; pogrešan kod', async () => {
  const g = (await call('POST', '/auth/guest', {})).body;
  assert.equal((await call('POST', '/auth/email/start', { email: 'Ana@Example.com' })).status, 200);
  const code = sent.at(-1)!;
  assert.equal(code.email, 'ana@example.com');

  const wrong = code.code === '000000' ? '111111' : '000000';
  assert.equal((await call('POST', '/auth/email/verify', { email: 'ana@example.com', code: wrong })).body.error, 'INVALID_CODE');

  const reg = await call('POST', '/auth/email/verify', { email: 'ana@example.com', code: code.code }, g.accessToken);
  assert.equal(reg.status, 200);
  assert.equal(reg.body.player.id, g.player.id, 'isti igrač, napredak ostaje');
  assert.equal(reg.body.player.registered, true);
  assert.deepEqual(reg.body.player.providers, ['email']);
  // kod je jednokratan
  assert.equal((await call('POST', '/auth/email/verify', { email: 'ana@example.com', code: code.code })).status, 400);

  // drugi telefon: novi gost, pa prijava istim emailom → ulazi u Anin nalog
  const other = (await call('POST', '/auth/guest', {})).body;
  await call('POST', '/auth/email/start', { email: 'ana@example.com' });
  const login = await call('POST', '/auth/email/verify', { email: 'ana@example.com', code: sent.at(-1)!.code }, other.accessToken);
  assert.equal(login.body.player.id, g.player.id);
  assert.equal(login.body.switchedAccount, true);
});

test('email: limit kodova i pokušaja', async () => {
  for (let i = 0; i < 3; i++) assert.equal((await call('POST', '/auth/email/start', { email: 'spam@example.com' })).status, 200);
  assert.equal((await call('POST', '/auth/email/start', { email: 'spam@example.com' })).body.error, 'RATE_LIMITED');
  assert.equal((await call('POST', '/auth/email/start', { email: 'nije-email' })).status, 400);

  const last = sent.at(-1)!.code;
  const wrong = last === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) await call('POST', '/auth/email/verify', { email: 'spam@example.com', code: wrong });
  assert.equal((await call('POST', '/auth/email/verify', { email: 'spam@example.com', code: last })).body.error, 'TOO_MANY_ATTEMPTS');
});

test('Google: ispravan token registruje gosta; tuđi audience se odbija', async () => {
  const g = (await call('POST', '/auth/guest', {})).body;
  const ok = await call('POST', '/auth/google', { idToken: await googleToken('google-sub-1', 'b@gmail.com') }, g.accessToken);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.player.id, g.player.id);
  assert.deepEqual(ok.body.player.providers, ['google']);

  const bad = await call('POST', '/auth/google', { idToken: await googleToken('google-sub-2', 'c@gmail.com', 'neka-druga-app') });
  assert.equal(bad.status, 401);
  // Apple nije podešen u testu
  assert.equal((await call('POST', '/auth/apple', { idToken: 'x'.repeat(40) })).status, 401);
});

test('nadimak: samo registrovani, jedinstven bez obzira na velika slova', async () => {
  const guest = (await call('POST', '/auth/guest', {})).body;
  assert.equal((await call('PATCH', '/me', { nickname: 'Munja' }, guest.accessToken)).body.error, 'NOT_REGISTERED');

  const a = (await call('POST', '/auth/google', { idToken: await googleToken('nick-a', 'nick-a@gmail.com') })).body;
  const b = (await call('POST', '/auth/google', { idToken: await googleToken('nick-b', 'nick-b@gmail.com') })).body;
  const set = await call('PATCH', '/me', { nickname: 'Munja' }, a.accessToken);
  assert.equal(set.body.name, 'Munja');
  assert.equal((await call('PATCH', '/me', { nickname: 'munja' }, b.accessToken)).body.error, 'NICKNAME_TAKEN');
  assert.equal((await call('PATCH', '/me', { nickname: 'guest42' }, b.accessToken)).body.error, 'BAD_NICKNAME');
  assert.equal((await call('PATCH', '/me', { nickname: 'x' }, b.accessToken)).body.error, 'BAD_NICKNAME');

  // novi access token nosi nadimak (ime u online sobi)
  const refreshed = (await call('POST', '/auth/refresh', { refreshToken: a.refreshToken })).body;
  const claims = await server.tokens.verifyAccess(refreshed.accessToken);
  assert.equal(claims?.nick, 'Munja');
});
