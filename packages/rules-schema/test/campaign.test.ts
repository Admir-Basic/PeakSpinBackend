import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  BLOCKFIT_DEFAULT_RULES,
  BlockFitRulesSchema,
  BLOCKS_DEFAULT_RULES,
  BlocksRulesSchema,
  CampaignSchema,
  FREECELL_DEFAULT_RULES,
  FreeCellRulesSchema,
  KOCKICE_DEFAULT_RULES,
  KockiceRulesSchema,
  PeaksLayoutSchema,
  SPIDER_DEFAULT_RULES,
  SPINYAMB_DEFAULT_RULES,
  STARTER_CAMPAIGNS,
  SpiderRulesSchema,
  SpinYambRulesSchema,
  campaignFacts,
  campaignFromLayouts,
  campaignLevelUnlocked,
  campaignLevelPassed,
  campaignGoalsMask,
  campaignStars,
  campaignWon,
  goalText,
  goalTwist,
  campaignTotalStars,
  bossText,
  campaignBoss,
  DEFAULT_WIN,
  chapterUnlocked,
  mergeRules,
  LUDO_DEFAULT_RULES,
  LudoRulesSchema,
  HEXA_DEFAULT_RULES,
  HexaRulesSchema,
  FIVE_DEFAULT_RULES,
  FiveRulesSchema,
  TICTAC_DEFAULT_RULES,
  TictacRulesSchema,
  type Campaign,
  type CampaignProgressMap,
} from '../src/index';

test('kampanje: ugrađene prolaze šemu, a pravila svakog nivoa prolaze šemu igre', () => {
  const base = { freecell: [FREECELL_DEFAULT_RULES, FreeCellRulesSchema], spider: [SPIDER_DEFAULT_RULES, SpiderRulesSchema], kockice: [KOCKICE_DEFAULT_RULES, KockiceRulesSchema], spinyamb: [SPINYAMB_DEFAULT_RULES, SpinYambRulesSchema], blocks: [BLOCKS_DEFAULT_RULES, BlocksRulesSchema], blockfit: [BLOCKFIT_DEFAULT_RULES, BlockFitRulesSchema], ludo: [LUDO_DEFAULT_RULES, LudoRulesSchema], hexa: [HEXA_DEFAULT_RULES, HexaRulesSchema], five: [FIVE_DEFAULT_RULES, FiveRulesSchema], tictac: [TICTAC_DEFAULT_RULES, TictacRulesSchema] } as const;
  for (const [game, c] of Object.entries(STARTER_CAMPAIGNS)) {
    const p = CampaignSchema.safeParse(c);
    assert.ok(p.success, `${game}: ${JSON.stringify(!p.success && p.error.issues)}`);
    const [rules, schema] = base[game as keyof typeof base];
    for (const l of c.chapters.flatMap((ch) => ch.levels)) {
      const r = (schema as { safeParse: (x: unknown) => { success: boolean } }).safeParse(mergeRules(rules, l.rules));
      assert.ok(r.success, `${game}/${l.id}: pravila nisu ispravna`);
    }
  }
});

test('kampanje: šema odbija tuđu mjeru, ponovljen nivo i FreeCell bez seeda', () => {
  const c = structuredClone(STARTER_CAMPAIGNS.freecell) as Campaign;
  c.chapters[0]!.levels[0]!.goals[0] = { metric: 'goalsReached', op: 'gte', value: 1 };
  c.chapters[0]!.levels[1]!.id = c.chapters[0]!.levels[2]!.id;
  delete c.chapters[0]!.levels[3]!.seed;
  const p = CampaignSchema.safeParse(c);
  assert.equal(p.success, false);
  assert.equal(!p.success && p.error.issues.length, 3);
});

test('kampanje: mergeRules spaja duboko, nizove zamijeni', () => {
  const r = mergeRules(SPINYAMB_DEFAULT_RULES, { rounds: { count: 3, goalIncreasePercent: [0, 10, 20] } });
  assert.equal(r.rounds.count, 3);
  assert.deepEqual(r.rounds.goalIncreasePercent, [0, 10, 20]);
  assert.equal(r.rounds.goalBase, SPINYAMB_DEFAULT_RULES.rounds.goalBase);
  assert.equal(r.reels, SPINYAMB_DEFAULT_RULES.reels);
  assert.equal(mergeRules(SPINYAMB_DEFAULT_RULES, undefined), SPINYAMB_DEFAULT_RULES);
});

test('kampanje: pobjeda otvara sljedeći nivo, svaki cilj daje ★ i bez pobjede; činjenice iz rezultata (da/ne = 1/0)', () => {
  const level = STARTER_CAMPAIGNS.freecell.chapters[0]!.levels[0]!; // ≥ 90 s, ≥ 180 s, ≤ 100 poteza; pobjeda = riješeno
  const facts = campaignFacts('freecell', { solved: true, timeLeftMs: 200_000, moves: 120, score: 9, extra: 5 });
  assert.deepEqual(facts, { solved: 1, score: 9, moves: 120, timeLeftMs: 200_000 });
  assert.equal(campaignWon('freecell', level, facts), true);
  assert.equal(campaignStars(level, facts), 2);
  assert.equal(campaignStars(level, { ...facts, moves: 90 }), 3);
  // izgubljena partija: nije pobjeda, ali ciljevi i dalje daju zvjezdice
  assert.equal(campaignWon('freecell', level, { ...facts, solved: 0 }), false);
  assert.equal(campaignStars(level, { ...facts, solved: 0, moves: 90 }), 3);
  assert.equal(campaignStars(level, {}), 0);
  // ispunjeni ciljevi kao bitovi (aplikacija ih označi ✓)
  assert.equal(campaignGoalsMask(level, {}), 0);
  assert.equal(campaignGoalsMask(level, { ...facts, moves: 90 }), 7);
  assert.equal(campaignGoalsMask(level, facts).toString(2).split('1').length - 1, campaignStars(level, facts));
  // prelazak = pobjeda (i sa 0★); stari zapis bez `won`: bar 1★
  assert.equal(campaignLevelPassed({ levelId: 'x', levelVersion: 1, stars: 0, bestScore: 0, won: true }), true);
  assert.equal(campaignLevelPassed({ levelId: 'x', levelVersion: 1, stars: 3, bestScore: 0, won: false }), false);
  assert.equal(campaignLevelPassed({ levelId: 'x', levelVersion: 1, stars: 1, bestScore: 0 }), true);
});

test('kampanje: obrnuti ciljevi (tačno, ostavi karte, greške) i preostale karte iz rezultata', () => {
  const facts = campaignFacts('peaks', { score: 50_000, cleared: false, tilesTotal: 28, tilesCleared: 26, wrongTaps: 3, maxStreak: 7, deckLeft: 0, moves: 40, timeLeftMs: 0 });
  assert.equal(facts.tilesLeft, 2);
  const leaveTwo = { metric: 'tilesLeft', op: 'eq' as const, value: 2 };
  assert.equal(campaignWon('peaks', { win: [leaveTwo] }, facts), true);
  assert.equal(campaignWon('peaks', { win: [leaveTwo] }, { ...facts, tilesLeft: 0 }), false);
  assert.equal(campaignWon('peaks', {}, facts), false); // zadano: očisti sto
  assert.equal(goalTwist(leaveTwo), true);
  assert.equal(goalTwist({ metric: 'wrongTaps', op: 'gte', value: 2 }), true);
  assert.equal(goalTwist({ metric: 'wrongTaps', op: 'lte', value: 0 }), false);
  assert.equal(goalTwist({ metric: 'score', op: 'gte', value: 100 }), false);
  assert.equal(goalTwist({ metric: 'targetReached', op: 'eq', value: 0 }), true);
  assert.equal(goalTwist({ metric: 'cleared', op: 'gte', value: 1 }), false);
  assert.equal(goalText(leaveTwo, 'bs'), 'Ostavi tačno 2 karte na stolu');
  assert.equal(goalText(leaveTwo, 'bs', String, 'mahjong'), 'Ostavi tačno 2 pločice na stolu');
  // najviše N na stolu nije obrnut cilj: kaže se kao kraj partije, ne kao "ostavi"
  const atMost8 = { metric: 'tilesLeft', op: 'lte', value: 8 } as const;
  assert.equal(goalText(atMost8, 'bs'), 'Završi sa najviše 8 karata na stolu');
  assert.equal(goalText(atMost8, 'en'), 'Finish with at most 8 cards on the table');
  assert.equal(goalText({ ...atMost8, value: 1 }, 'bs', String, 'mahjong'), 'Završi sa najviše 1 pločicom na stolu');
  assert.equal(goalText({ metric: 'wrongTaps', op: 'gte', value: 3 }, 'bs'), 'Napravi bar 3 pogrešna dodira');
});

test('kampanje: poglavlje traži pređeno prethodno i dovoljno zvjezdica; nivoi idu redom', () => {
  const one = STARTER_CAMPAIGNS.kockice;
  const c: Campaign = { ...one, chapters: [one.chapters[0]!, { ...one.chapters[0]!, id: 'drugo', starsToUnlock: 14, levels: one.chapters[0]!.levels.map((l) => ({ ...l, id: `${l.id}-b` })) }] };
  const ids = c.chapters[0]!.levels.map((l) => l.id);
  const prog = (stars: number[]): CampaignProgressMap => Object.fromEntries(stars.map((s, i) => [ids[i]!, { levelId: ids[i]!, levelVersion: 1, stars: s, bestScore: 0 }]));
  assert.equal(campaignLevelUnlocked(c, 0, 0, {}), true);
  assert.equal(campaignLevelUnlocked(c, 0, 1, {}), false);
  assert.equal(campaignLevelUnlocked(c, 0, 1, prog([1])), true);
  assert.equal(chapterUnlocked(c, 1, prog([3, 3, 3, 3, 1])), false); // zadnji nivo nije pređen
  assert.equal(chapterUnlocked(c, 1, prog([2, 2, 2, 2, 2, 2])), false); // 12 < 14
  assert.equal(chapterUnlocked(c, 1, prog([3, 3, 2, 2, 2, 2])), true);
  assert.equal(campaignTotalStars(c, prog([3, 3, 2, 2, 2, 2])), 14);
  assert.equal(campaignLevelUnlocked(c, 1, 0, prog([3, 3, 2, 2, 2, 2])), true);
});

test('kampanje: Peaks i Mahjong iz rasporeda (id nivoa = id rasporeda, ciljevi iz pragova)', () => {
  const dir = join(import.meta.dirname, '../../docs/examples/layouts');
  const layouts = readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => PeaksLayoutSchema.parse(JSON.parse(readFileSync(join(dir, f), 'utf8'))));
  const peaks = campaignFromLayouts('peaks', layouts)!;
  const mahjong = campaignFromLayouts('mahjong', layouts)!;
  assert.ok(CampaignSchema.safeParse(peaks).success);
  assert.ok(CampaignSchema.safeParse(mahjong).success);
  assert.deepEqual(
    peaks.chapters[0]!.levels.map((l) => l.id),
    ['proto-1', 'proto-2', 'proto-3', 'golf-1', 'pyramid-1', 'obst-ice', 'obst-bombs', 'obst-locks', 'obst-pyramid'],
  );
  assert.deepEqual(
    mahjong.chapters[0]!.levels.map((l) => l.id),
    ['mahjong-1', 'mahjong-2'],
  );
  const p1 = layouts.find((l) => l.id === 'proto-1')!;
  const lvl = peaks.chapters[0]!.levels[0]!;
  assert.equal(campaignStars(lvl, { score: p1.stars![1] }), 2);
  assert.equal(campaignFromLayouts('mahjong', layouts.filter((l) => l.variant !== 'mahjong')), null);
});

test('kampanje: boss nivo (A11) iz izmjene pravila i tekst pravila', () => {
  assert.deepEqual(campaignBoss('peaks', { rules: { boss: { avalancheSec: 15 } } }), { kind: 'avalanche', sec: 15 });
  assert.deepEqual(campaignBoss('mahjong', { rules: { boss: { fog: true } } }), { kind: 'fog' });
  assert.deepEqual(campaignBoss('kockice', { rules: { scoring: { noTriples: true } } }), { kind: 'noTriples' });
  assert.deepEqual(campaignBoss('spinyamb', { rules: { boss: { requiredCombo: 'full_house' } } }), { kind: 'requiredCombo', combo: 'full_house' });
  assert.equal(campaignBoss('freecell', { rules: { deal: { cells: 3 } } }), null);
  assert.equal(campaignBoss('peaks', {}), null);
  const t = bossText({ kind: 'lockedCell', cards: 8 }, 'bs');
  assert.equal(t.name, 'Zaključana ćelija');
  assert.match(t.text, /8 karata/);
  assert.match(bossText({ kind: 'requiredCombo', combo: 'full_house' }, 'en', 'Full house').text, /Full house/);
  const c = structuredClone(STARTER_CAMPAIGNS.kockice) as Campaign;
  c.chapters[0]!.levels[0]!.boss = true;
  assert.ok(CampaignSchema.safeParse(c).success);
});

test('kampanje: blokovi (PLAN A16 faza 4): mjere, zadana pobjeda, boss i tekst ciljeva', () => {
  assert.deepEqual(DEFAULT_WIN.blocks, [{ metric: 'targetReached', op: 'gte', value: 1 }]);
  assert.deepEqual(campaignBoss('blocks', { rules: { boss: { riseSec: 25 } } }), { kind: 'rise', sec: 25 });
  assert.equal(campaignBoss('blocks', { rules: {} }), null);
  assert.equal(goalText({ metric: 'cleared', op: 'gte', value: 1 }, 'bs', String, 'blocks'), 'Ukloni sve prepreke');
  assert.equal(goalText({ metric: 'lines', op: 'gte', value: 12 }, 'bs'), 'Obriši bar 12 redova');
  assert.equal(goalText({ metric: 'goldCollected', op: 'gte', value: 3 }, 'en'), 'Collect at least 3 gold blocks');
  const facts = campaignFacts('blocks', { score: 900, lines: 4, cleared: true, targetReached: false, obstaclesLeft: 0, goldCollected: 2, timeLeftMs: 40_000 });
  assert.equal(facts.cleared, 1);
  assert.ok(campaignWon('blocks', { win: [{ metric: 'cleared', op: 'gte', value: 1 }] }, facts));
  assert.equal(campaignWon('blocks', {}, facts), false, 'zadano: cilj redova');
  const lost = campaignFacts('blocks', { score: 74, lines: 0, cleared: false, targetReached: false, obstaclesLeft: 11, timeLeftMs: 155_000, pieces: 12 });
  assert.equal(lost.timeLeftMs, undefined, 'eksplozija ne daje zvjezdicu za vrijeme');
  assert.equal(lost.pieces, undefined);
  assert.equal(campaignStars({ goals: [{ metric: 'timeLeftMs', op: 'gte', value: 30_000 }, { metric: 'pieces', op: 'lte', value: 40 }] }, lost), 0);
});
