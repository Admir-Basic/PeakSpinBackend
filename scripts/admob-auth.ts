import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { ADMOB_SCOPE } from '../src/admob-report';

/**
 * PLAN A14.2: jednom, na svom računaru, daje ADMOB_REFRESH_TOKEN za AdMob izvještaj.
 *
 * Prije toga (Google Cloud Console, projekat vezan za AdMob nalog):
 *   1. uključiti "AdMob API",
 *   2. OAuth consent screen (External ili Internal, dodati svoj email kao test korisnika),
 *   3. Credentials → OAuth client ID → tip "Desktop app" → client ID i secret.
 *
 * Pokretanje: ADMOB_CLIENT_ID=... ADMOB_CLIENT_SECRET=... pnpm admob:auth   (ili ih upisati u backend/.env)
 * Skripta otvori lokalni port, ispiše adresu za prijavu; poslije dozvole ispiše refresh token za .env servera.
 */

if (existsSync('.env')) process.loadEnvFile('.env');
const clientId = process.env.ADMOB_CLIENT_ID;
const clientSecret = process.env.ADMOB_CLIENT_SECRET;
if (!clientId || !clientSecret) {
  console.error('Treba ADMOB_CLIENT_ID i ADMOB_CLIENT_SECRET (OAuth klijent tipa "Desktop app").');
  process.exit(1);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const code = url.searchParams.get('code');
  const error = url.searchParams.get('error');
  if (!code && !error) return void res.writeHead(404).end();
  res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
  if (error) {
    res.end(`Greška: ${error}`);
    console.error(`Google je vratio grešku: ${error}`);
    return server.close();
  }
  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: code!, client_id: clientId, client_secret: clientSecret, redirect_uri: redirect }),
  });
  const j = (await tokenRes.json()) as { refresh_token?: string; error?: string; error_description?: string };
  if (!j.refresh_token) {
    res.end('Nije dobijen refresh token (vidi terminal).');
    console.error('Nema refresh tokena:', j.error, j.error_description ?? '');
  } else {
    res.end('Gotovo. Token je u terminalu; ovaj prozor možeš zatvoriti.');
    console.log('\nUpiši u .env servera (tajna, ne u git):\n');
    console.log(`ADMOB_REFRESH_TOKEN="${j.refresh_token}"`);
    console.log('\nI još ADMOB_PUBLISHER_ID (AdMob → Settings → Account information, oblik pub-1234567890123456), ADMOB_CLIENT_ID i ADMOB_CLIENT_SECRET.');
  }
  server.close();
});

let redirect = '';
server.listen(0, '127.0.0.1', () => {
  const port = (server.address() as { port: number }).port;
  redirect = `http://127.0.0.1:${port}`;
  const auth = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  auth.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirect, response_type: 'code', scope: ADMOB_SCOPE, access_type: 'offline', prompt: 'consent' }).toString();
  console.log('Otvori ovu adresu u pregledniku i prijavi se nalogom koji ima AdMob:\n');
  console.log(auth.toString());
  console.log('\nČekam odgovor…');
});
