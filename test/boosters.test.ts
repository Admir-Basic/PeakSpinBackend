import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { playFreeCell } from '@peakspin/bots';
import { DEFAULT_REWARD_RULES as R, FREECELL_DEFAULT_RULES, FreeCellRulesSchema, withBoosters } from '@peakspin/rules-schema';
import { createServer } from '../src/app';
import { testDatabase } from './db';

const HTTP = 'http://127.0.0.1:25982';
let server: Awaited<ReturnType<typeof createServer>>;

before(async () => {
  const { db } = await testDatabase('boosters');
  server = await createServer({ gamePort: 25981, httpPort: 25982, host: '127.0.0.1', adminToken: 'test-token' }, { db });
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
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
};

/** Botova partija sa jednim boosterom +vrijeme odmah poslije starta. */
const withTimeBooster = (actions: { type: string; at: number }[]) => [actions[0]!, { type: 'useBooster', at: actions[1]?.at ?? 0, booster: 'addTime' }, ...actions.slice(1)];

test('boosteri (A10): početni, potrošnja iz replaya, bez rang liste, prodavnica, izazov dana ih nema', async () => {
  const g = (await call('POST', '/auth/guest', {})).body;
  const token = g.accessToken as string;
  const me = (await call('GET', '/me', undefined, token)).body;
  const start = R.boostersStart;
  assert.deepEqual(me.wallet.boosters, { addTime: start, undo: start, wildToPile: start, hammer: start, shuffle: start });

  // brza igra sa boosterom: server ga izbroji u replayu i skine, partija ne ide na rang listu
  const st = (await call('POST', '/solo/start', { gameId: 'freecell' }, token)).body;
  const run = playFreeCell(withBoosters(FREECELL_DEFAULT_RULES), st.seed);
  const res = await call('POST', '/solo/results', { token: st.token, gameId: 'freecell', ruleSetId: 'builtin', rulesVersion: 0, seed: st.seed, actions: withTimeBooster(run.actions) }, token);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.leaderboard, false);
  assert.equal(res.body.wallet.boosters.addTime, start - 1);
  assert.equal(await server.db.scoreEntry.count({ where: { seed: st.seed } }), 0);
  // isti rezultat ponovo: ne troši dvaput
  const again = await call('POST', '/solo/results', { token: st.token, gameId: 'freecell', ruleSetId: 'builtin', rulesVersion: 0, seed: st.seed, actions: withTimeBooster(run.actions) }, token);
  assert.equal(again.body.wallet.boosters.addTime, start - 1);

  // prodavnica za coinse: 3 × ⏱
  await server.db.player.update({ where: { id: me.player?.id ?? me.id }, data: { coins: 1000 } });
  const buy = await call('POST', '/shop/buy', { item: 'boostTime', requestId: 'req-boost-1' }, token);
  assert.equal(buy.status, 200, JSON.stringify(buy.body));
  assert.equal(buy.body.wallet.boosters.addTime, start - 1 + 3);
  assert.equal(buy.body.wallet.coins, 1000 - R.economy.shop.boostTime.coins);

  // izazov dana: pravila brze igre, ali booster je odbijena akcija
  const d = (await call('POST', '/daily/start', { board: 'freecell' }, token)).body;
  const daily = playFreeCell(FreeCellRulesSchema.parse(d.ruleSet.rules), d.seed);
  const dr = await call('POST', '/daily/results', { token: d.token, actions: withTimeBooster(daily.actions) }, token);
  assert.equal(dr.status, 422, JSON.stringify(dr.body));
});

test('teme (A12): izbor samo besplatne ili kupljene, kupovina za coinse jednom', async () => {
  const g = (await call('POST', '/auth/guest', {})).body;
  const token = g.accessToken as string;
  const me = (await call('GET', '/me', undefined, token)).body;
  assert.equal(me.wallet.theme, 'classic');
  assert.deepEqual(me.wallet.themes, []);
  assert.equal((await call('POST', '/me/theme', { theme: 'ice' }, token)).body.error, 'NOT_OWNED');
  assert.equal((await call('POST', '/shop/theme', { theme: 'ice', requestId: 'req-theme-1' }, token)).body.error, 'NOT_ENOUGH_COINS');
  await server.db.player.update({ where: { id: me.player?.id ?? me.id }, data: { coins: 5000 } });
  const buy = await call('POST', '/shop/theme', { theme: 'ice', requestId: 'req-theme-2' }, token);
  assert.equal(buy.status, 200, JSON.stringify(buy.body));
  assert.deepEqual(buy.body.wallet.themes, ['ice']);
  assert.equal(buy.body.wallet.theme, 'ice');
  assert.equal(buy.body.wallet.coins, 5000 - R.economy.themes.ice);
  assert.equal((await call('POST', '/shop/theme', { theme: 'ice', requestId: 'req-theme-3' }, token)).body.error, 'ALREADY_OWNED');
  assert.equal((await call('POST', '/me/theme', { theme: 'classic' }, token)).body.wallet.theme, 'classic');
  assert.equal((await call('POST', '/me/theme', { theme: 'ice' }, token)).body.wallet.theme, 'ice');
});
