import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SEASON_RULES, seasonOf } from '@peakspin/rules-schema';
import { createServer } from '../src/app';
import { testDatabase } from './db';

let server: Awaited<ReturnType<typeof createServer>>;

before(async () => {
  const { db } = await testDatabase('seasons');
  server = await createServer({ gamePort: 25741, httpPort: 25742, host: '127.0.0.1' }, { db, mailer: { sendLoginCode: async () => {} } });
});
after(async () => {
  await server.close();
  await server.db.$disconnect();
});

const mk = async (nick: string, listed: boolean | null = true) =>
  server.db.player.create({ data: { nickname: nick, nicknameKey: nick.toLowerCase(), rankListed: listed, identities: { create: { provider: 'email', subject: `${nick}@x.com` } } } });
const add = (playerId: string, score: number, at: Date, gameId = 'peaks') =>
  server.db.scoreEntry.create({ data: { playerId, gameId, score, seed: `s-${playerId}-${score}-${at.getTime()}-${Math.random()}`, createdAt: at } });

test('sezona: zbir najboljih N partija, isti bodovi = bolji je ko ih je prije skupio, prijatelji', async () => {
  const now = new Date(Date.UTC(2026, 10, 20, 12));
  const inNov = (d: number) => new Date(Date.UTC(2026, 10, d, 10));
  const [a, b, c] = [await mk('Se_A'), await mk('Se_B'), await mk('Se_C')];
  const best = 1000 + (DEFAULT_SEASON_RULES.countBest - 1) * 100;
  // A: 12 partija po 100 + jedna od 1000 → najboljih N = 1000 + (N − 1) × 100
  for (let i = 0; i < 12; i++) await add(a.id, 100, inNov(1 + i));
  await add(a.id, 1000, inNov(15));
  // B: jedna sretna partija sa istim zbirom, ranije od A → bolje mjesto
  await add(b.id, best, inNov(3));
  // C: oktobar (ne broji se) i Spin Yamb (druga igra)
  await add(c.id, 5000, new Date(Date.UTC(2026, 9, 31, 23)));
  await add(c.id, 5000, inNov(4), 'spinyamb');

  const s = await server.seasons.board({ gameId: 'peaks', ids: null, me: a.id, now });
  assert.equal(s.season.id, '2026-11');
  assert.equal(s.countBest, DEFAULT_SEASON_RULES.countBest);
  const rows = s.rows.filter((r) => r.name.startsWith('Se_'));
  assert.deepEqual(rows.map((r) => [r.name, r.points, r.games, r.rank]), [['Se_B', best, 1, 1], ['Se_A', best, 13, 2]]);
  assert.equal(s.me?.points, best);

  // 0 bodova: nema mjesta (ni nagrade)
  const zero = await mk('Se_Zero');
  await add(zero.id, 0, inNov(5));
  const z = await server.seasons.board({ gameId: 'peaks', ids: null, me: zero.id, now });
  assert.equal(z.me, null);
  assert.ok(!z.rows.some((r) => r.name === 'Se_Zero'));

  const friends = await server.seasons.board({ gameId: 'peaks', ids: [b.id], me: b.id, now });
  assert.deepEqual(friends.rows.map((r) => r.name), ['Se_B']);
  const none = await server.seasons.board({ gameId: 'peaks', ids: [], me: null, now });
  assert.deepEqual(none.rows, []);
});

test('sezona: nagrade jednom kad sezona završi; mjesta samo za registrovane igrače sa liste', async () => {
  const dec = (d: number) => new Date(Date.UTC(2026, 11, d, 10));
  const [p1, p2, p3] = [await mk('Dec_1'), await mk('Dec_2'), await mk('Dec_3')];
  for (let i = 0; i < 3; i++) await add(p1.id, 500, dec(1 + i));
  for (let i = 0; i < 3; i++) await add(p2.id, 300, dec(1 + i));
  await add(p3.id, 9000, dec(5)); // ne želi na listu: ne dobija nagradu i ne zauzima mjesto
  await server.db.player.update({ where: { id: p3.id }, data: { rankListed: false } });
  const g = await server.db.player.create({ data: { rankListed: true } }); // gost: na listi, ali bez nagrade
  await add(g.id, 8000, dec(6));

  const coins = async (id: string) => (await server.db.player.findUniqueOrThrow({ where: { id } })).coins;
  const before1 = await coins(p1.id);
  const before2 = await coins(p2.id);

  // u toku decembra: nema obračuna
  await server.seasons.settle(seasonOf(new Date(Date.UTC(2026, 11, 20))), new Date(Date.UTC(2026, 11, 20)));
  assert.equal(await coins(p1.id), before1);

  // januar: prvi zahtjev obračuna decembar
  const jan = new Date(Date.UTC(2027, 0, 2));
  await server.seasons.board({ gameId: 'spinyamb', ids: null, me: null, now: jan });
  const [prize1, prize2] = [DEFAULT_SEASON_RULES.prizes[0]!, DEFAULT_SEASON_RULES.prizes[1]!];
  assert.equal(await coins(p1.id), before1 + prize1.coins, '1. mjesto');
  assert.equal(await coins(p2.id), before2 + prize2.coins, '2. mjesto (Dec_3 nije na listi, gost nema nagradu)');
  assert.equal(await coins(p3.id), 0);
  assert.equal(await coins(g.id), 0);
  assert.deepEqual((await server.db.player.findUniqueOrThrow({ where: { id: p1.id } })).themes, ['gold'], 'temu dobije samo prvi');
  assert.deepEqual((await server.db.player.findUniqueOrThrow({ where: { id: p2.id } })).themes, []);

  // drugi put ništa
  await server.seasons.board({ gameId: 'peaks', ids: null, me: null, now: new Date(Date.UTC(2027, 0, 3)) });
  assert.equal(await coins(p1.id), before1 + prize1.coins);
  assert.ok(await server.db.seasonSettlement.findUnique({ where: { id: '2026-12:peaks' } }));
});

test('sezona: HTTP ruta i admin pravila (verzije)', async () => {
  await server.listen();
  const base = 'http://127.0.0.1:25742';
  const r = await fetch(`${base}/season?game=peaks`).then((x) => x.json());
  assert.equal(r.season.id, seasonOf().id);
  assert.equal((await fetch(`${base}/season?game=peaks&scope=friends`)).status, 401);
  assert.equal((await fetch(`${base}/season?game=peaks&season=2099-01`)).status, 400);

  const put = (body: unknown) => fetch(`${base}/admin/seasons`, { method: 'PUT', headers: { 'content-type': 'application/json', 'x-admin-token': 'dev-admin' }, body: JSON.stringify(body) });
  assert.equal((await put({ ...DEFAULT_SEASON_RULES, countBest: 0 })).status, 422);
  const ok = await put({ ...DEFAULT_SEASON_RULES, countBest: 7 }).then((x) => x.json());
  assert.equal(ok.version, 1);
  assert.equal(server.seasons.current.countBest, 7);
});

test('sezona: mjesto može dati temu (PLAN A12), jednom, i igrač koji je ima ne dobija ništa više', async () => {
  const prizes = [{ upToRank: 1, coins: 100, xp: 0, theme: 'ice' as const }, { upToRank: 2, coins: 50, xp: 0 }];
  assert.equal((await server.seasons.update({ ...DEFAULT_SEASON_RULES, prizes })).ok, true);
  const mar = (d: number) => new Date(Date.UTC(2027, 2, d, 10));
  const [w, r, o] = [await mk('Mar_1'), await mk('Mar_2'), await mk('Mar_3')];
  await server.db.player.update({ where: { id: o.id }, data: { themes: ['ice'] } });
  for (let i = 0; i < 3; i++) await add(w.id, 900, mar(1 + i), 'freecell');
  for (let i = 0; i < 3; i++) await add(r.id, 500, mar(1 + i), 'freecell');
  // isti rezultat u Kockicama: o je 1. i tamo, ali temu već ima
  for (let i = 0; i < 3; i++) await add(o.id, 900, mar(1 + i), 'kockice');
  await server.seasons.settle(seasonOf(mar(15)), new Date(Date.UTC(2027, 3, 2)));
  const p = async (id: string) => server.db.player.findUniqueOrThrow({ where: { id } });
  assert.deepEqual((await p(w.id)).themes, ['ice'], '1. mjesto dobije temu');
  assert.deepEqual((await p(r.id)).themes, [], '2. mjesto bez teme');
  assert.deepEqual((await p(o.id)).themes, ['ice'], 'nema duple teme');
  const ledger = await server.db.rewardLedger.findFirstOrThrow({ where: { playerId: w.id, source: 'season-prize' } });
  assert.match(ledger.reason, /theme:ice/);
  // drugi obračun ništa ne mijenja
  await server.seasons.settle(seasonOf(mar(15)), new Date(Date.UTC(2027, 3, 3)));
  assert.deepEqual((await p(w.id)).themes, ['ice']);
  await server.seasons.update(DEFAULT_SEASON_RULES);
});

test('rang lista: ko nije na listi vidi mjesto koje bi imao; izbor preko /me/rank-listed', async () => {
  const at = new Date();
  const [x, y] = [await mk('Rl_X'), await mk('Rl_Y', null)];
  await add(x.id, 700, at, 'hexa');
  await add(y.id, 900, at, 'hexa');
  const base = 'http://127.0.0.1:25742';
  const token = await server.tokens.signAccess({ sub: y.id, gn: y.guestNumber, reg: true, nick: 'Rl_Y' });
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const get = () => fetch(`${base}/season?game=hexa`, { headers }).then((r) => r.json());
  let s = await get();
  assert.deepEqual(s.rows.map((r: any) => r.name), ['Rl_X']);
  assert.deepEqual([s.me.rank, s.me.points, s.listed, s.registered], [1, 900, null, true]);
  assert.equal((await fetch(`${base}/me/rank-listed`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"listed":true}' })).status, 401);
  await fetch(`${base}/me/rank-listed`, { method: 'POST', headers, body: JSON.stringify({ listed: true }) });
  s = await get();
  assert.deepEqual(s.rows.map((r: any) => [r.rank, r.name]), [[1, 'Rl_Y'], [2, 'Rl_X']]);
  await fetch(`${base}/me/rank-listed`, { method: 'POST', headers, body: JSON.stringify({ listed: false }) });
  s = await get();
  assert.deepEqual([s.rows.length, s.listed], [1, false]);
  // Ne ljuti se: sabiraju se sve partije, ne samo najboljih N
  for (let i = 0; i < 8; i++) await add(x.id, 10, at, 'ludo');
  assert.equal((await fetch(`${base}/season?game=ludo`).then((r) => r.json())).rows[0].points, 80);
});
