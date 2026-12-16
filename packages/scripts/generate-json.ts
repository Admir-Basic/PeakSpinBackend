/**
 * Generiše JSON fajlove iz šema i default pravila:
 * - packages/docs/examples/*.rules.default.json  (primjeri pravila, isto što admin vidi kao početnu vrijednost)
 * - packages/docs/schema/*.schema.json           (JSON Schema sa labelama)
 *
 * Upotreba: `pnpm gen:json` (u app, backend ili dashboard), pa `pnpm shared:push` da kopije ostanu iste.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  PEAKS_DEFAULT_RULES,
  PeaksLayoutSchema,
  PeaksRuleSetSchema,
  PeaksRulesSchema,
  SPINYAMB_DEFAULT_RULES,
  SPINYAMB_MULTIPLAYER_RULES,
  SpinYambRuleSetSchema,
  SpinYambRulesSchema,
  SPINYAMB_GOAL_PRESETS,
  DEFAULT_REWARD_RULES,
  DEFAULT_MISSION_RULES,
  MissionRulesSchema,
  RewardRulesSchema,
  DEFAULT_SEASON_RULES,
  SeasonRulesSchema,
  FREECELL_DEFAULT_RULES,
  FREECELL_MULTIPLAYER_RULES,
  FreeCellRuleSetSchema,
  FreeCellRulesSchema, KOCKICE_DEFAULT_RULES, KockiceRulesSchema, KockiceRuleSetSchema, SPIDER_DEFAULT_RULES, SPIDER_MULTIPLAYER_RULES, SpiderRulesSchema, SpiderRuleSetSchema, CampaignSchema, BLOCKS_DEFAULT_RULES, BlocksRulesSchema, LUDO_DEFAULT_RULES, LudoRulesSchema, HEXA_DEFAULT_RULES, HexaRulesSchema, FIVE_DEFAULT_RULES, FiveRulesSchema, TICTAC_DEFAULT_RULES, TictacRulesSchema } from '@peakspin/rules-schema';

// putanje ispod su relativne na folder packages/
process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const write = (path: string, data: unknown) => writeFileSync(path, JSON.stringify(data, null, 2) + '\n');
mkdirSync('docs/examples', { recursive: true });
mkdirSync('docs/schema', { recursive: true });

write('docs/examples/peaks.rules.default.json', PeaksRulesSchema.parse(PEAKS_DEFAULT_RULES));
write('docs/examples/spinyamb.rules.default.json', SpinYambRulesSchema.parse(SPINYAMB_DEFAULT_RULES));
write('docs/examples/spinyamb.goal-presets.json', SPINYAMB_GOAL_PRESETS);
write('docs/examples/spinyamb.rules.multiplayer.json', SpinYambRulesSchema.parse(SPINYAMB_MULTIPLAYER_RULES));
write('docs/examples/freecell.rules.default.json', FreeCellRulesSchema.parse(FREECELL_DEFAULT_RULES));
write('docs/examples/freecell.rules.multiplayer.json', FreeCellRulesSchema.parse(FREECELL_MULTIPLAYER_RULES));
write('docs/examples/kockice.rules.default.json', KockiceRulesSchema.parse(KOCKICE_DEFAULT_RULES));
write('docs/examples/spider.rules.default.json', SpiderRulesSchema.parse(SPIDER_DEFAULT_RULES));
write('docs/examples/spider.rules.multiplayer.json', SpiderRulesSchema.parse(SPIDER_MULTIPLAYER_RULES));
write('docs/examples/blocks.rules.default.json', BlocksRulesSchema.parse(BLOCKS_DEFAULT_RULES));
write('docs/examples/ludo.rules.default.json', LudoRulesSchema.parse(LUDO_DEFAULT_RULES));
write('docs/examples/hexa.rules.default.json', HexaRulesSchema.parse(HEXA_DEFAULT_RULES));
write('docs/examples/five.rules.default.json', FiveRulesSchema.parse(FIVE_DEFAULT_RULES));
write('docs/examples/tictac.rules.default.json', TictacRulesSchema.parse(TICTAC_DEFAULT_RULES));

const opts = { unrepresentable: 'any', io: 'input' } as const;
write('docs/schema/peaks.rules.schema.json', z.toJSONSchema(PeaksRulesSchema, opts));
write('docs/schema/peaks.ruleset.schema.json', z.toJSONSchema(PeaksRuleSetSchema, opts));
write('docs/schema/peaks.layout.schema.json', z.toJSONSchema(PeaksLayoutSchema, opts));
write('docs/schema/spinyamb.rules.schema.json', z.toJSONSchema(SpinYambRulesSchema, opts));
write('docs/schema/spinyamb.ruleset.schema.json', z.toJSONSchema(SpinYambRuleSetSchema, opts));
write('docs/schema/freecell.rules.schema.json', z.toJSONSchema(FreeCellRulesSchema, opts));
write('docs/schema/freecell.ruleset.schema.json', z.toJSONSchema(FreeCellRuleSetSchema, opts));
write('docs/schema/kockice.rules.schema.json', z.toJSONSchema(KockiceRulesSchema, opts));
write('docs/schema/kockice.ruleset.schema.json', z.toJSONSchema(KockiceRuleSetSchema, opts));
write('docs/schema/spider.rules.schema.json', z.toJSONSchema(SpiderRulesSchema, opts));
write('docs/schema/spider.ruleset.schema.json', z.toJSONSchema(SpiderRuleSetSchema, opts));
write('docs/schema/ludo.rules.schema.json', z.toJSONSchema(LudoRulesSchema, opts));
write('docs/schema/hexa.rules.schema.json', z.toJSONSchema(HexaRulesSchema, opts));
write('docs/schema/five.rules.schema.json', z.toJSONSchema(FiveRulesSchema, opts));
write('docs/schema/tictac.rules.schema.json', z.toJSONSchema(TictacRulesSchema, opts));
write('docs/schema/blocks.rules.schema.json', z.toJSONSchema(BlocksRulesSchema, opts));

write('docs/examples/rewards.default.json', RewardRulesSchema.parse(DEFAULT_REWARD_RULES));
write('docs/schema/rewards.schema.json', z.toJSONSchema(RewardRulesSchema, opts));
write('docs/examples/missions.default.json', MissionRulesSchema.parse(DEFAULT_MISSION_RULES));
write('docs/schema/missions.schema.json', z.toJSONSchema(MissionRulesSchema, opts));
write('docs/examples/seasons.default.json', SeasonRulesSchema.parse(DEFAULT_SEASON_RULES));
write('docs/schema/seasons.schema.json', z.toJSONSchema(SeasonRulesSchema, opts));
// kampanje (PLAN A8): šema za editor u dashboardu (same kampanje piše `pnpm gen:campaign`)
write('docs/schema/campaign.schema.json', z.toJSONSchema(CampaignSchema, opts));
console.log('JSON generisan u packages/docs/examples i packages/docs/schema');
