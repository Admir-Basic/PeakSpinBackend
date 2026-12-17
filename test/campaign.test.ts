import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { ludoBotAction, playBlockFitBot, playHexaBot, playFreeCell, playKockice, playPeaks } from '@peakspin/bots';
import { LudoEngine, type LudoAction } from '@peakspin/engine-ludo';
import { LUDO_DEFAULT_RULES, LudoRulesSchema, ludoColors, ludoCampaignScore } from '@peakspin/rules-schema';
import { HEXA_DEFAULT_RULES, BLOCKFIT_DEFAULT_RULES, FREECELL_DEFAULT_RULES, KOCKICE_DEFAULT_RULES, PEAKS_DEFAULT_RULES, campaignFacts, withBoosters, campaignStars, mergeRules, type Campaign, type CampaignLevel } from '@peakspin/rules-schema';
import { createServer } from '../src/app';
import { testDatabase } from './db';

const HTTP = 'http://127.0.0.1:25702';
let server: Awaited<ReturnType<typeof createServer>>;

before(async () => {
  const { db } = await testDatabase('campaign');
  server = await createServer({ gamePort: 25701, httpPort: 25702, host: '127.0.0.1', adminToken: 'test-token' }, { db });
  await server.listen();
});
after(async () => {
  await server.close();
  await server.db.$disconnect();
});

const call = async (method: string, path: string, body?: unknown, token?: string, admin = false) => {
  const res = await fetch(`${HTTP}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(admin ? { 'x-admin-token': 'test-token' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as any };
};

test('kampanja: server odigra replay, čuva najbolji, odbija podmetnut i zastario', async () => {
  const g = (await call('POST', '/auth/guest', {})).body;
  const content = (await fetch(`${HTTP}/content`).then((r) => r.json())) as any;
  const level = content.layouts.find((l: any) => l.id === 'proto-1');
  assert.deepEqual(level.stars, [90000, 130000, 175000], 'nivoi imaju pragove zvjezdica');
  const rules = content.rules.peaks.campaign;
  assert.equal(rules.id, 'peaks-default');

  // bot odigra nivo (kao telefon) i pošalje replay
  const run = (seed: string) => playPeaks(PEAKS_DEFAULT_RULES, level, seed, { mistakeRate: 0.02 });
  const runs = ['c1', 'c2', 'c3', 'c4'].map((s) => ({ seed: s, run: run(s) })).sort((a, b) => b.run.result.score - a.run.result.score);
  const best = runs[0]!;
  const worse = runs.at(-1)!;
  const body = (r: typeof best) => ({ layoutId: 'proto-1', layoutVersion: level.version, ruleSetId: rules.id, rulesVersion: rules.version, seed: r.seed, actions: r.run.actions });

  const ok = await call('POST', '/campaign/results', body(best), g.accessToken);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.score, best.run.result.score, 'server izračunao iste bodove');
  // zvjezdice iz ciljeva nivoa u objavljenoj kampanji (mješoviti ciljevi, PLAN A8.10)
  const pl = (content.campaigns.find((c: any) => c.game === 'peaks') as Campaign).chapters[0]!.levels.find((l) => l.id === 'proto-1')!;
  assert.equal(ok.body.stars, campaignStars(pl, campaignFacts('peaks', best.run.result)));
  assert.equal(ok.body.improved, true);

  // slabiji pokušaj ne briše najbolji
  if (worse.run.result.score < best.run.result.score) {
    const w = await call('POST', '/campaign/results', body(worse), g.accessToken);
    assert.equal(w.body.improved, false);
    assert.equal(w.body.progress.bestScore, best.run.result.score);
    assert.equal(w.body.progress.attempts, 2);
  }

  // podmetnut replay (izmišljen potez)
  const forged = { ...body(best), actions: [...best.run.actions.slice(0, 3), { type: 'playTile', at: 99999, tileId: 'nema-te-karte' }] };
  assert.equal((await call('POST', '/campaign/results', forged, g.accessToken)).body.error, 'INVALID_REPLAY');
  // nedovršena partija
  assert.equal((await call('POST', '/campaign/results', { ...body(best), actions: best.run.actions.slice(0, 5) }, g.accessToken)).body.error, 'NOT_FINISHED');
  // bez naloga
  assert.equal((await call('POST', '/campaign/results', body(best))).status, 401);

  const progress = await call('GET', '/campaign/progress', undefined, g.accessToken);
  assert.deepEqual(progress.body.map((p: any) => [p.layoutId, p.bestScore]), [['proto-1', best.run.result.score]]);

  // admin izmijeni nivo → stari replay više ne važi (drugi sto)
  const { coveredBy: _c, ...t0 } = level.tiles[0];
  await call('PUT', '/admin/layouts/proto-1', { ...level, tiles: [{ ...t0 }, ...level.tiles.slice(1).map(({ coveredBy: _x, ...t }: any) => t)] }, undefined, true);
  const stale = await call('POST', '/campaign/results', body(best), g.accessToken);
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error, 'LAYOUT_CHANGED');
});

test('kampanje svih igara (PLAN A8): FreeCell fiksno dijeljenje, zvjezdice po ciljevima, nagrada za poglavlje', async () => {
  const g = (await call('POST', '/auth/guest', {})).body;
  const content = (await fetch(`${HTTP}/content`).then((r) => r.json())) as any;
  assert.deepEqual(content.campaigns.map((c: any) => c.game).sort(), ['blockfit', 'blocks', 'five', 'freecell', 'hexa', 'kockice', 'ludo', 'mahjong', 'peaks', 'spider', 'spinyamb', 'tictac']);
  // generisane kampanje (pnpm gen:campaign) su objavljene: više poglavlja, prvo isto kao ugrađeno
  assert.ok(content.campaigns.every((c: any) => c.chapters.length >= 2), 'svaka igra ima bar 2 poglavlja');
  assert.ok(content.layouts.some((l: any) => l.id.startsWith('c-')), 'rasporedi kampanja su u sadržaju');
  const fc = content.campaigns.find((c: any) => c.game === 'freecell') as Campaign;
  const rules = content.rules.freecell.campaign;
  const chapter = fc.chapters[0]!;
  const play = (level: CampaignLevel, seed = level.seed!) => playFreeCell(mergeRules(FREECELL_DEFAULT_RULES, level.rules), seed);
  const body = (level: CampaignLevel, run: ReturnType<typeof play>, seed = level.seed!) => ({ game: 'freecell', levelId: level.id, levelVersion: level.version, ruleSetId: rules.id, rulesVersion: rules.version, seed, actions: run.actions });

  // tuđe dijeljenje se odbija (nivo je slagalica sa svojim seedom)
  const first = chapter.levels[0]!;
  const other = play(first, 'neki-drugi-seed');
  assert.equal((await call('POST', '/campaign/results', body(first, other, 'neki-drugi-seed'), g.accessToken)).body.error, 'WRONG_SEED');

  let last: any;
  for (const level of chapter.levels) {
    const run = play(level);
    assert.equal(run.result.solved, true, `bot riješi ${level.id}`);
    const r = await call('POST', '/campaign/results', body(level, run), g.accessToken);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.stars, campaignStars(level, campaignFacts('freecell', run.result)), 'server izračunao iste zvjezdice');
    assert.equal(r.body.passed, true);
    last = r.body;
  }
  assert.equal(last.chapterCompleted, 'mirna-luka');
  assert.ok(last.completed.some((x: any) => x.id === 'a-chapter1'), 'dostignuće „Prvo poglavlje“ (PLAN A8 misije)');
  assert.ok(last.granted.reasons.includes('chapter'));
  // ista nagrada za poglavlje drugi put ne dolazi
  const lastLevel = chapter.levels.at(-1)!;
  const again = await call('POST', '/campaign/results', body(lastLevel, play(lastLevel)), g.accessToken);
  assert.equal(again.body.chapterCompleted, null);

  const mine = await call('GET', '/campaign/progress?game=freecell', undefined, g.accessToken);
  assert.equal(mine.body.length, chapter.levels.length);
  assert.ok(mine.body.every((p: any) => p.game === 'freecell' && p.won === true && p.cleared === true));
  assert.equal((await call('GET', '/campaign/progress', undefined, g.accessToken)).body.length, 0, 'stara aplikacija vidi samo Peaks i Mahjong');

  // model od 2026-12-01: izgubljena partija nije prelazak; pobjeda ostaje i kad kasnija partija izgubi
  const g2 = (await call('POST', '/auth/guest', {})).body;
  const win1 = play(first);
  const cut = win1.actions.slice(0, 4);
  const lost = [...cut, { type: 'forfeit', at: (cut.at(-1) as { at: number }).at + 500 }];
  const lr = await call('POST', '/campaign/results', { ...body(first, win1), actions: lost }, g2.accessToken);
  assert.equal(lr.status, 200, JSON.stringify(lr.body));
  assert.equal(lr.body.passed, false);
  assert.equal(lr.body.progress.won, false);
  const wr = await call('POST', '/campaign/results', body(first, win1), g2.accessToken);
  assert.equal(wr.body.passed, true);
  assert.equal(wr.body.progress.won, true);
  const lr2 = await call('POST', '/campaign/results', { ...body(first, win1), actions: lost }, g2.accessToken);
  assert.equal(lr2.body.passed, false);
  assert.equal(lr2.body.progress.won, true, 'pobjeda se ne gubi');

  // Kockice: seed je nov u svakom pokušaju, nivo mijenja cilj
  const ko = content.campaigns.find((c: any) => c.game === 'kockice') as Campaign;
  const kl = ko.chapters[0]!.levels[0]!;
  const krun = playKockice(mergeRules(KOCKICE_DEFAULT_RULES, kl.rules), 'telefon-1');
  const kr = await call('POST', '/campaign/results', { game: 'kockice', levelId: kl.id, levelVersion: kl.version, ruleSetId: content.rules.kockice.campaign.id, rulesVersion: content.rules.kockice.campaign.version, seed: 'telefon-1', actions: krun.actions }, g.accessToken);
  assert.equal(kr.status, 200);
  assert.equal(kr.body.stars, campaignStars(kl, campaignFacts('kockice', krun.result)));
});

test('Slagalica (PLAN A17 faza 5): server odigra nivo sa ciljem i boosterom, zvjezdice iste, ↶ skinut iz novčanika', async () => {
  const g = (await call('POST', '/auth/guest', {})).body;
  const content = (await fetch(`${HTTP}/content`).then((r) => r.json())) as any;
  const bf = content.campaigns.find((c: any) => c.game === 'blockfit') as Campaign;
  assert.equal(bf.chapters.length, 7);
  const level = bf.chapters[0]!.levels[0]!;
  const base = content.rules.blockfit.campaign;
  const rules = withBoosters(mergeRules({ ...BLOCKFIT_DEFAULT_RULES, ...base.rules }, level.rules), 'campaign');
  assert.ok(rules.target.lines > 0 && rules.limits.pieces > 0, 'prvi nivo: cilj linija i ograničenje komada');
  // seed sa pobjedom bota (nivo uzima nov seed u svakom pokušaju)
  let seed = '';
  let run: ReturnType<typeof playBlockFitBot> | null = null;
  for (let i = 1; i <= 30 && !run?.result?.targetReached; i++) run = playBlockFitBot(rules, (seed = `bf-test-${i}`));
  assert.ok(run?.result?.targetReached, 'bot pređe prvi nivo');
  // ↶ odmah poslije prvog komada, pa isti potez ponovo: ista partija, jedan booster u replayu
  const i = run!.actions.findIndex((a) => a.type === 'place');
  const place = run!.actions[i]!;
  const actions = [...run!.actions.slice(0, i + 1), { type: 'useBooster', at: place.at, booster: 'undo' }, place, ...run!.actions.slice(i + 1)];
  const me0 = (await call('GET', '/me', undefined, g.accessToken)).body;
  const r = await call('POST', '/campaign/results', { game: 'blockfit', levelId: level.id, levelVersion: level.version, ruleSetId: base.id, rulesVersion: base.version, seed, actions }, g.accessToken);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.passed, true);
  assert.equal(r.body.stars, campaignStars(level, campaignFacts('blockfit', run!.result!)), 'server izračunao iste zvjezdice');
  const me1 = (await call('GET', '/me', undefined, g.accessToken)).body;
  assert.equal(me1.wallet.boosters.undo, me0.wallet.boosters.undo - 1);
  assert.equal(me1.wallet.boosters.hammer, me0.wallet.boosters.hammer);
});

test('Saće, Med za košnicu (PLAN A18.2): server odigra nivo sa ciljem, zvjezdice iste', async () => {
  const g = (await call('POST', '/auth/guest', {})).body;
  const content = (await fetch(`${HTTP}/content`).then((r) => r.json())) as any;
  const hx = content.campaigns.find((c: any) => c.game === 'hexa') as Campaign;
  assert.ok(hx.chapters.length >= 1);
  const level = hx.chapters[0]!.levels[0]!;
  const base = content.rules.hexa.campaign;
  const rules = withBoosters(mergeRules({ ...HEXA_DEFAULT_RULES, ...base.rules }, level.rules), 'campaign');
  assert.ok(rules.target.lines > 0 && rules.limits.pieces > 0, 'prvi nivo: cilj redova i ograničenje komada');
  let seed = '';
  let run: ReturnType<typeof playHexaBot> | null = null;
  for (let i = 1; i <= 30 && !run?.result?.targetReached; i++) run = playHexaBot(rules, (seed = `hx-test-${i}`));
  assert.ok(run?.result?.targetReached, 'bot pređe prvi nivo');
  const r = await call('POST', '/campaign/results', { game: 'hexa', levelId: level.id, levelVersion: level.version, ruleSetId: base.id, rulesVersion: base.version, seed, actions: run!.actions }, g.accessToken);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.passed, true);
  assert.equal(r.body.stars, campaignStars(level, campaignFacts('hexa', run!.result!)), 'server izračunao iste zvjezdice');
});

test('Ne ljuti se, Planinska staza (PLAN A16.8 faza 6): server ponovi partiju sa botovima nivoa, zvjezdice iste, lažan bot odbijen', async () => {
  const g = (await call('POST', '/auth/guest', {})).body;
  const content = (await fetch(`${HTTP}/content`).then((r) => r.json())) as any;
  const ld = content.campaigns.find((c: any) => c.game === 'ludo') as Campaign;
  assert.equal(ld.chapters.length, 7);
  const base = content.rules.ludo.campaign;
  const rulesOf = (level: CampaignLevel) => LudoRulesSchema.parse(mergeRules({ ...LUDO_DEFAULT_RULES, ...base.rules }, level.rules));
  /** igrač (mjesto 0) kao težak bot, botovi nivoa sa seedom `${seed}/bot` (kao telefon) */
  const play = (level: CampaignLevel, seed: string, botLevel?: 'easy' | 'medium' | 'hard') => {
    const rules = rulesOf(level);
    let s = LudoEngine.createGame({ rules, seed, setup: { colors: ludoColors(rules.opponents.count + 1) } });
    const actions: LudoAction[] = [{ type: 'start', at: 0 }];
    s = (LudoEngine.applyAction(s, actions[0]!) as { state: typeof s }).state;
    for (let at = 0; s.status === 'playing'; ) {
      at += 600;
      const a = s.current === 0 ? ludoBotAction(s, 'hard', at, 'me') : ludoBotAction(s, botLevel ?? rules.opponents.level, at, `${seed}/bot`);
      const r = LudoEngine.applyAction(s, a);
      assert.ok(r.ok, JSON.stringify(a));
      s = r.state;
      actions.push(a);
    }
    return { actions, result: LudoEngine.getResult(s)!, rules };
  };
  const body = (level: CampaignLevel, seed: string, actions: LudoAction[]) => ({ game: 'ludo', levelId: level.id, levelVersion: level.version, ruleSetId: base.id, rulesVersion: base.version, seed, actions });

  const first = ld.chapters[0]!.levels[0]!;
  assert.equal(rulesOf(first).board.shape, 'trail');
  // seed sa pobjedom (nivo uzima nov seed u svakom pokušaju)
  let seed = '';
  let run: ReturnType<typeof play> | null = null;
  for (let i = 1; i <= 20 && run?.result.places[0] !== 1; i++) run = play(first, (seed = `ld-test-${i}`));
  assert.equal(run!.result.places[0], 1, 'bot pobijedi prvi nivo');
  const r = await call('POST', '/campaign/results', body(first, seed, run!.actions), g.accessToken);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.passed, true);
  assert.equal(r.body.stars, campaignStars(first, campaignFacts('ludo', run!.result)), 'server izračunao iste zvjezdice');
  assert.equal(r.body.progress.bestScore, ludoCampaignScore(run!.result));

  // boss nivo drugog poglavlja: lavina u pravilima, partija se provjeri do kraja
  const boss = ld.chapters[1]!.levels.at(-1)!;
  assert.equal(boss.boss, true);
  assert.ok(rulesOf(boss).trail.avalanche.every > 0);
  const br = play(boss, 'ld-boss-1');
  const b = await call('POST', '/campaign/results', body(boss, 'ld-boss-1', br.actions), g.accessToken);
  assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.equal(b.body.passed, br.result.places[0] === 1);

  // telefon igra protiv lakših botova nego što nivo kaže: potezi se ne slažu
  // (na stazi sa malo figura lak i srednji bot često igraju isto, pa se traži seed na kojem se razlikuju)
  const lvl = ld.chapters.flatMap((ch) => ch.levels).find((l) => rulesOf(l).opponents.level !== 'easy' && rulesOf(l).pieces.count >= 3)!;
  let lieSeed = '';
  let lie: ReturnType<typeof play> | null = null;
  for (let i = 1; i <= 20; i++) {
    lieSeed = `ld-lie-${i}`;
    lie = play(lvl, lieSeed, 'easy');
    if (JSON.stringify(lie.actions) !== JSON.stringify(play(lvl, lieSeed).actions)) break;
  }
  const lr = await call('POST', '/campaign/results', body(lvl, lieSeed, lie!.actions), g.accessToken);
  assert.equal(lr.status, 422, JSON.stringify(lr.body));
});

test('admin kampanje: provjera pravila nivoa, nacrt → objava, novo poglavlje u /content', async () => {
  const cur = (await call('GET', '/admin/campaigns/freecell-luka', undefined, undefined, true)).body.current;
  const c = cur.campaign as Campaign;
  const bad = structuredClone(c);
  bad.chapters[0]!.levels[0]!.rules = { deal: { cells: 99 } };
  const r1 = await call('PUT', '/admin/campaigns/freecell-luka', bad, undefined, true);
  assert.equal(r1.status, 422);

  const next = structuredClone(c);
  next.chapters.push({ id: 'test-pogl', name: { bs: 'Test', en: 'Test' }, starsToUnlock: 15, levels: [{ id: 'fc-test-1', version: 1, name: { bs: 'Test 1', en: 'Test 1' }, seed: 'campaign-fc-test-1', rules: { deal: { cells: 3 } }, goals: [{ metric: 'solved', op: 'gte', value: 1 }] }], reward: { coins: 0, xp: 0, hints: 0 } });
  const draft = await call('PUT', '/admin/campaigns/freecell-luka', next, undefined, true);
  assert.equal(draft.status, 200, JSON.stringify(draft.body));
  assert.equal(draft.body.status, 'draft');
  assert.equal(draft.body.version, cur.version + 1);
  // nacrt se ne vidi u aplikaciji dok se ne objavi
  let content = (await fetch(`${HTTP}/content`).then((r) => r.json())) as any;
  const before = c.chapters.map((ch) => ch.id);
  assert.deepEqual(content.campaigns.find((x: any) => x.game === 'freecell').chapters.map((ch: any) => ch.id), before);
  assert.equal((await call('POST', '/admin/campaigns/freecell-luka/publish', {}, undefined, true)).status, 200);
  content = (await fetch(`${HTTP}/content`).then((r) => r.json())) as any;
  const pub = content.campaigns.find((x: any) => x.game === 'freecell');
  assert.deepEqual(pub.chapters.map((ch: any) => ch.id), [...before, 'test-pogl']);
  const list = (await call('GET', '/admin/campaigns', undefined, undefined, true)).body;
  assert.equal(list.find((x: any) => x.id === 'freecell-luka').levels, c.chapters.reduce((n, ch) => n + ch.levels.length, 0) + 1);
});

test('pomoć je potrošna (PLAN A8.6): početnih 5, troši se uz rezultat (jednom), ne ide ispod 0; 3★ i poglavlje je daju', async () => {
  const g = (await call('POST', '/auth/guest', {})).body;
  const me = async () => (await call('GET', '/me', undefined, g.accessToken)).body.wallet.hints as number;
  assert.equal(await me(), 5, 'novi igrač dobije hintsStart');
  const content = (await fetch(`${HTTP}/content`).then((r) => r.json())) as any;
  const fc = content.campaigns.find((c: any) => c.game === 'freecell') as Campaign;
  const rules = content.rules.freecell.campaign;
  const level = fc.chapters[0]!.levels[0]!;
  const run = playFreeCell(mergeRules(FREECELL_DEFAULT_RULES, level.rules), level.seed!);
  const body = { game: 'freecell', levelId: level.id, levelVersion: level.version, ruleSetId: rules.id, rulesVersion: rules.version, seed: level.seed, actions: run.actions, hintsUsed: 2 };
  const r = await call('POST', '/campaign/results', body, g.accessToken);
  assert.equal(r.status, 200);
  const won = r.body.granted.hints as number; // 3★ (ako ih je bot dobio)
  assert.equal(r.body.wallet.hints, 5 - 2 + won);
  // isti rezultat poslan ponovo: ne troši opet
  const again = await call('POST', '/campaign/results', body, g.accessToken);
  assert.equal(again.status, 200);
  assert.equal(await me(), 5 - 2 + won);
  // više nego što ima: samo do 0 (solo partija bez karte)
  const solo = playFreeCell(FREECELL_DEFAULT_RULES, 'pomoc-solo');
  const s = await call('POST', '/solo/results', { gameId: 'freecell', ruleSetId: 'builtin', rulesVersion: 0, seed: 'pomoc-solo', actions: solo.actions, hintsUsed: 20 }, g.accessToken);
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal(s.body.wallet.hints, 0);
  assert.equal(await me(), 0);
});

test('proba teme (PLAN A12.3): završeno poglavlje sa temom daje probu 24 h, jednom; istekla proba vrati osnovnu temu', async () => {
  // admin doda poglavlje u Ledenoj temi sa jednim nivoom
  const cur = (await call('GET', '/admin/campaigns/freecell-luka', undefined, undefined, true)).body.current;
  const next = structuredClone(cur.campaign as Campaign);
  next.chapters.push({ id: 'ledeno-pogl', name: { bs: 'Led', en: 'Ice' }, starsToUnlock: 0, theme: 'ice', levels: [{ id: 'fc-led-1', version: 1, name: { bs: 'Led 1', en: 'Ice 1' }, seed: 'campaign-fc-led-1', goals: [{ metric: 'solved', op: 'gte', value: 1 }, { metric: 'solved', op: 'gte', value: 2 }] }], reward: { coins: 0, xp: 0, hints: 0 } });
  assert.equal((await call('PUT', '/admin/campaigns/freecell-luka', next, undefined, true)).status, 200);
  assert.equal((await call('POST', '/admin/campaigns/freecell-luka/publish', {}, undefined, true)).status, 200);
  const content = (await fetch(`${HTTP}/content`).then((r) => r.json())) as any;
  const level = (content.campaigns.find((c: any) => c.game === 'freecell') as Campaign).chapters.at(-1)!.levels[0]!;
  const rules = content.rules.freecell.campaign;
  const run = playFreeCell(mergeRules(FREECELL_DEFAULT_RULES, level.rules), level.seed!);
  assert.equal(run.result.solved, true);
  const body = { game: 'freecell', levelId: level.id, levelVersion: level.version, ruleSetId: rules.id, rulesVersion: rules.version, seed: level.seed, actions: run.actions };

  const g = (await call('POST', '/auth/guest', {})).body;
  // bez probe tema se ne može izabrati
  assert.equal((await call('POST', '/me/theme', { theme: 'ice' }, g.accessToken)).body.error, 'NOT_OWNED');
  const r = await call('POST', '/campaign/results', body, g.accessToken);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.themeTrial, { theme: 'ice', ms: 24 * 3_600_000 });
  assert.ok(r.body.wallet.themeTrialMs.ice > 23.9 * 3_600_000, 'novčanik nosi preostalo vrijeme probe');
  assert.equal(r.body.wallet.theme, 'classic', 'proba ne mijenja izabranu temu sama');
  const set = await call('POST', '/me/theme', { theme: 'ice' }, g.accessToken);
  assert.equal(set.status, 200);
  assert.equal(set.body.wallet.theme, 'ice');
  assert.deepEqual(set.body.wallet.themes, [], 'proba nije kupovina');
  // isto poglavlje (ili ista tema drugdje) ne daje probu drugi put
  assert.equal((await call('POST', '/campaign/results', body, g.accessToken)).body.themeTrial, null);

  // proba istekla: izabrana tema se crta kao osnovna, ne može se ponovo izabrati, ostaje upisana kao iskorištena
  await server.db.player.update({ where: { id: g.player.id }, data: { themeTrials: { ice: Date.now() - 1000 } } });
  const me = (await call('GET', '/me', undefined, g.accessToken)).body.wallet;
  assert.equal(me.theme, 'classic');
  assert.equal(me.themeTrialMs.ice, 0);
  assert.equal((await call('POST', '/me/theme', { theme: 'ice' }, g.accessToken)).body.error, 'NOT_OWNED');

  // igrač koji temu već ima ne dobije probu
  const g2 = (await call('POST', '/auth/guest', {})).body;
  await server.db.player.update({ where: { id: g2.player.id }, data: { themes: ['ice'] } });
  assert.equal((await call('POST', '/campaign/results', body, g2.accessToken)).body.themeTrial, null);
});

test('poglavlje daje temu (PLAN A12): završeno poglavlje sa reward.theme upiše temu zauvijek, jednom', async () => {
  const cur = (await call('GET', '/admin/campaigns/freecell-luka', undefined, undefined, true)).body.current;
  const next = structuredClone(cur.campaign as Campaign);
  next.chapters.push({ id: 'finale-pogl', name: { bs: 'Finale', en: 'Finale' }, starsToUnlock: 0, levels: [{ id: 'fc-fin-1', version: 1, name: { bs: 'F 1', en: 'F 1' }, seed: 'campaign-fc-fin-1', goals: [{ metric: 'solved', op: 'gte', value: 1 }] }], reward: { coins: 50, xp: 0, hints: 0, theme: 'ice' } });
  assert.equal((await call('PUT', '/admin/campaigns/freecell-luka', next, undefined, true)).status, 200);
  assert.equal((await call('POST', '/admin/campaigns/freecell-luka/publish', {}, undefined, true)).status, 200);
  const content = (await fetch(`${HTTP}/content`).then((r) => r.json())) as any;
  const chapter = (content.campaigns.find((c: any) => c.game === 'freecell') as Campaign).chapters.at(-1)!;
  assert.equal(chapter.reward.theme, 'ice', '/content šalje temu nagrade');
  const level = chapter.levels[0]!;
  const rules = content.rules.freecell.campaign;
  const run = playFreeCell(mergeRules(FREECELL_DEFAULT_RULES, level.rules), level.seed!);
  const body = { game: 'freecell', levelId: level.id, levelVersion: level.version, ruleSetId: rules.id, rulesVersion: rules.version, seed: level.seed, actions: run.actions };

  const g = (await call('POST', '/auth/guest', {})).body;
  const r = await call('POST', '/campaign/results', body, g.accessToken);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.chapterCompleted, 'finale-pogl');
  assert.deepEqual(r.body.granted.themes, ['ice']);
  assert.deepEqual(r.body.wallet.themes, ['ice']);
  assert.equal(r.body.themeTrial, null, 'osvojena tema ne treba probu');
  // ponovo: ništa novo
  const again = await call('POST', '/campaign/results', body, g.accessToken);
  assert.equal(again.body.granted.themes, undefined);
  assert.deepEqual(again.body.wallet.themes, ['ice']);
});
