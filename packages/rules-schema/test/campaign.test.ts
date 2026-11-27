import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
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
  campaignStars,
  campaignTotalStars,
  chapterUnlocked,
  mergeRules,
  type Campaign,
  type CampaignProgressMap,
} from '../src/index';

test('kampanje: ugrađene prolaze šemu, a pravila svakog nivoa prolaze šemu igre', () => {
  const base = { freecell: [FREECELL_DEFAULT_RULES, FreeCellRulesSchema], spider: [SPIDER_DEFAULT_RULES, SpiderRulesSchema], kockice: [KOCKICE_DEFAULT_RULES, KockiceRulesSchema], spinyamb: [SPINYAMB_DEFAULT_RULES, SpinYambRulesSchema] } as const;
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

test('kampanje: zvjezdice samo uz glavni cilj; činjenice iz rezultata (da/ne = 1/0)', () => {
  const level = STARTER_CAMPAIGNS.freecell.chapters[0]!.levels[0]!; // riješi, ≥ 180 s, ≤ 100 poteza
  const facts = campaignFacts('freecell', { solved: true, timeLeftMs: 200_000, moves: 120, score: 9, extra: 5 });
  assert.deepEqual(facts, { solved: 1, score: 9, moves: 120, timeLeftMs: 200_000 });
  assert.equal(campaignStars(level, facts), 2);
  assert.equal(campaignStars(level, { ...facts, moves: 90 }), 3);
  assert.equal(campaignStars(level, { ...facts, solved: 0, moves: 90 }), 0);
  assert.equal(campaignStars(level, {}), 0);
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
