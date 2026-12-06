import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { z } from 'zod';
import {
  PEAKS_DEFAULT_RULES,
  PeaksLayoutSchema,
  PeaksRulesSchema,
  SPINYAMB_DEFAULT_RULES,
  SPINYAMB_MULTIPLAYER_RULES,
  SpinYambRulesSchema,
  resolveRuleSet,
  roundGoal,
  validateLayoutForRules,
  compileLayout,
  standardTiles,
  type ResolvableRuleSet,
  BoardIdSchema,
  DIFFICULTIES,
  DIFFICULTY_GAMES,
  difficultyBoard,
  withSpiderDifficulty,
  withFreeCellDifficulty,
  withSpinYambMode,
  spinYambBoard,
  SPIDER_DEFAULT_RULES,
  FREECELL_DEFAULT_RULES,
  SpiderRulesSchema,
  FreeCellRulesSchema,
} from '@peakspin/rules-schema';

test('default pravila prolaze šeme', () => {
  assert.doesNotThrow(() => PeaksRulesSchema.parse(PEAKS_DEFAULT_RULES));
  assert.doesNotThrow(() => SpinYambRulesSchema.parse(SPINYAMB_DEFAULT_RULES));
  assert.doesNotThrow(() => SpinYambRulesSchema.parse(SPINYAMB_MULTIPLAYER_RULES));
});

test('ciljevi rundi prema Pravilniku v1', () => {
  const goals = [1, 2, 3, 4, 5].map((r) => roundGoal(SPINYAMB_DEFAULT_RULES, r));
  assert.deepEqual(goals, [200_000, 250_000, 360_000, 460_000, 560_000]);
});

test('neispravna pravila se odbijaju', () => {
  const bad = structuredClone(SPINYAMB_DEFAULT_RULES);
  bad.rolls.penaltyPercentByRoll = [0, 30]; // maxRolls je 3
  bad.hold.maxHeldReels = 6; // samo 5 rolni
  bad.combinations.push({ ...bad.combinations[0]! }); // duplikat id
  const r = SpinYambRulesSchema.safeParse(bad);
  assert.equal(r.success, false);
  assert.ok(r.error!.issues.length >= 3);

  const badPeaks = structuredClone(PEAKS_DEFAULT_RULES);
  badPeaks.keys.keyCountsForStreak = true;
  badPeaks.keys.keyBreaksStreak = true;
  assert.equal(PeaksRulesSchema.safeParse(badPeaks).success, false);
});

test('JSON Schema za admin forme nosi labele', () => {
  const schema = z.toJSONSchema(PeaksRulesSchema, { unrepresentable: 'any' }) as any;
  const field = schema.properties.time.properties.limitSec;
  assert.equal(field.label.bs, 'Trajanje partije');
  assert.equal(field.unit, 's');
  assert.equal(field.lockedInRanked, true);
});

test('prototipni layouti su ispravni', () => {
  const dir = new URL('../../docs/examples/layouts/', import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert.equal(files.length, 11); // 3 prototipa + golf-1 + pyramid-1 + mahjong-1 + mahjong-2 + 4 nivoa sa preprekama (obst-*)
  for (const f of files) {
    const layout = PeaksLayoutSchema.parse(JSON.parse(readFileSync(new URL(f, dir), 'utf8')));
    assert.deepEqual(validateLayoutForRules(layout, 1), []);
  }
});

test('standardni rasporedi: Golf 35 karata (donji red slobodan), Piramida 28 (7 slobodnih), isto kao primjeri', () => {
  const golf = compileLayout({ id: 'g', variant: 'golf', name: { bs: 'g', en: 'g' }, version: 1, pools: ['quick'], tiles: standardTiles('golf') });
  assert.equal(golf.tiles.length, 35);
  assert.equal(golf.tiles.filter((t) => t.coveredBy.length === 0).length, 7);
  const pyr = compileLayout({ id: 'p', variant: 'pyramid', name: { bs: 'p', en: 'p' }, version: 1, pools: ['quick'], tiles: standardTiles('pyramid') });
  assert.equal(pyr.tiles.length, 28);
  assert.equal(pyr.tiles.filter((t) => t.coveredBy.length === 0).length, 7);
  assert.deepEqual(pyr.tiles.find((t) => t.id === 'p00')!.coveredBy, ['p10', 'p11']);
  for (const [id, l] of [['golf-1', golf], ['pyramid-1', pyr]] as const) {
    const file = PeaksLayoutSchema.parse(JSON.parse(readFileSync(new URL(`../../docs/examples/layouts/${id}.json`, import.meta.url), 'utf8')));
    assert.deepEqual(file.tiles, l.tiles);
  }
});

test('resolveRuleSet: event > groupPreset > modes > global, pa veća verzija', () => {
  const base = { status: 'published' as const, rules: {} };
  const sets: ResolvableRuleSet<object>[] = [
    { ...base, id: 'g1', version: 1, target: { type: 'global' } },
    { ...base, id: 'g2', version: 2, target: { type: 'global' } },
    { ...base, id: 'm', version: 1, target: { type: 'modes', modes: ['tournament'] } },
    { ...base, id: 'e', version: 1, target: { type: 'event', eventId: 'halloween' }, validTo: '2026-11-01T00:00:00Z' },
    { ...base, id: 'd', version: 9, target: { type: 'global' }, status: 'draft' },
  ];
  const now = '2026-11-24T10:00:00Z';
  assert.equal(resolveRuleSet(sets, { mode: 'quick', now })?.id, 'g2');
  assert.equal(resolveRuleSet(sets, { mode: 'tournament', now })?.id, 'm');
  assert.equal(resolveRuleSet(sets, { mode: 'quick', now, eventId: 'halloween' })?.id, 'g2'); // event istekao
  assert.equal(resolveRuleSet(sets, { mode: 'quick', now: '2026-10-31T10:00:00Z', eventId: 'halloween' })?.id, 'e');
});

test('varijante ciljeva: primjena, prepoznavanje i ispravnost', async () => {
  const { SPINYAMB_GOAL_PRESETS, applyGoalPreset, detectGoalPreset, GOAL_PRESET_KEYS } = await import('@peakspin/rules-schema');
  assert.equal(detectGoalPreset(SPINYAMB_DEFAULT_RULES), 'hard');
  for (const key of GOAL_PRESET_KEYS) {
    const r = applyGoalPreset(SPINYAMB_DEFAULT_RULES, key);
    assert.doesNotThrow(() => SpinYambRulesSchema.parse(r));
    assert.equal(detectGoalPreset(r), key);
    assert.equal(r.timer.roundSec, SPINYAMB_GOAL_PRESETS[key].roundSec);
  }
  const medium = applyGoalPreset(SPINYAMB_DEFAULT_RULES, 'medium');
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => roundGoal(medium, n)), [200_000, 240_000, 290_000, 350_000, 420_000]);
  // admin promijeni jednu vrijednost → više nije preset
  assert.equal(detectGoalPreset({ ...medium, timer: { ...medium.timer, roundSec: 41 } }), 'custom');
});

test('sezone: kalendarski mjesec u UTC, id, nagrada po mjestu', async () => {
  const { seasonOf, seasonById, seasonPrize, SeasonRulesSchema, DEFAULT_SEASON_RULES } = await import('@peakspin/rules-schema');
  const s = seasonOf(new Date(Date.UTC(2026, 11, 31, 23, 59)));
  assert.equal(s.id, '2026-12');
  assert.equal(s.endsAt.toISOString(), '2027-01-01T00:00:00.000Z');
  assert.equal(seasonOf(new Date(Date.UTC(2027, 0, 15)), -1).id, '2026-12');
  assert.equal(seasonById('2026-02')!.endsAt.toISOString(), '2026-03-01T00:00:00.000Z');
  assert.equal(seasonById('2026-13'), null);
  assert.ok(SeasonRulesSchema.safeParse(DEFAULT_SEASON_RULES).success);
  assert.equal(seasonPrize(DEFAULT_SEASON_RULES.prizes, 1)!.coins, 1000);
  assert.equal(seasonPrize(DEFAULT_SEASON_RULES.prizes, 2)!.coins, 600);
  assert.equal(seasonPrize(DEFAULT_SEASON_RULES.prizes, 50)!.coins, 100);
  assert.equal(seasonPrize(DEFAULT_SEASON_RULES.prizes, 51), null);
});

test('težina brze igre: Spider boje, FreeCell ćelije, rang lista po težini', () => {
  assert.equal(difficultyBoard('spider', 'medium'), 'spider');
  assert.equal(difficultyBoard('spider', 'easy'), 'spider-easy');
  assert.equal(difficultyBoard('freecell', 'hard'), 'freecell-hard');
  for (const b of DIFFICULTIES.flatMap((d) => DIFFICULTY_GAMES.map((g) => difficultyBoard(g, d)))) assert.ok(BoardIdSchema.safeParse(b).success, b);
  assert.deepEqual(DIFFICULTIES.map((d) => withSpiderDifficulty(SPIDER_DEFAULT_RULES, d).deal.suits), [1, 2, 4]);
  assert.deepEqual(DIFFICULTIES.map((d) => withFreeCellDifficulty(FREECELL_DEFAULT_RULES, d).deal.cells), [5, 4, 3]);
  // pravila ostaju ispravna po šemi, a original se ne mijenja
  assert.ok(SpiderRulesSchema.safeParse(withSpiderDifficulty(SPIDER_DEFAULT_RULES, 'hard')).success);
  assert.ok(FreeCellRulesSchema.safeParse(withFreeCellDifficulty(FREECELL_DEFAULT_RULES, 'easy')).success);
  assert.equal(SPIDER_DEFAULT_RULES.deal.suits, 2);
});

test('Spin Yamb način: Sprint završava rundu na cilju, Klasik ide do kraja vremena; lista po načinu', () => {
  assert.equal(withSpinYambMode(SPINYAMB_DEFAULT_RULES, 'sprint').rounds.goalEndsRound, true);
  assert.equal(withSpinYambMode(SPINYAMB_DEFAULT_RULES, 'classic').rounds.goalEndsRound, false);
  assert.ok(SpinYambRulesSchema.safeParse(withSpinYambMode(SPINYAMB_DEFAULT_RULES, 'classic')).success);
  assert.equal(spinYambBoard('sprint'), 'spinyamb');
  assert.equal(spinYambBoard('classic'), 'spinyamb-classic');
  assert.ok(BoardIdSchema.safeParse('spinyamb-classic').success);
});

test('teme kao nagrada (PLAN A12): mjesto u sezoni i poglavlje mogu dati temu, stara pravila bez nje prolaze', async () => {
  const { SeasonRulesSchema, DEFAULT_SEASON_RULES, CampaignRewardSchema } = await import('@peakspin/rules-schema');
  const withTheme = { ...DEFAULT_SEASON_RULES, prizes: [{ upToRank: 1, coins: 1000, xp: 200, theme: 'ice' }, ...DEFAULT_SEASON_RULES.prizes.slice(1)] };
  assert.equal(SeasonRulesSchema.parse(withTheme).prizes[0]!.theme, 'ice');
  assert.equal(SeasonRulesSchema.parse(DEFAULT_SEASON_RULES).prizes[0]!.theme, undefined);
  // tema iz kataloga (bez nove verzije aplikacije) prolazi šemu; nepoznatu tema server ne daje (rewards.grant)
  assert.equal(SeasonRulesSchema.parse({ ...withTheme, prizes: [{ upToRank: 1, coins: 0, xp: 0, theme: 'livada' }] }).prizes[0]!.theme, 'livada');
  assert.ok(!SeasonRulesSchema.safeParse({ ...withTheme, prizes: [{ upToRank: 1, coins: 0, xp: 0, theme: 'Nema je!' }] }).success);
  assert.equal(CampaignRewardSchema.parse({ coins: 10, theme: 'ice' }).theme, 'ice');
  assert.deepEqual(CampaignRewardSchema.parse({ coins: 10 }), { coins: 10, xp: 0, hints: 0 });
});

test('grupni lanac (A13.4): ključ ne smije biti ispod karte koju otključava, ni dva ključa jedan pod drugim', () => {
  const pyr = (edit: (t: ReturnType<typeof standardTiles>) => void) => {
    const tiles = standardTiles('pyramid');
    edit(tiles);
    return () => compileLayout({ id: 'p', variant: 'pyramid', name: { bs: 'p', en: 'p' }, version: 1, pools: ['quick'], tiles });
  };
  const set = (tiles: ReturnType<typeof standardTiles>, id: string, patch: object) => Object.assign(tiles.find((t) => t.id === id)!, patch);
  // vrh piramide (6 karata) zaključan ključem u slobodnom donjem redu: ispravno
  const ok = pyr((ts) => {
    set(ts, 'p63', { kind: 'key' });
    for (const id of ['p00', 'p10', 'p11', 'p20', 'p21', 'p22']) set(ts, id, { lockedByKey: 'p63' });
  })();
  assert.equal(ok.tiles.filter((t) => t.lockedByKey === 'p63').length, 6);
  // ključ na vrhu, a zaključan je donji red koji ga (posredno) pokriva
  assert.throws(pyr((ts) => {
    set(ts, 'p00', { kind: 'key' });
    set(ts, 'p60', { lockedByKey: 'p00' });
  }), /p00.*ne može završiti/);
  // dva ključa: svaki je ispod karte koju drži drugi
  assert.throws(pyr((ts) => {
    set(ts, 'p50', { kind: 'key' });
    set(ts, 'p55', { kind: 'key' });
    set(ts, 'p66', { lockedByKey: 'p50' });
    set(ts, 'p60', { lockedByKey: 'p55' });
  }), /ne može završiti/);
});
