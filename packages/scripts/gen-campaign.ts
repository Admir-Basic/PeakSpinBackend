/**
 * Generator kampanja (PLAN A8.4): rasporedi za Peaks i Mahjong iz šablona oblika, nivoi za FreeCell, Spider,
 * Kockice i Spin Yamb, pa bot odigra svaki nivo i predloži pragove zvjezdica i redoslijed po težini.
 *
 * Izlaz (deterministički, isti ulaz = isti JSON):
 * - packages/docs/examples/layouts/campaign/*.json  (novi rasporedi, pool `campaign`)
 * - packages/docs/examples/campaigns/*.json          (kampanja svake igre; server ih objavi kad je verzija veća)
 *
 * Upotreba (u backend/): pnpm gen:campaign  [--runs 200]
 * Prvo poglavlje svake igre ostaje kakvo je (ugrađeno u aplikaciju, napredak igrača se ne mijenja).
 */
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { planFreeCell, suggestBlockFitGoals, suggestHexaGoals, suggestBlocksGoals, suggestFreeCellGoals, suggestKockiceGoals, suggestPeaksGoals, suggestSpiderGoals, suggestSpinYambGoals, type GoalMixOptions } from '@peakspin/bots';
import { FreeCellEngine } from '@peakspin/engine-freecell';
import { decorate, golfTiles, peaksTiles, pyramidTiles, type Deco } from '@peakspin/engine-peaks';
import { createRng } from '@peakspin/rng';
import { blockFitChapters, calibrateBlockFit } from './blockfit-campaign';
import { calibrateHexa, hexaChapters } from './hexa-campaign';
import { blocksChapters } from './blocks-campaign';
import { LUDO_BOSS, ludoChapters, suggestLudoGoals } from './ludo-campaign';
import { FIVE_BOSS, fiveChapters, suggestFiveGoals } from './five-campaign';
import { TICTAC_BOSS, tictacChapters, suggestTictacGoals } from './tictac-campaign';
import {
  BLOCKFIT_DEFAULT_RULES,
  BLOCKS_DEFAULT_RULES,
  BlockFitRulesSchema,
  HEXA_DEFAULT_RULES,
  HexaRulesSchema,
  LudoRulesSchema,
  LUDO_DEFAULT_RULES,
  FIVE_DEFAULT_RULES,
  TICTAC_DEFAULT_RULES,
  TictacRulesSchema,
  FiveRulesSchema,
  BlocksRulesSchema,
  CAMPAIGN_GUIDES,
  CampaignSchema,
  FREECELL_DEFAULT_RULES,
  FreeCellRulesSchema,
  KOCKICE_DEFAULT_RULES,
  KockiceRulesSchema,
  PEAKS_DEFAULT_RULES,
  PeaksLayoutSchema,
  PeaksRulesSchema,
  SPIDER_DEFAULT_RULES,
  SPINYAMB_DEFAULT_RULES,
  SpiderRulesSchema,
  SpinYambRulesSchema,
  STARTER_CAMPAIGNS,
  campaignFromLayouts,
  compileLayout,
  mergeRules,
  withBoosters,
  validateLayoutStructure,
  validateMahjongLayout,
  type Campaign,
  type CampaignChapter,
  type CampaignGoal,
  type CampaignLevel,
  type LocalizedText,
  type PeaksLayout,
  type PeaksTileDraft,
  type PeaksVariant,
  type StoryScene,
  bossText,
  campaignBoss,
} from '@peakspin/rules-schema';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const RUNS = Number(process.argv[process.argv.indexOf('--runs') + 1] || 200) || 200;
/** `ONLY=hexa` (ili više igara zarezom): računa i piše samo te kampanje (2026-12-16) */
const ONLY = process.env.ONLY ? new Set(process.env.ONLY.split(',')) : null;
/** igra se računa (bez ONLY sve); preskočena igra dobije brze prazne nivoe i ne piše se (2026-12-16) */
const DO = (g: string) => !ONLY || ONLY.has(g);
/** rasporedi Peaksa i Mahjonga se pišu samo kad se te kampanje računaju */
const DO_LAYOUTS = DO('peaks') || DO('mahjong');

const t = (bs: string, en: string): LocalizedText => ({ bs, en });
const gte = (metric: string, value: number): CampaignGoal => ({ metric, op: 'gte', value });
const lte = (metric: string, value: number): CampaignGoal => ({ metric, op: 'lte', value });
const say = (bs: string, en: string): StoryScene[number] => ({ text: t(bs, en) });
const log = (...a: unknown[]) => console.log(...a);

// ─────────────────────────── oblici: Peaks ───────────────────────────

// oblici (TriPeaks, Golf, Piramida) i prepreke su u @peakspin/engine-peaks (series.ts), dijeli ih i serija partija (A13.2)

// ─────────────────────────── oblici: Mahjong ───────────────────────────

/** Mahjong iz slojeva: svaki sloj je lista redova ('#' = pločica) sa pomakom (x, y). Neparan broj: skine se zadnja. */
function mahjongTiles(layers: { rows: string[]; dx: number; dy: number }[]): PeaksTileDraft[] {
  const tiles: PeaksTileDraft[] = [];
  layers.forEach((l, z) =>
    l.rows.forEach((row, r) =>
      [...row].forEach((ch, c) => {
        if (ch === '#') tiles.push({ id: `m${z}${String(r).padStart(2, '0')}${String(c).padStart(2, '0')}`, kind: 'card', x: c + l.dx, y: r + l.dy, z });
      }),
    ),
  );
  if (tiles.length % 2) tiles.pop();
  return tiles;
}
const L = (dx: number, dy: number, ...rows: string[]) => ({ rows, dx, dy });

// ─────────────────────────── kalibracija ───────────────────────────

interface Shape {
  id: string;
  name: LocalizedText;
  variant: PeaksVariant;
  tiles: PeaksTileDraft[];
  rules?: Record<string, unknown>;
  tags?: string[];
}

/** Bot odigra raspored RUNS puta: % očišćenih i pragovi zvjezdica (bodovi p35 / p65 / p88). */
function calibratePeaks(s: Shape) {
  const layout: PeaksLayout = compileLayout({ id: s.id, name: s.name, version: 1, variant: s.variant, pools: ['campaign'], tags: ['campaign', ...(s.tags ?? [])], tiles: s.tiles });
  if (s.variant === 'mahjong') {
    const e = validateMahjongLayout(layout.tiles);
    if (e.length && !process.env.COUNT_ONLY) throw new Error(`${s.id}: ${e.join('; ')}`);
    const ys = layout.tiles.map((x) => x.y);
    if (process.env.COUNT_ONLY) log(`  ${s.id} ${layout.tiles.length} pločica, y ${Math.min(...ys)}–${Math.max(...ys)}, slojeva ${new Set(layout.tiles.map((x) => x.z)).size}`);
  } else {
    const e = validateLayoutStructure(layout.tiles);
    if (e.length) throw new Error(`${s.id}: ${e.join('; ')}`);
  }
  if (process.env.COUNT_ONLY || !DO_LAYOUTS) return { layout: { ...layout, stars: [1, 2, 3] as [number, number, number] }, win: 0, stars: [1, 2, 3] as [number, number, number], tiles: layout.tiles.length };
  const rules = PeaksRulesSchema.parse(mergeRules(PEAKS_DEFAULT_RULES, s.rules));
  const { stars, winRate: win = 0 } = suggestPeaksGoals(rules, layout, RUNS, `cal-${s.id}`);
  return { layout: { ...layout, stars }, win, stars, tiles: layout.tiles.length };
}

const LEVEL_LINES: Record<string, StoryScene> = {};

/** Poglavlje Peaksa/Mahjonga: oblici → rasporedi (bot pragovi) → nivoi poredani od lakšeg ka težem. */
function peaksChapter(prefix: string, shapes: Shape[], out: PeaksLayout[]): CampaignLevel[] {
  const cal = shapes.map((s) => ({ s, ...calibratePeaks(s) }));
  cal.sort((x, y) => y.win - x.win || x.tiles - y.tiles);
  return cal.map(({ s, layout, win, stars }) => {
    out.push(layout);
    log(`  ${s.id.padEnd(16)} ${String(layout.tiles.length).padStart(3)} pločica  očišćeno ${(win * 100).toFixed(0).padStart(3)} %  ★ ${stars.join(' / ')}`);
    const line = LEVEL_LINES[s.id];
    return { id: s.id, version: 1, name: s.name, layoutId: s.id, goals: stars.map((v) => gte('score', v)), ...(s.rules ? { rules: s.rules } : {}), ...(line ? { story: line } : {}) };
  });
}

// ─────────────────────────── Peaks ───────────────────────────

const TRIPEAKS: Shape[] = [
  { id: 'c-tp-brezuljci', name: t('Brežuljci', 'Hillocks'), variant: 'tripeaks', tiles: peaksTiles([[1, 3], [4, 3], [7, 3]]) },
  { id: 'c-tp-tri-vrha', name: t('Tri vrha', 'Three Peaks'), variant: 'tripeaks', tiles: peaksTiles([[1.5, 4], [4.5, 4], [7.5, 4]]) },
  { id: 'c-tp-blizanci', name: t('Blizanci', 'Twins'), variant: 'tripeaks', tiles: peaksTiles([[2, 5], [7, 5]]) },
  { id: 'c-tp-cetiri', name: t('Četiri vrha', 'Four Peaks'), variant: 'tripeaks', tiles: peaksTiles([[1.5, 4], [3.5, 4], [5.5, 4], [7.5, 4]]) },
  { id: 'c-tp-dolina', name: t('Dolina', 'The Valley'), variant: 'tripeaks', tiles: peaksTiles([[1, 3], [4.5, 4], [8, 3]]) },
  { id: 'c-tp-stit', name: t('Štit', 'The Shield'), variant: 'tripeaks', tiles: peaksTiles([[1.5, 4], [4.5, 2], [7.5, 4]]) },
  { id: 'c-tp-gigant', name: t('Gigant', 'The Giant'), variant: 'tripeaks', tiles: peaksTiles([[4.5, 6]]) },
  { id: 'c-tp-greben', name: t('Greben', 'The Ridge'), variant: 'tripeaks', tiles: peaksTiles([[1, 5], [4, 5], [7, 5]]).filter((x) => x.x <= 9) },
  { id: 'c-tp-lanac', name: t('Planinski lanac', 'Mountain Chain'), variant: 'tripeaks', tiles: peaksTiles([[1, 3], [3, 3], [5, 3], [7, 3], [9, 3]]).filter((x) => x.x <= 9) },
  { id: 'c-tp-kruna', name: t('Kruna', 'The Crown'), variant: 'tripeaks', tiles: peaksTiles([[1.5, 4], [4.5, 6], [7.5, 4]]) },
];
const GOLF: Shape[] = [
  { id: 'c-golf-livada', name: t('Livada', 'Meadow'), variant: 'golf', tiles: golfTiles([4, 4, 4, 4, 4, 4, 4]) },
  { id: 'c-golf-stepenice', name: t('Stepenice', 'Stairs'), variant: 'golf', tiles: golfTiles([2, 3, 4, 5, 6, 7, 8]) },
  { id: 'c-golf-brdo', name: t('Brdo', 'The Hill'), variant: 'golf', tiles: golfTiles([3, 4, 5, 6, 5, 4, 3]) },
  { id: 'c-golf-jaruga', name: t('Jaruga', 'The Gully'), variant: 'golf', tiles: golfTiles([6, 5, 4, 3, 4, 5, 6]) },
  { id: 'c-golf-zubi', name: t('Zupci', 'Teeth'), variant: 'golf', tiles: golfTiles([6, 3, 6, 3, 6, 3, 6]) },
  { id: 'c-golf-sirok', name: t('Široko polje', 'Wide Field'), variant: 'golf', tiles: golfTiles([4, 4, 4, 4, 4, 4, 4, 4, 4], 0) },
  { id: 'c-golf-klasik', name: t('Klasični teren', 'Classic Course'), variant: 'golf', tiles: golfTiles([5, 5, 5, 5, 5, 5, 5]) },
  { id: 'c-golf-visoki', name: t('Visoka trava', 'Tall Grass'), variant: 'golf', tiles: golfTiles([6, 6, 6, 6, 6, 6, 6]) },
  { id: 'c-golf-tornjevi', name: t('Tornjevi', 'Towers'), variant: 'golf', tiles: golfTiles([7, 6, 5, 4, 5, 6, 7]) },
  { id: 'c-golf-osam', name: t('Osam staza', 'Eight Lanes'), variant: 'golf', tiles: golfTiles([5, 5, 5, 5, 5, 5, 5, 5], 0.5) },
];
const PYRAMID: Shape[] = [
  { id: 'c-pyr-mala', name: t('Mala piramida', 'Small Pyramid'), variant: 'pyramid', tiles: pyramidTiles([1, 2, 3, 4, 5]) },
  { id: 'c-pyr-dijamant', name: t('Dijamant', 'Diamond'), variant: 'pyramid', tiles: pyramidTiles([1, 2, 3, 4, 3, 2, 1]) },
  { id: 'c-pyr-sest', name: t('Šest stepenica', 'Six Steps'), variant: 'pyramid', tiles: pyramidTiles([1, 2, 3, 4, 5, 6]) },
  { id: 'c-pyr-blizanke', name: t('Blizanke', 'Twin Pyramids'), variant: 'pyramid', tiles: [...pyramidTiles([1, 2, 3, 4], 2.5, 'a'), ...pyramidTiles([1, 2, 3, 4], 6.5, 'b')] },
  { id: 'c-pyr-krnja', name: t('Krnja piramida', 'Truncated'), variant: 'pyramid', tiles: pyramidTiles([3, 4, 5, 6, 7]) },
  { id: 'c-pyr-obrnuta', name: t('Obrnuta', 'Upside Down'), variant: 'pyramid', tiles: pyramidTiles([7, 6, 5, 4, 3, 2, 1]) },
  { id: 'c-pyr-velika', name: t('Velika piramida', 'Great Pyramid'), variant: 'pyramid', tiles: pyramidTiles([1, 2, 3, 4, 5, 6, 7]) },
  { id: 'c-pyr-dvorci', name: t('Dva dvorca', 'Two Castles'), variant: 'pyramid', tiles: [...pyramidTiles([1, 2, 3, 4, 5], 2.5, 'a'), ...pyramidTiles([1, 2, 3, 4, 5], 7.5, 'b')] },
  { id: 'c-pyr-hram', name: t('Hram sunca', 'Sun Temple'), variant: 'pyramid', tiles: pyramidTiles([2, 3, 4, 5, 6, 7, 8]) },
  { id: 'c-pyr-faraon', name: t('Faraon', 'The Pharaoh'), variant: 'pyramid', tiles: pyramidTiles([1, 2, 3, 4, 5, 6, 7, 8]) },
];
const base = (s: Shape, id: string, name: LocalizedText, d: Deco, extra: Partial<Shape> = {}): Shape => ({ ...s, id, name, tiles: decorate(s.tiles, d, id), tags: ['obstacles'], ...extra });
const byId = (list: Shape[], id: string) => list.find((s) => s.id === id)!;
const ROOF = { time: { limitSec: 100 } };
const ROOF_SHAPES: Shape[] = [
  base(byId(TRIPEAKS, 'c-tp-greben'), 'c-krov-vjetar', t('Vjetar', 'The Wind'), { ice: 3, clocks: 2 }, { rules: ROOF }),
  base(byId(GOLF, 'c-golf-stepenice'), 'c-krov-uspon', t('Strmi uspon', 'Steep Climb'), { locks: 2, clocks: 2 }, { rules: ROOF }),
  base(byId(PYRAMID, 'c-pyr-hram'), 'c-krov-hram', t('Hram oblaka', 'Cloud Temple'), { ice: 3, bombs: 1 }, { rules: ROOF }),
  base(byId(TRIPEAKS, 'c-tp-lanac'), 'c-krov-lanac', t('Lanac vrhova', 'Chain of Peaks'), { keys: 2, ice: 2 }, { rules: ROOF }),
  base(byId(GOLF, 'c-golf-osam'), 'c-krov-glecer', t('Glečer', 'Glacier'), { ice: 5, clocks: 2 }, { rules: ROOF }),
  base(byId(PYRAMID, 'c-pyr-faraon'), 'c-krov-faraon', t('Zaleđeni faraon', 'Frozen Pharaoh'), { ice: 3, locks: 1, gold: 2 }, { rules: ROOF }),
  base(byId(TRIPEAKS, 'c-tp-dolina'), 'c-krov-oluja', t('Oluja', 'The Storm'), { bombs: 3, clocks: 2 }, { rules: ROOF }),
  base(byId(GOLF, 'c-golf-zubi'), 'c-krov-zubi', t('Ledeni zupci', 'Icy Teeth'), { ice: 4, locks: 1 }, { rules: ROOF }),
  base(byId(TRIPEAKS, 'c-tp-kruna'), 'c-krov-vrh', t('Krov svijeta', 'Roof of the World'), { ice: 3, bombs: 2, keys: 1, gold: 2, wild: true }, { rules: ROOF }),
  base(byId(PYRAMID, 'c-pyr-obrnuta'), 'c-krov-ponor', t('Ponor', 'The Abyss'), { bombs: 2, ice: 2, clocks: 1 }, { rules: ROOF }),
];

// ─────────────────────────── Mahjong ───────────────────────────

const MJ = (id: string, bs: string, en: string, ...layers: ReturnType<typeof L>[]): Shape => ({ id, name: t(bs, en), variant: 'mahjong', tiles: mahjongTiles(layers) });
const MAHJONG_GATES: Shape[] = [
  MJ('c-mj-kapija', 'Kapija', 'The Gate', L(1, 0, '########', '#......#', '#......#', '########'), L(2, 0.5, '######', '#....#', '######'), L(3.5, 1, '###', '###')),
  MJ('c-mj-stepenik', 'Stepenik', 'Steps', L(0, 0, '##########', '##########', '##########', '##########'), L(1, 0.5, '########', '########', '########'), L(2, 1, '######', '######')),
  MJ('c-mj-fenjer', 'Fenjer', 'Lantern', L(1, 0, '.######.', '########', '########', '########', '.######.'), L(2, 1, '######', '######', '######'), L(3, 1.5, '####', '####'), L(4, 2, '##')),
  MJ('c-mj-most', 'Most', 'The Bridge', L(0, 1, '##########', '##########', '##########'), L(2, 1, '######', '######', '######'), L(3, 1.5, '####', '####'), L(0, 0.5, '##......##', '##......##')),
  MJ('c-mj-ribnjak', 'Ribnjak', 'Koi Pond', L(0, 0, '.########.', '##########', '###....###', '##########', '.########.'), L(1, 0.5, '########', '##....##', '########'), L(2, 1, '######', '######')),
  MJ('c-mj-pagoda', 'Pagoda', 'Pagoda', L(1, 0, '########', '########', '########', '########', '########'), L(2, 0.5, '######', '######', '######', '######'), L(3, 1, '####', '####', '####'), L(4, 1.5, '##', '##')),
];
const MAHJONG_GARDEN: Shape[] = [
  MJ('c-mj-lotos', 'Lotos', 'Lotus', L(0, 0, '..######..', '##########', '##########', '##########', '..######..'), L(2, 1, '######', '######', '######'), L(3, 1.5, '####', '####'), L(4, 2, '##')),
  MJ('c-mj-leptir', 'Leptir', 'Butterfly', L(0, 0, '###....###', '####..####', '##########', '####..####', '###....###'), L(1, 1, '###..###', '########', '###..###'), L(1.5, 1.5, '##....##', '##....##'), L(4, 1.5, '##', '##')),
  MJ('c-mj-bambus', 'Bambus', 'Bamboo', L(0, 0, '##.##.##.#', '##.##.##.#', '##.##.##.#', '##.##.##.#', '##.##.##.#'), L(0.5, 0.5, '#.##.##.#', '#.##.##.#', '#.##.##.#', '#.##.##.#'), L(1, 1, '#..#..#', '#..#..#', '#..#..#')),
  MJ('c-mj-cajanka', 'Čajanka', 'Tea House', L(1, 0, '########', '########', '########', '########', '########'), L(2, 0.5, '######', '######', '######', '######'), L(2.5, 1, '#####', '#####', '#####'), L(3.5, 1.5, '###', '###')),
  MJ('c-mj-zmaj', 'Zmaj', 'Dragon', L(0, 0, '##########', '#........#', '#.######.#', '#........#', '##########'), L(1, 0.5, '########', '#......#', '#......#', '########'), L(2, 2, '######'), L(3, 2, '####')),
  MJ('c-mj-oblak', 'Oblak', 'Cloud', L(0, 0.5, '.###..###.', '##########', '##########', '.########.'), L(1, 1, '###..###', '########', '.######.'), L(2, 1.5, '##..##', '######'), L(3.5, 2, '###')),
  MJ('c-mj-labirint', 'Labirint', 'Maze', L(0, 0, '##########', '#..#..#..#', '##########', '#..#..#..#', '##########'), L(0.5, 0.5, '#########', '#########', '#########', '#########'), L(2, 1, '######', '######', '######'), L(3, 1.5, '####', '####')),
  MJ('c-mj-vrt-kamena', 'Vrt kamena', 'Stone Garden', L(0, 0, '##########', '##########', '##########', '##########', '##########'), L(0.5, 0.5, '##.###.##', '##.###.##', '##.###.##', '##.###.##'), L(1, 1, '#..#..#', '#..#..#', '#..#..#'), L(4, 1.5, '##', '##')),
  MJ('c-mj-trscak', 'Trščak', 'Reeds', L(0, 0, '#.#.#.#.#.', '##########', '##########', '##########', '.#.#.#.#.#'), L(0.5, 1, '#########', '#########', '#########'), L(1.5, 1.5, '#######', '#######'), L(3, 2, '####')),
  MJ('c-mj-sakura', 'Sakura', 'Cherry Blossom', L(0, 0, '..######..', '.########.', '##########', '.########.', '..######..'), L(1, 0.5, '.######.', '########', '########', '.######.'), L(2, 1, '######', '######', '######'), L(3, 1.5, '####', '####'), L(4, 2, '##')),
];
const MAHJONG_TOWER: Shape[] = [
  MJ('c-mj-zvono', 'Zvono', 'The Bell', L(0, 0, '..######..', '.########.', '##########', '##########', '##########', '##########'), L(1, 1, '.######.', '########', '########', '########'), L(2, 1.5, '######', '######', '######'), L(3, 2, '####', '####'), L(4, 2.5, '##')),
  MJ('c-mj-kula', 'Kula', 'The Keep', L(1, 0, '########', '########', '########', '########', '########'), L(1.5, 0.5, '#######', '#######', '#######', '#######'), L(2, 1, '######', '######', '######'), L(2.5, 1.5, '#####', '#####'), L(3.5, 2, '###')),
  MJ('c-mj-tvrdjava', 'Tvrđava', 'Fortress', L(0, 0, '##########', '##########', '##......##', '##......##', '##########', '##########'), L(0.5, 0.5, '#########', '##.....##', '##.....##', '#########', '#########'), L(2, 1.5, '######', '######', '######'), L(3, 2, '####', '####')),
  MJ('c-mj-ljestve', 'Ljestve', 'The Ladder', L(0, 0, '##########', '##########', '##########', '##########', '##########'), L(1, 0.5, '########', '########', '########', '########'), L(2, 1, '######', '######', '######'), L(3, 1.5, '####', '####')),
  MJ('c-mj-zvonik', 'Zvonik', 'Bell Tower', L(1, 0, '########', '########', '########', '########', '########', '########'), L(2, 0.5, '######', '######', '######', '######', '######'), L(2.5, 1, '#####', '#####', '#####', '#####'), L(3, 1.5, '####', '####', '####'), L(3.5, 2, '###', '###'), L(4, 2.5, '##')),
  MJ('c-mj-planina', 'Sveta planina', 'Holy Mountain', L(0, 0, '##########', '##########', '##########', '##########', '##########'), L(1, 0.5, '########', '########', '########', '########'), L(2, 1, '######', '######', '######'), L(3, 1.5, '####', '####'), L(4, 2, '##')),
  MJ('c-mj-kupola', 'Kupola', 'The Dome', L(0, 0, '..######..', '.########.', '##########', '##########', '.########.', '..######..'), L(1, 0.5, '.######.', '########', '########', '########', '.######.'), L(2, 1, '######', '######', '######', '######'), L(3, 1.5, '####', '####', '####'), L(4, 2, '##', '##')),
  MJ('c-mj-labud', 'Labud', 'Swan', L(0, 0, '#####.....', '##########', '##########', '##########', '.#########', '..########'), L(1, 1, '########', '########', '.#######', '..######'), L(2, 1.5, '######', '.#####', '..####'), L(4, 2, '###', '.##')),
  MJ('c-mj-zmajevo-gnijezdo', 'Zmajevo gnijezdo', "Dragon's Nest", L(0, 0, '##########', '##########', '###....###', '###....###', '##########', '##########'), L(0.5, 0.5, '#########', '###...###', '###...###', '###...###', '#########'), L(1, 1, '########', '##....##', '##....##', '########'), L(4, 2, '##', '##')),
  MJ('c-mj-hram-neba', 'Hram neba', 'Temple of Heaven', L(0, 0, '##########', '##########', '##########', '##########', '##########'), L(1, 0.5, '########', '########', '########', '########'), L(1.5, 1, '#######', '#######', '#######'), L(2.5, 1.5, '#####', '#####'), L(3, 2, '####'), L(4, 2, '##')),
];

// ─────────────────────────── FreeCell i Spider ───────────────────────────

/** FreeCell: seedovi koje bot riješi sa datim pravilima, poredani po dužini rješenja (kraće = lakše). */
function freecellLevels(prefix: string, nameBs: string, nameEn: string, variants: { rules: Record<string, unknown>; count: number; time?: number }[]): CampaignLevel[] {
  const out: CampaignLevel[] = [];
  let n = 0;
  for (const v of variants) {
    const rules = FreeCellRulesSchema.parse(mergeRules(FREECELL_DEFAULT_RULES, v.rules));
    const found: { seed: string; len: number }[] = DO('freecell') ? [] : Array.from({ length: v.count }, (_, k) => ({ seed: `skip-${k}`, len: 50 }));
    for (let i = 1; DO('freecell') && found.length < v.count * 2 && i < 80; i++) {
      const seed = `campaign-${prefix}-${out.length + found.length}-${i}`;
      const st = FreeCellEngine.applyAction(FreeCellEngine.createGame({ rules, seed, setup: {} }), { type: 'start', at: 0 });
      if (!st.ok) continue;
      const plan = planFreeCell(st.state, 25_000);
      if (plan) found.push({ seed, len: plan.length });
    }
    found.sort((a, b) => a.len - b.len);
    const step = Math.max(1, Math.floor(found.length / v.count));
    const picked = Array.from({ length: v.count }, (_, k) => found[Math.min(found.length - 1, k * step)]!).filter(Boolean);
    for (const f of picked) {
      n++;
      const moves = Math.max(60, Math.round((f.len * 1.6) / 5) * 5);
      const limit = rules.time.limitSec * 1000;
      out.push({
        id: `${prefix}-${n}`,
        version: 1,
        name: t(`${nameBs} ${n}`, `${nameEn} ${n}`),
        seed: f.seed,
        ...(Object.keys(v.rules).length ? { rules: v.rules } : {}),
        goals: [gte('solved', 1), gte('timeLeftMs', Math.round((limit * 0.35) / 10_000) * 10_000), lte('moves', moves)],
      });
      log(`  ${prefix}-${n}: rješenje bota ${f.len} poteza → ★★★ ≤ ${moves}`);
    }
  }
  return out;
}

function spiderLevels(prefix: string, nameBs: string, nameEn: string, suits: 1 | 2 | 4, count: number, runs: (i: number) => [number, number], extra?: Record<string, unknown>): CampaignLevel[] {
  return Array.from({ length: count }, (_, i) => {
    const [r1, r2] = runs(i);
    return {
      id: `${prefix}-${i + 1}`,
      version: 1,
      name: t(`${nameBs} ${i + 1}`, `${nameEn} ${i + 1}`),
      seed: `campaign-${prefix}-${i + 1}`,
      rules: extra ? (mergeRules({ deal: { suits } } as never, extra) as Record<string, unknown>) : { deal: { suits } },
      goals: [gte('runs', r1), gte('runs', r2), gte('solved', 1)],
    };
  });
}

// ─────────────────────────── Kockice i Spin Yamb ───────────────────────────

function kockiceLevel(id: string, name: LocalizedText, rules: Record<string, unknown>) {
  const r = KockiceRulesSchema.parse(mergeRules(KOCKICE_DEFAULT_RULES, rules));
  if (!DO('kockice')) return { id, version: 1, name, rules, goals: [] } as CampaignLevel;
  const sug = suggestKockiceGoals(r, RUNS, `cal-${id}`);
  log(`  ${id}: cilj ${r.target.points} u ${r.turns.count} poteza → ${sug.summary.join(', ')}`);
  const level: CampaignLevel = { id, version: 1, name, rules, goals: sug.goals };
  return level;
}

function spinLevel(id: string, name: LocalizedText, rules: Record<string, unknown>) {
  const r = SpinYambRulesSchema.parse(mergeRules(SPINYAMB_DEFAULT_RULES, rules));
  if (!DO('spinyamb')) return { id, version: 1, name, rules, goals: [] } as CampaignLevel;
  const sug = suggestSpinYambGoals(r, RUNS, `cal-${id}`);
  log(`  ${id}: ${r.rounds.count} rundi → ciljevi ${sug.goals.map((g) => g.value).join(' / ')} (${sug.summary.join(', ')})`);
  return { id, version: 1, name, rules, goals: sug.goals } as CampaignLevel;
}

// ─────────────────────────── poglavlja i priča ───────────────────────────

const chapter = (id: string, name: LocalizedText, levels: CampaignLevel[], intro: StoryScene, outro: StoryScene, reward: CampaignChapter['reward']): CampaignChapter => ({ id, name, starsToUnlock: 0, intro, outro, levels, reward });

/** Zvjezdice za ulazak u poglavlje: oko 45 % svih zvjezdica prethodnih poglavlja. */
function withUnlocks(chapters: CampaignChapter[]): CampaignChapter[] {
  let before = 0;
  return chapters.map((ch, i) => {
    const out = { ...ch, starsToUnlock: i === 0 ? 0 : Math.floor(before * 3 * 0.45) };
    before += ch.levels.length;
    return out;
  });
}

const examples = 'docs/examples/layouts';
const existing = readdirSync(examples)
  .filter((f) => f.endsWith('.json'))
  .map((f) => PeaksLayoutSchema.parse(JSON.parse(readFileSync(`${examples}/${f}`, 'utf8'))));
const generated: PeaksLayout[] = [];

LEVEL_LINES['c-tp-gigant'] = [say('Gigant! Jedan vrh, ali visok kao tri. Penji se strpljivo.', 'The Giant! One peak, but as tall as three. Climb patiently.')];
LEVEL_LINES['c-golf-zubi'] = [say('Ove kolone su kao zubi starog vuka. Pazi na duge nizove.', 'These columns are like an old wolf’s teeth. Watch out for long runs.')];
LEVEL_LINES['c-pyr-obrnuta'] = [say('Naopako? Nema veze, i ja ponekad pokazujem jug. Zbir je i dalje 13.', 'Upside down? No matter, I sometimes point south too. The sum is still 13.')];
LEVEL_LINES['c-mj-zmaj'] = [say('Zmaj je stari čuvar. Ne žuri, on poštuje strpljive.', 'The dragon is an old guardian. Do not rush; it respects the patient.')];
LEVEL_LINES['c-mj-zvonik'] = [say('Kad posljednja pločica padne, zvono će zazvoniti nad cijelom dolinom.', 'When the last tile falls, the bell will ring over the whole valley.')];

// ─────────────────────────── Peaks: poglavlje po novoj stvari ───────────────────────────
//
// Svako poglavlje uvodi jednu novu stvar (prepreku ili način igre): nivoi 1–5 vježbaju samo nju,
// nivoi 6–10 je miješaju sa svim dosad naučenim. Unutar polovine bot poreda nivoe od lakšeg ka težem,
// pa su 5. i 10. nivo najteži ("šef" polovine). Kazaljka na početku poglavlja kaže šta je novo i kako radi
// (`show` = crtež te stvari u uvodu). Stari nivoi (proto-*, golf-1, pyramid-1, obst-*, čisti c-tp/c-golf/c-pyr,
// c-krov-*) zadržavaju id i raspored, pa napredak igrača ostaje.

const TP = (k: string) => byId(TRIPEAKS, `c-tp-${k}`);
const G = (k: string) => byId(GOLF, `c-golf-${k}`);
const P = (k: string) => byId(PYRAMID, `c-pyr-${k}`);
/** nivo sa preprekama (nov id i ime; prepreke se raspoređuju po id-u, deterministički) */
const lv = (s: Shape, id: string, bs: string, en: string, d: Deco): Shape => base(s, `pk-${id}`, t(bs, en), d);
const show = (what: NonNullable<StoryScene[number]['show']>, bs: string, en: string): StoryScene[number] => ({ text: t(bs, en), show: what });

/** Stari nivo iz prvog poglavlja (isti id, raspored i ciljevi). */
const oldLevel = (id: string) => {
  const l = peaksFirst.chapters[0]!.levels.find((x) => x.id === id);
  if (!l) throw new Error(`nema starog nivoa ${id}`);
  return l;
};

/** Polovina poglavlja: stari nivoi prvi (kako su bili), pa novi poredani od lakšeg ka težem. */
function half(label: string, olds: string[], shapes: Shape[]): CampaignLevel[] {
  log(`  ${label}`);
  return [...olds.map(oldLevel), ...(shapes.length ? peaksChapter(label, shapes, generated) : [])];
}

/** Prvi nivo druge polovine dobije repliku "sad sve zajedno". */
function mixLine(levels: CampaignLevel[], line: StoryScene[number]): CampaignLevel[] {
  return levels.map((l, i) => (i === 0 && !l.story ? { ...l, story: [line] } : l));
}

const MIX = say('Sad sve što znaš, zajedno! Polako, gledaj cijeli sto prije prvog poteza.', 'Now everything you know, together! Easy does it, look at the whole table before your first move.');

log(`\nPeaks (${RUNS} partija po rasporedu)`);
const peaksFirst = campaignFromLayouts('peaks', existing)!;

log(' 1. Prvi uspon (samo karte)');
const pk1 = half('samo karte', ['proto-1', 'proto-2', 'proto-3'], [TP('brezuljci'), TP('tri-vrha'), TP('dolina'), TP('stit'), TP('blizanci'), TP('cetiri'), TP('kruna')]);

log(' 2. Kovačnica (ključ i lokot)');
const pk2 = [
  ...half('ključ', [], [lv(TP('brezuljci'), 'kljuc-1', 'Prva brava', 'First Lock', { keys: 1 }), lv(TP('tri-vrha'), 'kljuc-2', 'Kovačev ključ', "Smith's Key", { keys: 1 }), lv(TP('dolina'), 'kljuc-3', 'Brava u dolini', 'Lock in the Valley', { keys: 1 }), lv(TP('cetiri'), 'kljuc-4', 'Dva ključa', 'Two Keys', { keys: 2 }), lv(TP('blizanci'), 'kljuc-5', 'Blizanci pod ključem', 'Twins Under Lock', { keys: 2 })]),
  ...mixLine(half('ključ: teže', [], [lv(TP('stit'), 'kljuc-6', 'Kovani štit', 'Forged Shield', { keys: 2 }), lv(TP('greben'), 'kljuc-7', 'Greben brava', 'Ridge of Locks', { keys: 2 }), lv(TP('lanac'), 'kljuc-8', 'Gvozdena brava', 'Iron Lock', { keys: 3 }), lv(TP('gigant'), 'kljuc-9', 'Okovani gigant', 'Chained Giant', { keys: 2 }), lv(TP('kruna'), 'kljuc-10', 'Kruna od gvožđa', 'Iron Crown', { keys: 3 })]), say('Sad više ključeva i veći stolovi. Pazi koji lokot otvaraš prvi.', 'Now more keys and bigger tables. Mind which lock you open first.')),
  // grupni lanac (PLAN A13.4): jedan ključ drži cijeli vrh
  ...mixLine(half('grupa pod ključem', [], [lv(TP('tri-vrha'), 'kljuc-11', 'Okovani vrh', 'Chained Summit', { group: 6 }), lv(TP('blizanci'), 'kljuc-12', 'Gvozdeni obruč', 'Iron Ring', { group: 10 }), lv(TP('kruna'), 'kljuc-13', 'Kovačev majstorski rad', "The Smith's Masterpiece", { group: 6, keys: 1 })]), say('Vidiš cijeli vrh pod lokotima iste boje? Jedan ključ ih sve otvara. Nađi ga i cijela grupa se oslobodi odjednom.', 'See the whole peak under padlocks of one colour? One key opens them all. Find it and the whole group breaks free at once.')),
];

log(' 3. Ledeno jezero (led)');
const pk3 = [
  ...half('led', [], [lv(TP('tri-vrha'), 'led-1', 'Inje', 'Hoarfrost', { ice: 3 }), lv(TP('brezuljci'), 'led-2', 'Smrznuti brežuljci', 'Frozen Hills', { ice: 3 }), lv(TP('stit'), 'led-3', 'Ledeni štit', 'Ice Shield', { ice: 4 }), lv(TP('blizanci'), 'led-4', 'Ledeni blizanci', 'Ice Twins', { ice: 5 }), lv(TP('cetiri'), 'led-5', 'Četiri sante', 'Four Floes', { ice: 6 })]),
  ...mixLine(half('led + ključ', [], [lv(TP('dolina'), 'led-6', 'Smrznuta brava', 'Frozen Lock', { ice: 4, keys: 1 }), lv(TP('greben'), 'led-7', 'Ledeni greben', 'Icy Ridge', { ice: 4, keys: 1 }), lv(TP('lanac'), 'led-8', 'Okovano jezero', 'Chained Lake', { ice: 5, keys: 2 }), lv(TP('kruna'), 'led-9', 'Kristalna kruna', 'Crystal Crown', { ice: 5, keys: 1 }), lv(TP('gigant'), 'led-10', 'Ledeni gigant', 'Ice Giant', { ice: 6, keys: 2 })]), MIX),
];

log(' 4. Zlatni rudnik (zlatna karta)');
const pk4 = [
  ...half('zlato', [], [lv(TP('brezuljci'), 'zlato-1', 'Prvi grumen', 'First Nugget', { gold: 2 }), lv(TP('dolina'), 'zlato-2', 'Zlatna dolina', 'Golden Valley', { gold: 3 }), lv(TP('tri-vrha'), 'zlato-3', 'Tri žile', 'Three Veins', { gold: 3 }), lv(TP('stit'), 'zlato-4', 'Zlatni štit', 'Golden Shield', { gold: 4 }), lv(TP('cetiri'), 'zlato-5', 'Četiri okna', 'Four Shafts', { gold: 4 })]),
  ...mixLine(half('zlato + led + ključ', [], [lv(TP('blizanci'), 'zlato-6', 'Smrznuto zlato', 'Frozen Gold', { gold: 3, ice: 3 }), lv(TP('greben'), 'zlato-7', 'Zaključani trezor', 'Locked Vault', { gold: 3, keys: 1 }), lv(TP('lanac'), 'zlato-8', 'Rudarski lanac', "Miner's Chain", { gold: 2, ice: 3, keys: 1 }), lv(TP('kruna'), 'zlato-9', 'Zlatna kruna', 'Golden Crown', { gold: 3, ice: 4, keys: 1 }), lv(TP('gigant'), 'zlato-10', 'Planina zlata', 'Mountain of Gold', { gold: 4, ice: 4, keys: 2 })]), MIX),
];

log(' 5. Zelena dolina (Golf)');
const pk5 = [
  ...half('golf', ['golf-1'], [G('livada'), G('stepenice'), G('brdo'), G('jaruga')]),
  ...mixLine(half('golf + prepreke', [], [lv(G('klasik'), 'golf-6', 'Pastirov ključ', "Shepherd's Key", { keys: 1, gold: 2 }), lv(G('zubi'), 'golf-7', 'Mrazni zupci', 'Frosty Teeth', { ice: 3 }), lv(G('sirok'), 'golf-8', 'Zlatno polje', 'Golden Field', { gold: 3, ice: 2 }), lv(G('visoki'), 'golf-9', 'Smrznuta trava', 'Frozen Grass', { ice: 3, keys: 1 }), lv(G('tornjevi'), 'golf-10', 'Tornjevi doline', 'Valley Towers', { keys: 1, ice: 2, gold: 2 })]), say('I u Golfu rade ključevi, led i zlato. Isto pravilo, druge livade.', 'Keys, ice and gold work in Golf too. Same rules, different meadows.')),
];

log(' 6. Sahat-kula (sat)');
const pk6 = [
  ...half('sat', [], [lv(TP('tri-vrha'), 'sat-1', 'Tik-tak', 'Tick-Tock', { clocks: 2 }), lv(G('livada'), 'sat-2', 'Livada sati', 'Meadow of Hours', { clocks: 2 }), lv(TP('dolina'), 'sat-3', 'Sunčani sat', 'Sundial', { clocks: 3 }), lv(G('brdo'), 'sat-4', 'Pješčani sat', 'Hourglass', { clocks: 3 }), lv(TP('cetiri'), 'sat-5', 'Četiri kazaljke', 'Four Hands', { clocks: 4 })]),
  ...mixLine(half('sat + sve prije', ['obst-ice'], [lv(TP('blizanci'), 'sat-7', 'Smrznuto vrijeme', 'Frozen Time', { clocks: 2, ice: 3, keys: 1 }), lv(G('osam'), 'sat-8', 'Osam sati', 'Eight Hours', { clocks: 2, gold: 2, keys: 1 }), lv(TP('greben'), 'sat-9', 'Ponoć na grebenu', 'Midnight on the Ridge', { clocks: 2, ice: 3, gold: 2 }), lv(G('tornjevi'), 'sat-10', 'Sahat-kula', 'Clock Tower', { clocks: 3, ice: 3, keys: 1, gold: 1 })]), MIX),
];

log(' 7. Kraljevska riznica (lokot boje)');
const pk7 = [
  ...half('lokot', [], [lv(TP('brezuljci'), 'lokot-1', 'Crveni lokot', 'Red Padlock', { locks: 1 }), lv(TP('tri-vrha'), 'lokot-2', 'Crno i crveno', 'Red and Black', { locks: 2 }), lv(G('klasik'), 'lokot-3', 'Riznica', 'The Treasury', { locks: 2 }), lv(TP('stit'), 'lokot-4', 'Tri brave', 'Three Locks', { locks: 3 }), lv(G('stepenice'), 'lokot-5', 'Stepenice riznice', 'Treasury Stairs', { locks: 3 })]),
  ...mixLine(half('lokot + sve prije', ['obst-locks'], [lv(TP('kruna'), 'lokot-7', 'Kraljevska kruna', 'Royal Crown', { locks: 2, ice: 2, gold: 2 }), lv(G('visoki'), 'lokot-8', 'Čuvar riznice', 'Treasury Guard', { locks: 2, keys: 1, clocks: 1 }), lv(TP('lanac'), 'lokot-9', 'Lanac brava', 'Chain of Locks', { locks: 2, ice: 3, keys: 1 }), lv(TP('gigant'), 'lokot-10', 'Velika riznica', 'Great Treasury', { locks: 3, ice: 2, clocks: 2, gold: 1 })]), MIX),
];

log(' 8. Kamena piramida (Piramida)');
const pk8 = [
  ...half('piramida', ['pyramid-1'], [P('mala'), P('dijamant'), P('sest'), P('krnja')]),
  ...mixLine(half('piramida + prepreke', [], [lv(P('obrnuta'), 'pir-6', 'Smrznuta piramida', 'Frozen Pyramid', { ice: 2, gold: 2 }), lv(P('blizanke'), 'pir-7', 'Sestre piramide', 'Sister Pyramids', { clocks: 2, locks: 1 }), lv(P('velika'), 'pir-8', 'Faraonova riznica', "Pharaoh's Treasury", { ice: 3, locks: 1, gold: 1 }), lv(P('dvorci'), 'pir-9', 'Dvorci u pijesku', 'Castles in the Sand', { ice: 2, clocks: 2 }), lv(P('hram'), 'pir-10', 'Hram sunca', 'Sun Temple', { locks: 2, gold: 2, ice: 2 })]), say('Led, lokoti i satovi rade i u piramidi. Par i dalje mora dati 13.', 'Ice, padlocks and clocks work in the pyramid too. A pair still has to make 13.')),
];

log(' 9. Barutana (bomba)');
const pk9 = [
  ...half('bomba', [], [lv(TP('tri-vrha'), 'bomba-1', 'Fitilj', 'The Fuse', { bombs: 1 }), lv(G('livada'), 'bomba-2', 'Iskra u travi', 'Spark in the Grass', { bombs: 1 }), lv(TP('dolina'), 'bomba-3', 'Dva fitilja', 'Two Fuses', { bombs: 2 }), lv(P('velika'), 'bomba-4', 'Barutna piramida', 'Powder Pyramid', { bombs: 2 }), lv(TP('cetiri'), 'bomba-5', 'Vatromet', 'Fireworks', { bombs: 3 })]),
  ...mixLine(half('bomba + sve prije', [], [lv(TP('blizanci'), 'bomba-6', 'Ledeni barut', 'Icy Powder', { bombs: 2, ice: 2, keys: 1 }), lv(G('tornjevi'), 'bomba-7', 'Barutni tornjevi', 'Powder Towers', { bombs: 2, locks: 1, gold: 1 }), lv(TP('kruna'), 'bomba-8', 'Plamena kruna', 'Flaming Crown', { bombs: 2, ice: 3, clocks: 1 }), lv(P('dvorci'), 'bomba-9', 'Opsada dvoraca', 'Siege of Castles', { bombs: 2, locks: 1, ice: 2 }), lv(TP('gigant'), 'bomba-10', 'Lavina', 'Avalanche', { bombs: 3, ice: 2, keys: 1, gold: 1 })]), MIX),
];

log(' 10. Sajam čuda (džoker)');
const pk10 = [
  ...half('džoker', [], [lv(TP('brezuljci'), 'dzoker-1', 'Džoker', 'The Joker', { wild: true }), lv(G('brdo'), 'dzoker-2', 'Džoker na brdu', 'Joker on the Hill', { wild: true }), lv(P('sest'), 'dzoker-3', 'Džoker u piramidi', 'Joker in the Pyramid', { wild: true }), lv(TP('stit'), 'dzoker-4', 'Džokerov štit', "Joker's Shield", { wild: true }), lv(G('osam'), 'dzoker-5', 'Osam staza i džoker', 'Eight Lanes and a Joker', { wild: true })]),
  ...mixLine(half('džoker + sve', ['obst-bombs', 'obst-pyramid'], [lv(TP('lanac'), 'dzoker-8', 'Sajamski lanac', 'Fair Chain', { wild: true, ice: 3, bombs: 1, keys: 1 }), lv(G('visoki'), 'dzoker-9', 'Šator čuda', 'Tent of Wonders', { wild: true, locks: 2, clocks: 2, gold: 1 }), lv(TP('kruna'), 'dzoker-10', 'Sve odjednom', 'Everything at Once', { wild: true, ice: 2, bombs: 2, locks: 1, keys: 1, gold: 1 })]), MIX),
];

log(' 11. Krov svijeta (sve + brži sat)');
const pk11 = peaksChapter('krov', ROOF_SHAPES, generated);

LEVEL_LINES['c-krov-vrh'] = [say('Ovo je to, putniče. Najviši vrh. Upali zadnju vatru i proljeće je naše!', 'This is it, traveller. The highest peak. Light the last fire and spring is ours!')];

const peaks: Campaign = {
  id: 'peaks-vrhovi',
  game: 'peaks',
  // 2 (2026-11-30): poglavlje po novoj stvari (prepreka ili način), 1–5 samo novo, 6–10 mješavina
  // 4 (2026-12-06; JSON v10 je ručno podignut za proto-3): Kovačnica 11–13, grupni lanac (PLAN A13.4)
  version: 5, // 5: lokot umjesto lanca u tekstovima (PLAN A15.2)
  name: peaksFirst.name,
  guide: CAMPAIGN_GUIDES.peaks,
  chapters: withUnlocks([
    chapter('prvi-uspon', peaksFirst.chapters[0]!.name, pk1, peaksFirst.chapters[0]!.intro ?? [say('Karta za jedan veća ili manja od karte na odlagalištu. K i A se vežu.', 'One card higher or lower than the pile. K and A connect.')], [say('Vatre na prvim vrhovima gore! A tek smo počeli.', 'Fires burn on the first peaks! And we have only just begun.')], { coins: 150, xp: 80, hints: 2 }),
    chapter(
      'kovacnica',
      t('Kovačnica', 'The Forge'),
      pk2,
      [
        show('key', 'Vidiš ovaj lokot? Karta sa lokotom je zaključana, ne možeš je uzeti.', 'See this padlock? A padlocked card is locked, you cannot take it.'),
        say('Negdje na stolu je ključ iste boje. Odigraj ga kao običnu kartu i lokoti te boje se otvore.', 'Somewhere on the table is a key of the same colour. Play it like a normal card and the padlocks of that colour open.'),
        say('Prvih pet nivoa vježbamo samo ključeve. Poslije ih bude više, na većim stolovima.', 'For the first five levels we practise only keys. Then there will be more of them, on bigger tables.'),
      ],
      [say('Kovač bi bio ponosan. Nijedan lokot te nije zaustavio.', 'The smith would be proud. Not one padlock stopped you.')],
      { coins: 200, xp: 100, hints: 2 },
    ),
    chapter(
      'ledeno-jezero',
      t('Ledeno jezero', 'Frozen Lake'),
      pk3,
      [
        show('ice', 'Brrr. Ova karta je zaleđena. Dok je pod ledom, ne možeš je odigrati.', 'Brrr. This card is frozen. While it is under ice, you cannot play it.'),
        say('Svaka karta koju uzmeš sa stola otopi po jedan sloj leda na svim zaleđenim kartama. Debeli led treba dvije.', 'Every card you take from the table melts one layer of ice on all frozen cards. Thick ice needs two.'),
        say('Prvo samo led, a od šestog nivoa led i ključevi zajedno.', 'First only ice, and from the sixth level ice and keys together.'),
      ],
      [say('Jezero se otopilo, a ribe su ti mahale. Mislim da su mahale.', 'The lake has thawed, and the fish waved at you. I think they waved.')],
      { coins: 220, xp: 110, hints: 3 },
    ),
    chapter(
      'zlatni-rudnik',
      t('Zlatni rudnik', 'Gold Mine'),
      pk4,
      [
        show('gold', 'Zlatna karta! Igra se kao svaka druga, ali kad je odigraš, dobiješ dodatne bodove.', 'A gold card! It plays like any other, but when you play it, you get bonus points.'),
        say('Ne žuri na nju odmah. Ponekad je bolje sačuvati niz pa uzeti zlato na kraju.', 'Do not rush for it. Sometimes it is better to keep your run going and take the gold at the end.'),
        say('Pet nivoa samo zlato, a onda zlato, led i ključevi.', 'Five levels of just gold, then gold, ice and keys.'),
      ],
      [say('Džepovi puni zlata! Ja sam kompas, ne treba mi ništa. Ali hvala što pitaš.', 'Pockets full of gold! I am a compass, I need nothing. But thanks for asking.')],
      { coins: 300, xp: 120, hints: 3 },
    ),
    chapter(
      'zelena-dolina',
      t('Zelena dolina', 'Green Valley'),
      pk5,
      [
        show('golf', 'Dolje u dolini igra se Golf. Karte su u kolonama i sve su licem gore.', 'Down in the valley they play Golf. The cards are in columns and all face up.'),
        say('Uzimaš samo donju kartu iz kolone, za jedan veću ili manju. Ovdje K i A se ne vežu.', 'You take only the bottom card of a column, one higher or lower. Here K and A do not connect.'),
        say('Prvo čist Golf, a od šestog nivoa i prepreke koje već znaš.', 'First pure Golf, then from the sixth level the obstacles you already know.'),
      ],
      [say('Dolina je opet zelena! Ovce su zadovoljne. Ja isto, iako sam kompas.', 'The valley is green again! The sheep are happy. So am I, even though I am a compass.')],
      { coins: 300, xp: 140, hints: 3 },
    ),
    chapter(
      'sahat-kula',
      t('Sahat-kula', 'Clock Tower'),
      pk6,
      [
        show('clock', 'Karta sa satom! Kad je odigraš, dobiješ nekoliko sekundi više na satu.', 'A card with a clock! When you play it, you get a few extra seconds on the timer.'),
        say('Kad vrijeme curi, potraži sat na stolu. Kazaljke volimo, naravno.', 'When time runs low, look for a clock on the table. We love hands, of course.'),
        say('Pet nivoa samo satovi, pa satovi uz led, ključeve i zlato.', 'Five levels of just clocks, then clocks with ice, keys and gold.'),
      ],
      [say('Sahat-kula opet otkucava. Tik-tak, kao moje srce. Ako ga imam.', 'The clock tower ticks again. Tick-tock, like my heart. If I have one.')],
      { coins: 320, xp: 150, hints: 3 },
    ),
    chapter(
      'kraljevska-riznica',
      t('Kraljevska riznica', 'Royal Treasury'),
      pk7,
      [
        show('lock', 'Lokot u boji! Karta pod njim se otvori tek kad sa stola odigraš toliko karata te boje.', 'A coloured padlock! The card under it opens only once you play that many cards of its colour from the table.'),
        say('Crveni lokot traži srca i karo, crni traži pik i tref. Broj na lokotu kaže koliko još.', 'A red padlock wants hearts and diamonds, a black one wants spades and clubs. The number shows how many more.'),
        say('Prvo samo lokoti, a od šestog nivoa sve što smo naučili.', 'First only padlocks, and from the sixth level everything we have learned.'),
      ],
      [say('Riznica je otvorena! Kralj je rekao da možeš zadržati ključeve. Lijepo od njega.', 'The treasury is open! The king said you may keep the keys. Nice of him.')],
      { coins: 350, xp: 160, hints: 4 },
    ),
    chapter(
      'kamena-piramida',
      t('Kamena piramida', 'Stone Pyramid'),
      pk8,
      [
        show('pyramid', 'Stari graditelji su složili piramidu od karata. Ovdje se karte uzimaju u parovima.', 'Old builders stacked a pyramid of cards. Here cards are taken in pairs.'),
        say('Dvije slobodne karte koje zajedno daju 13 idu sa stola. Kralj vrijedi 13, pa ide sam.', 'Two free cards that add up to 13 leave the table. The king is worth 13, so it goes alone.'),
        say('Pet čistih piramida, a onda piramide sa preprekama.', 'Five pure pyramids, then pyramids with obstacles.'),
      ],
      [say('Piramida je otvorena. Unutra je bila mapa sa još vrhova. Naravno.', 'The pyramid is open. Inside was a map with more peaks. Of course.')],
      { coins: 380, xp: 180, hints: 4 },
    ),
    chapter(
      'barutana',
      t('Barutana', 'Powder House'),
      pk9,
      [
        show('bomb', 'Čuješ li to šištanje? Bomba! Broj na njoj kaže koliko poteza još ima.', 'Hear that hissing? A bomb! The number on it says how many moves are left.'),
        say('Svaki tvoj potez skine jedan. Uzmi bombu prije nule, inače eksplodira i odnese ti bodove.', 'Every move takes one off. Take the bomb before it reaches zero, or it explodes and costs you points.'),
        say('Prvo samo bombe, a onda bombe uz sve ostalo. Drži hladnu glavu.', 'First only bombs, then bombs with everything else. Keep a cool head.'),
      ],
      [say('Nijedna nije pukla! Ja sam se malo tresao, ali to je bio vjetar.', 'Not a single one went off! I shook a little, but that was the wind.')],
      { coins: 420, xp: 200, hints: 4 },
    ),
    chapter(
      'sajam-cuda',
      t('Sajam čuda', 'Fair of Wonders'),
      pk10,
      [
        show('wild', 'Džoker na stolu! Možeš ga uzeti bilo kad, a na njega onda ide bilo koja karta.', 'A joker on the table! You can take it any time, and then any card fits on it.'),
        say('Sačuvaj ga za trenutak kad niz zapne. Džoker spašava i najgori sto.', 'Save it for the moment your run gets stuck. A joker saves even the worst table.'),
        say('Pet nivoa sa džokerom, a onda sve prepreke odjednom. Ovo je generalna proba.', 'Five levels with the joker, then all obstacles at once. This is the dress rehearsal.'),
      ],
      [say('Sajam je bio čudo, a ti si bio najveće. Ostao je još samo jedan vrh.', 'The fair was a wonder, and you were the greatest one. Only one peak remains.')],
      { coins: 450, xp: 220, hints: 5 },
    ),
    chapter(
      'krov-svijeta',
      t('Krov svijeta', 'Roof of the World'),
      pk11,
      [say('Ovdje gore je zrak rijedak, a sat brži. Imaš manje vremena, ali sada znaš sve.', 'Up here the air is thin and the clock is faster. Less time, but now you know everything.'), say('Ključevi, led, zlato, satovi, lokoti, bombe i džokeri. Sve zajedno, na sva tri načina.', 'Keys, ice, gold, clocks, padlocks, bombs and jokers. All together, in all three modes.')],
      [say('Sve vatre gore! Proljeće silazi u dolinu. Hvala ti, putniče. Ja ću... ja ću pokazivati na tebe.', 'All the fires are burning! Spring is coming down to the valley. Thank you, traveller. I will... I will point to you.')],
      { coins: 600, xp: 300, hints: 6 },
    ),
  ]),
};

// ─────────────────────────── Mahjong: poglavlje po novoj stvari ───────────────────────────
//
// Isto pravilo kao Peaks: jedna nova stvar po poglavlju, 1–5 samo ona, 6–10 sa svim dosad naučenim.
// Mahjong pločice poštuju led, zlato, sat i bombu (par se odbija dok je pločica blokirana); ključ, džoker
// i lokot boje se ne koriste (par mora biti od dvije obične pločice, a boja karte nema smisla za pločicu).
// Pravila poglavlja: kraće vrijeme (`mahjong.limitSec`) i manje miješanja (`mahjong.shuffles`).

log(`\nMahjong (${RUNS} partija po rasporedu)`);
const mjFirst = campaignFromLayouts('mahjong', existing)!;
const MG = (k: string) => byId(MAHJONG_GATES, `c-mj-${k}`);
const MV = (k: string) => byId(MAHJONG_GARDEN, `c-mj-${k}`);
const MT = (k: string) => byId(MAHJONG_TOWER, `c-mj-${k}`);
/** Mahjong nivo sa preprekama i/ili izmjenom pravila (nov id). */
const mlv = (s: Shape, id: string, bs: string, en: string, d: Deco, rules?: Record<string, unknown>): Shape => base(s, `mj-${id}`, t(bs, en), d, rules ? { rules } : {});
const FAST = (sec: number) => ({ mahjong: { limitSec: sec } });
const SHUF = (n: number, sec?: number) => ({ mahjong: { shuffles: n, ...(sec ? { limitSec: sec } : {}) } });
const mjHalf = (label: string, shapes: Shape[]) => {
  log(`  ${label}`);
  return peaksChapter(label, shapes, generated);
};
const MJ_MIX = say('Sad sve zajedno. Prvo potraži parove koji otvaraju najviše pločica.', 'Now all together. First look for pairs that free the most tiles.');

log(' 1. Vrata hrama (samo pločice)');
const mj1 = [...mjFirst.chapters[0]!.levels, ...mjHalf('vrata', MAHJONG_GATES)];

log(' 2. Vrt (visoki slojevi)');
const mj2 = [...mjHalf('vrt', [MV('lotos'), MV('leptir'), MV('bambus'), MV('cajanka'), MV('zmaj')]), ...mixLine(mjHalf('kule', [MT('zvono'), MT('kula'), MT('tvrdjava'), MT('ljestve'), MT('zvonik')]), say('Ove kule su visoke. Gornje pločice skidaj prve, one drže sve ispod.', 'These towers are tall. Take the top tiles first, they hold everything below.'))];

log(' 3. Inje (led)');
const mj3 = [
  ...mjHalf('led', [mlv(MV('oblak'), 'led-1', 'Smrznuti oblak', 'Frozen Cloud', { ice: 2 }), mlv(MV('labirint'), 'led-2', 'Ledeni labirint', 'Ice Maze', { ice: 3 }), mlv(MV('vrt-kamena'), 'led-3', 'Inje na kamenu', 'Frost on Stone', { ice: 3 }), mlv(MV('trscak'), 'led-4', 'Smrznuti trščak', 'Frozen Reeds', { ice: 4 }), mlv(MV('sakura'), 'led-5', 'Zimska sakura', 'Winter Sakura', { ice: 4 })]),
  ...mixLine(mjHalf('led + kule', [mlv(MT('planina'), 'led-6', 'Snježna planina', 'Snowy Mountain', { ice: 3 }), mlv(MT('kupola'), 'led-7', 'Ledena kupola', 'Ice Dome', { ice: 4 }), mlv(MT('labud'), 'led-8', 'Labud na ledu', 'Swan on Ice', { ice: 4 }), mlv(MT('zmajevo-gnijezdo'), 'led-9', 'Smrznuto gnijezdo', 'Frozen Nest', { ice: 5 }), mlv(MT('hram-neba'), 'led-10', 'Ledeni hram', 'Ice Temple', { ice: 5 })]), MJ_MIX),
];

log(' 4. Zlatni paviljon (zlatne pločice)');
const mj4 = [
  ...mjHalf('zlato', [mlv(MG('kapija'), 'zlato-1', 'Zlatna kapija', 'Golden Gate', { gold: 2 }), mlv(MG('stepenik'), 'zlato-2', 'Zlatni stepenik', 'Golden Step', { gold: 3 }), mlv(MG('fenjer'), 'zlato-3', 'Zlatni fenjer', 'Golden Lantern', { gold: 3 }), mlv(MG('most'), 'zlato-4', 'Zlatni most', 'Golden Bridge', { gold: 4 }), mlv(MG('ribnjak'), 'zlato-5', 'Zlatne ribice', 'Goldfish Pond', { gold: 4 })]),
  ...mixLine(mjHalf('zlato + led', [mlv(MV('lotos'), 'zlato-6', 'Zlatni lotos', 'Golden Lotus', { gold: 2, ice: 2 }), mlv(MV('leptir'), 'zlato-7', 'Zlatni leptir', 'Golden Butterfly', { gold: 3, ice: 2 }), mlv(MV('bambus'), 'zlato-8', 'Zlato u bambusu', 'Gold in the Bamboo', { gold: 3, ice: 3 }), mlv(MV('cajanka'), 'zlato-9', 'Zlatni čaj', 'Golden Tea', { gold: 3, ice: 3 }), mlv(MV('zmaj'), 'zlato-10', 'Zmajevo blago', "Dragon's Hoard", { gold: 4, ice: 3 })]), MJ_MIX),
];

log(' 5. Vodeni sat (sat, kraće vrijeme)');
const mj5 = [
  ...mjHalf('sat', [mlv(MV('oblak'), 'sat-1', 'Oblak vremena', 'Cloud of Time', { clocks: 2 }, FAST(300)), mlv(MV('labirint'), 'sat-2', 'Vremenski labirint', 'Time Maze', { clocks: 3 }, FAST(300)), mlv(MV('sakura'), 'sat-3', 'Sakura u podne', 'Sakura at Noon', { clocks: 3 }, FAST(300)), mlv(MV('trscak'), 'sat-4', 'Vodeni sat', 'Water Clock', { clocks: 3 }, FAST(300)), mlv(MV('vrt-kamena'), 'sat-5', 'Kameni sat', 'Stone Clock', { clocks: 4 }, FAST(300))]),
  ...mixLine(mjHalf('sat + sve prije', [mlv(MT('zvono'), 'sat-6', 'Zvono podneva', 'Noon Bell', { clocks: 2, ice: 2, gold: 1 }, FAST(300)), mlv(MT('kula'), 'sat-7', 'Sahat-kula', 'Clock Keep', { clocks: 2, gold: 2 }, FAST(300)), mlv(MT('tvrdjava'), 'sat-8', 'Tvrđava vremena', 'Fortress of Time', { clocks: 2, ice: 3 }, FAST(300)), mlv(MT('ljestve'), 'sat-9', 'Ljestve sati', 'Ladder of Hours', { clocks: 3, ice: 2, gold: 2 }, FAST(300)), mlv(MT('zvonik'), 'sat-10', 'Ponoćni zvonik', 'Midnight Bell Tower', { clocks: 3, ice: 3, gold: 2 }, FAST(300))]), MJ_MIX),
];

log(' 6. Tihi hram (manje miješanja)');
const mj6 = [
  ...mjHalf('miješanje', [mlv(MG('pagoda'), 'tiho-1', 'Tiha pagoda', 'Quiet Pagoda', {}, SHUF(1)), mlv(MG('ribnjak'), 'tiho-2', 'Mirni ribnjak', 'Still Pond', {}, SHUF(1)), mlv(MG('most'), 'tiho-3', 'Most tišine', 'Bridge of Silence', {}, SHUF(1)), mlv(MV('cajanka'), 'tiho-4', 'Čajna ceremonija', 'Tea Ceremony', {}, SHUF(0)), mlv(MV('leptir'), 'tiho-5', 'Leptirov let', "Butterfly's Flight", {}, SHUF(0))]),
  ...mixLine(mjHalf('bez miješanja + sve', [mlv(MV('bambus'), 'tiho-6', 'Bambus u magli', 'Bamboo in the Mist', { ice: 2, gold: 2 }, SHUF(0)), mlv(MT('planina'), 'tiho-7', 'Tiha planina', 'Silent Mountain', { ice: 3 }, SHUF(0)), mlv(MV('zmaj'), 'tiho-8', 'Uspavani zmaj', 'Sleeping Dragon', { clocks: 2, gold: 2 }, SHUF(0)), mlv(MT('kupola'), 'tiho-9', 'Kupola tišine', 'Dome of Silence', { ice: 3, clocks: 2 }, SHUF(0)), mlv(MT('labud'), 'tiho-10', 'Labudova pjesma', 'Swan Song', { ice: 3, gold: 2, clocks: 1 }, SHUF(0))]), MJ_MIX),
];

log(' 7. Zmajeva vatra (bomba)');
const mj7 = [
  ...mjHalf('bomba', [mlv(MV('lotos'), 'vatra-1', 'Iskra u lotosu', 'Spark in the Lotus', { bombs: 1 }), mlv(MV('oblak'), 'vatra-2', 'Grmljavina', 'Thunder', { bombs: 1 }), mlv(MV('sakura'), 'vatra-3', 'Vatrena sakura', 'Fire Sakura', { bombs: 2 }), mlv(MV('labirint'), 'vatra-4', 'Labirint fitilja', 'Maze of Fuses', { bombs: 2 }), mlv(MV('zmaj'), 'vatra-5', 'Zmajev dah', "Dragon's Breath", { bombs: 3 })]),
  ...mixLine(mjHalf('bomba + sve', [mlv(MT('zvono'), 'vatra-6', 'Zvono vatre', 'Fire Bell', { bombs: 2, ice: 2 }), mlv(MT('tvrdjava'), 'vatra-7', 'Opsada tvrđave', 'Fortress Siege', { bombs: 2, gold: 2 }), mlv(MT('zmajevo-gnijezdo'), 'vatra-8', 'Zmajevo gnijezdo', "Dragon's Nest", { bombs: 2, ice: 2, clocks: 1 }, SHUF(1)), mlv(MT('kula'), 'vatra-9', 'Gorući toranj', 'Burning Keep', { bombs: 3, ice: 2, gold: 1 }), mlv(MT('kupola'), 'vatra-10', 'Kupola plamena', 'Dome of Flame', { bombs: 3, ice: 3, clocks: 2 }, SHUF(1))]), MJ_MIX),
];

log(' 8. Hram neba (finale)');
const FINAL = { mahjong: { limitSec: 280, shuffles: 1 } };
const mj8 = mjHalf('finale', [
  mlv(MG('pagoda'), 'nebo-1', 'Nebeska pagoda', 'Heavenly Pagoda', { ice: 2, gold: 1, clocks: 1 }, FINAL),
  mlv(MV('oblak'), 'nebo-2', 'Iznad oblaka', 'Above the Clouds', { ice: 2, bombs: 1, clocks: 1 }, FINAL),
  mlv(MV('vrt-kamena'), 'nebo-3', 'Kameni vrt neba', 'Stone Garden of Heaven', { ice: 3, gold: 2, clocks: 1 }, FINAL),
  mlv(MT('ljestve'), 'nebo-4', 'Ljestve do neba', 'Ladder to Heaven', { ice: 2, bombs: 1, gold: 1, clocks: 1 }, FINAL),
  mlv(MV('trscak'), 'nebo-5', 'Nebeski trščak', 'Heavenly Reeds', { ice: 3, bombs: 1, clocks: 2 }, FINAL),
  mlv(MT('planina'), 'nebo-6', 'Sveti vrh', 'Holy Peak', { ice: 3, gold: 2, bombs: 1, clocks: 1 }, FINAL),
  mlv(MT('labud'), 'nebo-7', 'Nebeski labud', 'Heavenly Swan', { ice: 3, bombs: 2, clocks: 2 }, FINAL),
  mlv(MT('zvonik'), 'nebo-8', 'Zvonik neba', 'Bell Tower of Heaven', { ice: 3, gold: 2, bombs: 2, clocks: 1 }, FINAL),
  mlv(MT('zmajevo-gnijezdo'), 'nebo-9', 'Zmajev let', "Dragon's Flight", { ice: 4, bombs: 2, clocks: 2 }, FINAL),
  mlv(MT('hram-neba'), 'nebo-10', 'Hram neba', 'Temple of Heaven', { ice: 4, gold: 2, bombs: 2, clocks: 2 }, FINAL),
]);

if (process.env.COUNT_ONLY) process.exit(0);
const mahjong: Campaign = {
  id: 'mahjong-hram',
  game: 'mahjong',
  // 2 (2026-11-30): poglavlje po novoj stvari (visoki slojevi, led, zlato, sat, manje miješanja, bomba), 1–5 samo novo, 6–10 mješavina
  version: 2,
  name: mjFirst.name,
  guide: CAMPAIGN_GUIDES.mahjong,
  chapters: withUnlocks([
    { ...mjFirst.chapters[0]!, levels: mj1, outro: [say('Vrata su otvorena. Iza njih je vrt koji niko nije vidio sto godina.', 'The gates are open. Behind them is a garden no one has seen for a hundred years.')] },
    chapter(
      'vrt',
      t('Vrt', 'The Garden'),
      mj2,
      [
        show('tower', 'U vrtu su pločice naslagane u više slojeva, kao terase.', 'In the garden the tiles are stacked in layers, like terraces.'),
        say('Pločica je slobodna samo kad ništa ne leži na njoj i kad joj je lijeva ili desna strana prazna.', 'A tile is free only when nothing lies on it and its left or right side is empty.'),
        say('Pet vrtova, pa pet visokih kula. Gledaj odozgo prema dolje.', 'Five gardens, then five tall towers. Look from the top down.'),
      ],
      [say('Vrt miriše kao nekad. Ali zima stiže u hram.', 'The garden smells as it once did. But winter is coming to the temple.')],
      { coins: 250, xp: 120, hints: 3 },
    ),
    chapter(
      'inje',
      t('Inje', 'Hoarfrost'),
      mj3,
      [
        show('ice', 'Inje je okovalo neke pločice. Zaleđenu pločicu ne možeš spojiti.', 'Frost has bound some tiles. You cannot match a frozen tile.'),
        say('Svaki par koji skineš otopi po jedan sloj leda na slobodnim pločicama.', 'Every pair you remove melts one layer of ice on the free tiles.'),
        say('Prvo vrtovi pod injem, a onda i visoke kule.', 'First frosty gardens, then the tall towers too.'),
      ],
      [say('Led se otopio. Proljeće se vraća u hram, korak po korak.', 'The ice has melted. Spring returns to the temple, step by step.')],
      { coins: 280, xp: 140, hints: 3 },
    ),
    chapter(
      'zlatni-paviljon',
      t('Zlatni paviljon', 'Golden Pavilion'),
      mj4,
      [
        show('gold', 'Zlatne pločice! Spoji ih kao i druge, a dobiješ dodatne bodove.', 'Golden tiles! Match them like any other, and you get bonus points.'),
        say('Strpljiv majstor ih ne juri, nego ih uzme kad ga ništa ne košta.', 'A patient master does not chase them, he takes them when it costs nothing.'),
        say('Pet nivoa zlato, a onda zlato i led zajedno.', 'Five levels of gold, then gold and ice together.'),
      ],
      [say('Paviljon sija. I tvoj rezultat, primijetio sam.', 'The pavilion shines. So does your score, I noticed.')],
      { coins: 320, xp: 160, hints: 3 },
    ),
    chapter(
      'vodeni-sat',
      t('Vodeni sat', 'Water Clock'),
      mj5,
      [
        show('clock', 'Hramski vodeni sat curi brže. Imaš manje vremena za svaki raspored.', 'The temple water clock runs faster. You have less time for each layout.'),
        say('Pločica sa satom daje deset sekundi više kad je spojiš. Ne zaboravi na nju.', 'A tile with a clock gives ten extra seconds when you match it. Do not forget it.'),
        say('Prvo samo satovi, a onda satovi uz led i zlato na visokim kulama.', 'First only clocks, then clocks with ice and gold on tall towers.'),
      ],
      [say('Stigao si na vrijeme. Voda u satu se smirila.', 'You made it in time. The water in the clock has calmed.')],
      { coins: 350, xp: 180, hints: 4 },
    ),
    chapter(
      'tihi-hram',
      t('Tihi hram', 'Silent Temple'),
      mj6,
      [
        show('shuffle', 'U tihom hramu se ne miješa često. Ponegdje imaš samo jedno miješanje, a ponegdje nijedno.', 'In the silent temple you do not shuffle often. Sometimes you have one shuffle, sometimes none.'),
        say('Zato prije svakog para pomisli koje pločice on otvara. Pogrešan par te može zaglaviti.', 'So before each pair, think which tiles it frees. The wrong pair can get you stuck.'),
        say('Pet nivoa bez prepreka, samo pažnja. Onda tišina uz led, zlato i satove.', 'Five levels without obstacles, just focus. Then silence with ice, gold and clocks.'),
      ],
      [say('Ni jednom nisi morao miješati? Pravi majstor.', 'Not once did you need to shuffle? A true master.')],
      { coins: 380, xp: 200, hints: 4 },
    ),
    chapter(
      'zmajeva-vatra',
      t('Zmajeva vatra', "Dragon's Fire"),
      mj7,
      [
        show('bomb', 'Zmajeva iskra je pala na pločice. Broj kaže koliko poteza ima dok ne plane.', 'The dragon’s spark fell on the tiles. The number says how many moves until it flares.'),
        say('Odbrojava samo dok je pločica slobodna. Spoji je prije nule, inače gubiš bodove.', 'It counts down only while the tile is free. Match it before zero, or you lose points.'),
        say('Prvo samo iskre, a onda iskre uz sve što znaš.', 'First only sparks, then sparks with everything you know.'),
      ],
      [say('Zmaj je zadovoljan. Rekao je da imaš mirne ruke.', 'The dragon is pleased. He said you have steady hands.')],
      { coins: 420, xp: 220, hints: 5 },
    ),
    chapter(
      'hram-neba',
      t('Hram neba', 'Temple of Heaven'),
      mj8,
      [say('Hram neba je vrh svega. Vremena je malo, a miješanje samo jedno.', 'The Temple of Heaven is the top of everything. Time is short and there is only one shuffle.'), say('Led, zlato, satovi i zmajeve iskre, svi zajedno. Pokaži šta si naučio.', 'Ice, gold, clocks and dragon sparks, all together. Show what you have learned.')],
      [say('Čuješ li? Zvono zvoni. Hram se sjeća svega. I tebe će pamtiti.', 'Do you hear it? The bell is ringing. The temple remembers everything. It will remember you too.')],
      { coins: 600, xp: 300, hints: 6 },
    ),
  ]),
};

// ─────────────────────────── FreeCell: poglavlje po novom pravilu ───────────────────────────
// Prvo poglavlje (Mirna luka, 4 ćelije) je ugrađeno u aplikaciju i ostaje. Svako sljedeće uvodi jedno
// pravilo: 1–5 samo ono, 6–10 ono uz sva dosadašnja. Bot traži rješenje svakog dijeljenja i poreda nivoe
// od kraćeg rješenja ka dužem, pa ciljevi (riješi, preostalo vrijeme, potezi) prate težinu.

log('\nFreeCell (bot traži rješenja)');
const fcStart = STARTER_CAMPAIGNS.freecell;
const KING = { play: { emptyColumn: 'king' } };
const NOUNDO = { play: { undos: 0 } };
const fcHalf = (prefix: string, bs: string, en: string, rules: Record<string, unknown>) => freecellLevels(prefix, bs, en, [{ rules, count: 5 }]);
/** spoji izmjene pravila (play i deal se ne gaze) */
const R = (...parts: Record<string, unknown>[]) => parts.reduce((a, b) => mergeRules(a as never, b) as Record<string, unknown>, {} as Record<string, unknown>);
const FC_MIX = say('Sad sve što si naučio, zajedno. Polako, prvo pogledaj sve kolone.', 'Now everything you have learned, together. Easy, look at all the columns first.');

const freecell: Campaign = {
  ...fcStart,
  // 4 (2026-11-30): poglavlje po novom pravilu (PLAN A8.9); 3 je bila izmjena iz editora
  version: 4,
  chapters: withUnlocks([
    fcStart.chapters[0]!,
    chapter(
      'pristaniste',
      t('Pristanište', 'The Quay'),
      [...fcHalf('fc-kralj', 'Kraljevski vez', 'Royal Mooring', KING), ...mixLine(fcHalf('fc-kralj-b', 'Kraljev pristan', "King's Pier", KING), say('Isto pravilo, teža dijeljenja. Čuvaj praznu kolonu za pravog kralja.', 'Same rule, harder deals. Save the empty column for the right king.'))],
      [
        show('kingColumn', 'Na pristaništu je red: u praznu kolonu sada može samo kralj.', 'There are rules on the quay: only a king may go into an empty column now.'),
        say('Ćelije i dalje primaju bilo koju kartu. Kralja prvo oslobodi, pa mu napravi mjesta.', 'Cells still take any card. Free the king first, then make room for him.'),
        say('Deset brodova, svi po istom pravilu. Zadnji su najteži.', 'Ten ships, all by the same rule. The last ones are the hardest.'),
      ],
      [say('Svi kraljevi su na svojim mjestima. Kraljevski red na pristaništu!', 'Every king is in its place. Royal order on the quay!')],
      { coins: 250, xp: 120, hints: 3 },
    ),
    chapter(
      'pucina',
      t('Pučina', 'Open Sea'),
      [...fcHalf('fc-pucina', 'Pučina', 'Open Sea', NOUNDO), ...mixLine(fcHalf('fc-pucina-b', 'Daleka pučina', 'Far Seas', R(NOUNDO, KING)), FC_MIX)],
      [
        show('noUndo', 'Na pučini nema vraćanja nazad. Dugme za poništavanje je isključeno.', 'Out at sea there is no turning back. The undo button is off.'),
        say('Svaki potez dobro promisli prije nego što ga povučeš. More ne prašta.', 'Think every move through before you make it. The sea does not forgive.'),
        say('Pet brodova bez vraćanja, a onda bez vraćanja uz kraljevu kolonu.', 'Five ships without undo, then without undo plus the king rule.'),
      ],
      [say('Bez ijednog vraćanja! Mornari pričaju o tebi u svakoj luci.', 'Not a single undo! Sailors talk about you in every port.')],
      { coins: 300, xp: 140, hints: 3 },
    ),
    chapter(
      'plima',
      t('Plima', 'High Tide'),
      [...fcHalf('fc-plima3', 'Teretnjak', 'Freighter', { deal: { cells: 3 } }), ...mixLine(fcHalf('fc-plima3-b', 'Visoka plima', 'Spring Tide', R({ deal: { cells: 3 } }, KING, NOUNDO)), FC_MIX)],
      [
        show('cells', 'Plima je odnijela jedan sanduk sa palube. Sad imaš samo tri slobodne ćelije.', 'The tide took one crate off the deck. Now you have only three free cells.'),
        say('Manje ćelija znači manje prostora za odlaganje. Prazne kolone su sada zlata vrijedne.', 'Fewer cells means less room to park cards. Empty columns are worth gold now.'),
        say('Pet nivoa sa tri ćelije, a onda tri ćelije uz sva pravila do sada.', 'Five levels with three cells, then three cells with every rule so far.'),
      ],
      [say('Svi teretnjaci su u luci. Ali na horizontu... jedan brod traži teret po boji.', 'All freighters are in port. But on the horizon... one ship wants cargo by suit.')],
      { coins: 320, xp: 160, hints: 3 },
    ),
    chapter(
      'tovar-po-znaku',
      t('Tovar po znaku', 'Cargo by Suit'),
      [...fcHalf('fc-znak', 'Tovar po znaku', 'Cargo by Suit', { play: { buildBy: 'suit' } }), ...mixLine(fcHalf('fc-znak-b', 'Puni brodovi', 'Full Holds', R({ play: { buildBy: 'suit' } }, { deal: { cells: 3 } }, KING)), FC_MIX)],
      [
        show('suitBuild', 'Ovaj trgovac je izbirljiv: u kolonama slažeš samo isti znak, srce na srce.', 'This merchant is picky: in the columns you build only the same suit, heart on heart.'),
        say('Karta i dalje mora biti za jedan manja. Naizmjenične boje više ne prolaze.', 'A card still has to be one lower. Alternating colours no longer work.'),
        say('Prvo samo slaganje po znaku, a onda uz tri ćelije i kraljevu kolonu.', 'First only building by suit, then with three cells and the king rule.'),
      ],
      [say('Svaki sanduk po svom znaku. Trgovac je plakao od sreće.', 'Every crate by its suit. The merchant wept with joy.')],
      { coins: 360, xp: 180, hints: 4 },
    ),
    chapter(
      'nevrijeme',
      t('Nevrijeme', 'Rough Weather'),
      [...fcHalf('fc-vrijeme', 'Pred nevrijeme', 'Before the Squall', { time: { limitSec: 300 } }), ...mixLine(fcHalf('fc-vrijeme-b', 'U nevremenu', 'In the Squall', R({ time: { limitSec: 300 } }, { deal: { cells: 3 } }, NOUNDO)), FC_MIX)],
      [
        show('clock', 'Nevrijeme stiže brzo. Svaki brod treba isploviti za pet minuta.', 'The squall comes fast. Every ship has to sail within five minutes.'),
        say('Preostale sekunde donose bonus, a jedna zvjezdica traži da završiš na vrijeme.', 'Leftover seconds give a bonus, and one star asks you to finish in time.'),
        say('Prvo samo sat, a onda sat uz tri ćelije i bez vraćanja.', 'First only the clock, then the clock with three cells and no undo.'),
      ],
      [say('Isplovili smo prije oluje. Ali ona dolazi, mornaru. Velika.', 'We sailed out before the storm. But it is coming, sailor. A big one.')],
      { coins: 400, xp: 200, hints: 4 },
    ),
    chapter(
      'oluja',
      t('Oluja', 'The Storm'),
      freecellLevels('fc-oluja3', 'Brod u oluji', 'Ship in the Storm', [
        { rules: R({ deal: { cells: 3 } }, KING, NOUNDO, { play: { buildBy: 'suit' } }), count: 4 },
        { rules: R({ deal: { cells: 3 } }, KING, NOUNDO, { time: { limitSec: 360 } }), count: 3 },
        { rules: R({ deal: { cells: 2 } }, NOUNDO), count: 3 },
      ]),
      [say('Oluja je tu! Tri ćelije, kralj u praznu kolonu, bez vraćanja, a negdje i po znaku.', 'The storm is here! Three cells, king to the empty column, no undo, and sometimes by suit.'), say('Na kraju samo dvije ćelije. Drži kormilo čvrsto, mornaru!', 'At the end only two cells. Hold the helm tight, sailor!')],
      [say('Preživjeli smo oluju! Luka je sigurna. Mornaru, ti si sada kapetan.', 'We survived the storm! The harbour is safe. Sailor, you are a captain now.')],
      { coins: 550, xp: 260, hints: 5 },
    ),
  ]),
};

// ─────────────────────────── Spider: poglavlje po novom pravilu ───────────────────────────
// Prvo poglavlje (Šumski rub, jedna boja) ostaje. Novo: dvije boje, bez vraćanja, kraće vrijeme, četiri boje, finale.
// Nivoi sa istim seedom i pravilima kao prije (sp-granje-1..5, sp-srce-1..5) zadržavaju id, pa napredak ostaje.

log('\nSpider');
const spStart = STARTER_CAMPAIGNS.spider;
const SP_NOUNDO = { play: { undos: 0 } };
const SP_FAST = { time: { limitSec: 600 } };
const SP_MIX = say('Sad sve zajedno. Prvo otkrivaj karte licem dolje, one kriju put.', 'Now all together. Uncover face-down cards first, they hide the way.');

const spider: Campaign = {
  ...spStart,
  // 3 (2026-11-30): poglavlje po novom pravilu (PLAN A8.9)
  version: 3,
  chapters: withUnlocks([
    spStart.chapters[0]!,
    chapter(
      'isprepleteno-granje',
      t('Isprepleteno granje', 'Tangled Branches'),
      [...spiderLevels('sp-granje', 'Granje', 'Branches', 2, 5, (i) => [3 + Math.floor(i / 2), 6]), ...mixLine(spiderLevels('sp-granje-b', 'Gusto granje', 'Thick Branches', 2, 5, (i) => [4 + Math.floor(i / 2), 7]), say('Isto, ali gušće. Složi više nizova prije nego što podijeliš nove karte.', 'The same, but thicker. Build more runs before you deal new cards.'))],
      [
        show('suits2', 'Dublje u šumi grane se prepliću u dvije boje: pik i srce.', 'Deeper in the forest, branches tangle in two suits: spades and hearts.'),
        say('Karte možeš slagati preko bilo kojeg znaka, ali niz od kralja do asa ide samo u jednom znaku.', 'You can stack cards on any suit, but a run from king to ace goes in one suit only.'),
        say('Zato kad možeš, slaži isti znak. Mješovit niz ne možeš pomjeriti odjednom.', 'So when you can, stack the same suit. A mixed run cannot be moved at once.'),
      ],
      [say('Mostovi preko granja stoje! A dalje je gaj u koji se ne vraća.', 'The bridges over the branches hold! And further on is a grove you do not return from.')],
      { coins: 300, xp: 150, hints: 3 },
    ),
    chapter(
      'tamni-gaj',
      t('Tamni gaj', 'Dark Grove'),
      [...spiderLevels('sp-gaj', 'Tamni gaj', 'Dark Grove', 1, 5, (i) => [4 + Math.floor(i / 2), 8], SP_NOUNDO), ...mixLine(spiderLevels('sp-gaj-b', 'Duboki gaj', 'Deep Grove', 2, 5, (i) => [3 + Math.floor(i / 2), 6], SP_NOUNDO), SP_MIX)],
      [
        show('noUndo', 'U tamnom gaju nema vraćanja. Dugme za poništavanje je isključeno.', 'In the dark grove there is no going back. The undo button is off.'),
        say('Prije svakog poteza pogledaj koju kartu on otkriva. Svaki potez se računa.', 'Before each move, see which card it uncovers. Every move counts.'),
        say('Prvo jedna boja bez vraćanja, a onda dvije boje bez vraćanja.', 'First one suit without undo, then two suits without undo.'),
      ],
      [say('Prošao si kroz tamu bez ijednog koraka nazad. Sove su klimnule glavom.', 'You went through the dark without a single step back. The owls nodded.')],
      { coins: 340, xp: 170, hints: 3 },
    ),
    chapter(
      'suton',
      t('Suton', 'Dusk'),
      [...spiderLevels('sp-suton', 'Suton', 'Dusk', 1, 5, (i) => [4 + Math.floor(i / 2), 8], SP_FAST), ...mixLine(spiderLevels('sp-suton-b', 'Mrak pada', 'Nightfall', 2, 5, (i) => [3 + Math.floor(i / 2), 6], R(SP_FAST, SP_NOUNDO)), SP_MIX)],
      [
        show('clock', 'Sunce zalazi. Imaš deset minuta, upola manje nego inače.', 'The sun is setting. You have ten minutes, half the usual time.'),
        say('Brzi potezi su dobri, ali zaglavljen sto je gori od sporog. Nađi ritam.', 'Quick moves are good, but a stuck table is worse than a slow one. Find a rhythm.'),
        say('Prvo jedna boja na brzinu, a onda dvije boje, brzo i bez vraćanja.', 'First one suit in a hurry, then two suits, fast and without undo.'),
      ],
      [say('Stigao si prije mraka. Srce šume je odmah iza onih stabala.', 'You made it before dark. The heart of the forest is just behind those trees.')],
      { coins: 380, xp: 190, hints: 4 },
    ),
    chapter(
      'srce-sume',
      t('Srce šume', 'Heart of the Forest'),
      [...spiderLevels('sp-srce', 'Srce šume', 'Forest Heart', 4, 5, (i) => [2 + Math.floor(i / 3), 5]), ...mixLine(spiderLevels('sp-srce-b', 'Korijenje', 'The Roots', 4, 5, (i) => [2 + Math.floor(i / 3), 5], SP_NOUNDO), SP_MIX)],
      [
        show('suits4', 'U srcu šume sve četiri boje su zapetljane. Ovo je pravi ispit za pletilje.', 'In the heart of the forest all four suits are tangled. This is a real test for weavers.'),
        say('Niz od kralja do asa i dalje mora biti jednog znaka. Sa četiri znaka to je teško, pa slaži pažljivo.', 'A run from king to ace still has to be one suit. With four suits that is hard, so stack carefully.'),
        say('Pet nivoa sa vraćanjem, a onda četiri boje bez vraćanja.', 'Five levels with undo, then four suits without undo.'),
      ],
      [say('Srce šume kuca! Ostala je samo stara kraljica pauka.', 'The heart of the forest beats! Only the old spider queen remains.')],
      { coins: 450, xp: 220, hints: 5 },
    ),
    chapter(
      'kraljica-sume',
      t('Kraljica šume', 'Queen of the Forest'),
      [...spiderLevels('sp-kraljica', 'Kraljičina mreža', "Queen's Web", 2, 4, (i) => [4 + i, 8], R(SP_FAST, SP_NOUNDO)), ...spiderLevels('sp-kraljica-b', 'Kraljičin dvor', "Queen's Court", 4, 6, (i) => [3 + Math.floor(i / 2), 6], R(SP_NOUNDO, { time: { limitSec: 780 } }))],
      [say('Kraljica šume plete najljepše mreže. Bez vraćanja, kraće vrijeme, a na kraju sve četiri boje.', 'The queen of the forest weaves the finest webs. No undo, less time, and at the end all four suits.'), say('Pokaži joj šta si naučio od mene. Ponosna sam na tebe već sada.', 'Show her what you learned from me. I am proud of you already.')],
      [say('Šuma je opet puna puteva. Putnici te pozdravljaju, a ja ti pletem šal. Osam pari naočala ne laže.', 'The forest is full of paths again. Travellers greet you, and I am knitting you a scarf. Eight pairs of glasses do not lie.')],
      { coins: 600, xp: 300, hints: 6 },
    ),
  ]),
};

// ─────────────────────────── Kockice: poglavlje po novom pravilu ───────────────────────────
// Prvo poglavlje (Konačište) je ugrađeno i ostaje. Novo: ulaz (prvi upis bar X), manje poteza, 5 kocki,
// kenta i tri para više vrijede, kratko vrijeme, finale. Bot odigra svaki nivo i predloži ciljeve.

log('\nKockice');
const koStart = STARTER_CAMPAIGNS.kockice;
const KO_MIX = say('Sad sve zajedno. Ne riskiraj kad imaš dobar upis, a kad ga nemaš, bacaj hrabro.', 'Now all together. Do not risk it when you have a good score, and when you do not, roll bravely.');
const kk = (id: string, bs: string, en: string, rules: Record<string, unknown>) => kockiceLevel(`kk-${id}`, t(bs, en), rules);
const OPEN = (n: number) => ({ turns: { openingMin: n } });
const TURNS = (n: number) => ({ turns: { count: n } });
const TARGET = (n: number) => ({ target: { points: n } });
const DICE5 = { dice: { count: 5 } };
const COMBOS = { scoring: { straight: 3000, threePairs: 1500 } };
const FAST_KK = (s: number) => ({ time: { limitSec: s } });

const kockice: Campaign = {
  ...koStart,
  // 3 (2026-11-30): poglavlje po novom pravilu (PLAN A8.9)
  version: 3,
  chapters: withUnlocks([
    koStart.chapters[0]!,
    chapter(
      'krcma',
      t('Krčma', 'The Tavern'),
      [
        kk('krcma-1', 'Prva runda', 'First Round', R(OPEN(300), TARGET(4000))),
        kk('krcma-2', 'Krčmar', 'The Innkeeper', R(OPEN(350), TARGET(4500))),
        kk('krcma-3', 'Puna krčma', 'Full House', R(OPEN(400), TARGET(5000))),
        kk('krcma-4', 'Stari kockar', 'The Old Roller', R(OPEN(450), TARGET(5500))),
        kk('krcma-5', 'Gazdina runda', "The Host's Round", R(OPEN(500), TARGET(6000))),
        ...mixLine(
          [
            kk('krcma-6', 'Pjesma do zore', 'Song till Dawn', R(OPEN(500), TARGET(6500))),
            kk('krcma-7', 'Zdravica', 'The Toast', R(OPEN(500), TARGET(7000))),
            kk('krcma-8', 'Kartaška večer', 'Game Night', R(OPEN(500), TARGET(7500))),
            kk('krcma-9', 'Ponoć', 'Midnight', R(OPEN(500), TARGET(8000))),
            kk('krcma-10', 'Zadnja tura', 'Last Call', R(OPEN(500), TARGET(8500))),
          ],
          say('Isti ulaz, veći cilj. Pazi da prvi upis ne bude premali.', 'Same entry, bigger target. Make sure your first score is not too small.'),
        ),
      ],
      [
        show('opening', 'U krčmi je red: prvi upis mora biti bar onoliko koliko piše, inače se ne broji.', 'The tavern has a rule: your first score must be at least the shown amount, or it does not count.'),
        say('Tri petice, recimo, su 500. Dok ne skupiš toliko u jednom potezu, nastavi bacati.', 'Three fives, for example, are 500. Until you collect that much in one turn, keep rolling.'),
        say('Prvih pet: ulaz raste od 300 do 500. Onda isti ulaz, ali veći cilj.', 'First five: the entry grows from 300 to 500. Then the same entry, but a bigger target.'),
      ],
      [say('Krčmar te časti! Kaže da takvog bacača nije vidio od svoje mladosti.', 'The innkeeper treats you! He says he has not seen such a roller since his youth.')],
      { coins: 250, xp: 120, hints: 3 },
    ),
    chapter(
      'planinski-prolaz',
      t('Planinski prolaz', 'Mountain Pass'),
      [
        kk('prolaz-1', 'Stražar', 'The Guard', R(TURNS(8), TARGET(4000))),
        kk('prolaz-2', 'Kozja staza', 'Goat Path', R(TURNS(8), TARGET(4500))),
        kk('prolaz-3', 'Pastir', 'The Shepherd', R(TURNS(8), TARGET(5000))),
        kk('prolaz-4', 'Uski klanac', 'Narrow Gorge', R(TURNS(7), TARGET(4500))),
        kk('prolaz-5', 'Sedlo', 'The Saddle', R(TURNS(7), TARGET(5000))),
        ...mixLine(
          [
            kk('prolaz-6', 'Trgovac', 'The Merchant', R(TURNS(8), OPEN(350), TARGET(5000))),
            kk('prolaz-7', 'Mudrac', 'The Sage', R(TURNS(7), OPEN(400), TARGET(5000))),
            kk('prolaz-8', 'Snježni prevoj', 'Snowy Col', R(TURNS(7), OPEN(500), TARGET(5500))),
            kk('prolaz-9', 'Orlovo gnijezdo', "Eagle's Nest", R(TURNS(6), OPEN(350), TARGET(4500))),
            kk('prolaz-10', 'Vođa karavana', 'Caravan Master', R(TURNS(6), OPEN(500), TARGET(5000))),
          ],
          KO_MIX,
        ),
      ],
      [
        show('dice6', 'Planinski prolaz je kratak: imaš manje poteza do cilja.', 'The mountain pass is short: you have fewer turns to reach the target.'),
        say('Svaki potez mora nešto donijeti. Ponekad je bolje upisati manje nego izgubiti sve.', 'Every turn has to bring something. Sometimes it is better to score less than to lose it all.'),
        say('Prvo samo manje poteza, a onda manje poteza i ulaz zajedno.', 'First only fewer turns, then fewer turns and the entry together.'),
      ],
      [say('Prošli smo prolaz! A iza njega... pijesak, dokle pogled seže.', 'We made it through the pass! And beyond it... sand, as far as the eye can see.')],
      { coins: 280, xp: 140, hints: 3 },
    ),
    chapter(
      'pustinja',
      t('Pustinja', 'The Desert'),
      [
        kk('pijesak-1', 'Dina', 'The Dune', R(DICE5, TARGET(3000))),
        kk('pijesak-2', 'Oaza', 'The Oasis', R(DICE5, TARGET(3500))),
        kk('pijesak-3', 'Fatamorgana', 'Mirage', R(DICE5, TARGET(4000))),
        kk('pijesak-4', 'Karavan deva', 'Camel Caravan', R(DICE5, TARGET(4500))),
        kk('pijesak-5', 'Pješčana oluja', 'Sandstorm', R(DICE5, TARGET(5000))),
        ...mixLine(
          [
            kk('pijesak-6', 'Bunar', 'The Well', R(DICE5, OPEN(350), TARGET(4000))),
            kk('pijesak-7', 'Zvijezde pustinje', 'Desert Stars', R(DICE5, TURNS(8), TARGET(3500))),
            kk('pijesak-8', 'Vrela dina', 'Hot Dune', R(DICE5, OPEN(400), TURNS(8), TARGET(3500))),
            kk('pijesak-9', 'Žedni put', 'Thirsty Road', R(DICE5, OPEN(500), TARGET(4500))),
            kk('pijesak-10', 'Kraj pustinje', "Desert's End", R(DICE5, OPEN(500), TURNS(8), TARGET(4000))),
          ],
          KO_MIX,
        ),
      ],
      [
        show('dice5', 'Vjetar je u pustinji odnio jednu kocku. Ovdje bacaš samo pet.', 'In the desert the wind took one die. Here you roll only five.'),
        say('Sa pet kocki nema kente ni tri para, a tri iste se teže skupe. Ciljevi su zato manji.', 'With five dice there is no straight or three pairs, and three of a kind is harder. So the targets are lower.'),
        say('Pet nivoa sa pet kocki, a onda pet kocki uz ulaz i manje poteza.', 'Five levels with five dice, then five dice with the entry and fewer turns.'),
      ],
      [say('Oaza na vidiku! A tamo, na sajmu, kenta vrijedi zlata.', 'An oasis in sight! And over there, at the fair, a straight is worth gold.')],
      { coins: 320, xp: 160, hints: 3 },
    ),
    chapter(
      'sajam',
      t('Sajam', 'The Fair'),
      [
        kk('sajam-1', 'Šarena tezga', 'Colourful Stall', R(COMBOS, TARGET(6000))),
        kk('sajam-2', 'Lončar', 'The Potter', R(COMBOS, TARGET(6500))),
        kk('sajam-3', 'Kovač', 'The Smith', R(COMBOS, TARGET(7000))),
        kk('sajam-4', 'Žongler', 'The Juggler', R(COMBOS, TARGET(7500))),
        kk('sajam-5', 'Glavni trg', 'Main Square', R(COMBOS, TARGET(8000))),
        ...mixLine(
          [
            kk('sajam-6', 'Sajamska vaga', 'Fair Scales', R(COMBOS, OPEN(400), TARGET(7000))),
            kk('sajam-7', 'Ringišpil', 'Merry-go-round', R(COMBOS, TURNS(8), TARGET(6500))),
            kk('sajam-8', 'Bubnjari', 'The Drummers', R(COMBOS, OPEN(500), TURNS(8), TARGET(6500))),
            kk('sajam-9', 'Vatromet', 'Fireworks', R(COMBOS, OPEN(500), TARGET(8000))),
            kk('sajam-10', 'Sajamska noć', 'Fair Night', R(COMBOS, OPEN(500), TURNS(8), TARGET(7500))),
          ],
          KO_MIX,
        ),
      ],
      [
        show('straight', 'Na sajmu kenta (1–6) vrijedi 3.000, a tri para 1.500. Dvostruko više nego inače!', 'At the fair a straight (1–6) is worth 3,000, and three pairs 1,500. Double the usual!'),
        say('Kad vidiš četiri različite, vrijedi bacati dalje. Ciljevi su veći, ali i nagrade.', 'When you see four different faces, it is worth rolling on. The targets are bigger, but so are the rewards.'),
        say('Pet nivoa sajma, a onda sajam uz ulaz i manje poteza.', 'Five fair levels, then the fair with the entry and fewer turns.'),
      ],
      [say('Sajam je tvoj! Prodavci su te zapamtili. I to po dobrom, mislim.', 'The fair is yours! The merchants remember you. In a good way, I think.')],
      { coins: 360, xp: 180, hints: 4 },
    ),
    chapter(
      'brzi-pazar',
      t('Brzi pazar', 'Quick Market'),
      [
        kk('pazar-1', 'Jutarnji pazar', 'Morning Market', R(FAST_KK(150), TARGET(4500))),
        kk('pazar-2', 'Gužva', 'The Crowd', R(FAST_KK(140), TARGET(5000))),
        kk('pazar-3', 'Cjenkanje', 'Haggling', R(FAST_KK(130), TARGET(5000))),
        kk('pazar-4', 'Podne', 'Noon', R(FAST_KK(120), TARGET(5000))),
        kk('pazar-5', 'Zatvaranje', 'Closing Time', R(FAST_KK(120), TARGET(5500))),
        ...mixLine(
          [
            kk('pazar-6', 'Brza tezga', 'Quick Stall', R(FAST_KK(130), OPEN(400), TARGET(5000))),
            kk('pazar-7', 'Trka na pazaru', 'Market Dash', R(FAST_KK(120), TURNS(8), TARGET(4500))),
            kk('pazar-8', 'Pijesak u satu', 'Sand in the Glass', R(FAST_KK(120), DICE5, TARGET(3500))),
            kk('pazar-9', 'Sajamska žurba', 'Fair Rush', R(FAST_KK(120), COMBOS, OPEN(400), TARGET(6000))),
            kk('pazar-10', 'Zadnji kupac', 'Last Customer', R(FAST_KK(110), OPEN(500), TURNS(8), TARGET(5000))),
          ],
          KO_MIX,
        ),
      ],
      [
        show('clock', 'Pazar se brzo zatvara. Imaš svega dvije minute za cijelu partiju.', 'The market closes fast. You have only two minutes for the whole game.'),
        say('Ne razmišljaj predugo. Prvi dobar upis je često i najbolji.', 'Do not think too long. The first good score is often the best one.'),
        say('Prvo samo sat, a onda sat uz sve što smo naučili.', 'First only the clock, then the clock with everything we have learned.'),
      ],
      [say('Stigao si prije zatvaranja! Još samo vrh puta, gdje igraju najbolji.', 'You made it before closing! Only the top of the road is left, where the best play.')],
      { coins: 400, xp: 200, hints: 4 },
    ),
    chapter(
      'kraj-puta',
      t('Kraj puta', "Road's End"),
      [
        kk('kraj-1', 'Kapija grada', 'City Gate', R(OPEN(500), TURNS(8), TARGET(6000))),
        kk('kraj-2', 'Gradski trg', 'Town Square', R(COMBOS, OPEN(500), TURNS(8), TARGET(7000))),
        kk('kraj-3', 'Tvrđava', 'The Fortress', R(DICE5, OPEN(500), TURNS(8), TARGET(4500))),
        kk('kraj-4', 'Kraljev stol', "King's Table", R(OPEN(500), TURNS(7), TARGET(6000))),
        kk('kraj-5', 'Dvorana', 'The Hall', R(FAST_KK(150), COMBOS, OPEN(500), TARGET(8000))),
        kk('kraj-6', 'Kraljica', 'The Queen', R(OPEN(500), TURNS(7), TARGET(6500))),
        kk('kraj-7', 'Kralj', 'The King', R(COMBOS, OPEN(500), TURNS(7), TARGET(7500))),
        kk('kraj-8', 'Riznica', 'The Treasury', R(DICE5, OPEN(500), TURNS(7), TARGET(4500))),
        kk('kraj-9', 'Prijestolje', 'The Throne', R(FAST_KK(120), OPEN(500), TURNS(8), TARGET(6500))),
        kk('kraj-10', 'Šampion karavana', 'Caravan Champion', R(OPEN(500), TURNS(8), TARGET(10000))),
      ],
      [say('Kraj puta! Ovdje igraju šampioni: ulaz 500, manje poteza, a negdje i pet kocki ili sat.', 'The end of the road! Champions play here: entry 500, fewer turns, and sometimes five dice or a clock.'), say('Zadnji nivo je pravi ispit: 10.000 u osam poteza.', 'The last level is the real test: 10,000 in eight turns.')],
      [say('Šampion karavana! A ja i dalje kažem: sljedeća je šestica.', 'Caravan champion! And I still say: the next one is a six.')],
      { coins: 550, xp: 260, hints: 5 },
    ),
  ]),
};

// ─────────────────────────── Spin Yamb: poglavlje po novom pravilu ───────────────────────────
// Prvo poglavlje (Livada) je ugrađeno i ostaje. Novo: manje zadržanih rolni, manje vrtnji (sa umanjenjem),
// džoker simbol, Klasik (cilj je minimum, runda traje do kraja), kraća runda, finale.

log('\nSpin Yamb');
const syStart = STARTER_CAMPAIGNS.spinyamb;
const inc = SPINYAMB_DEFAULT_RULES.rounds.goalIncreasePercent;
const ROUNDS = (n: number, goalBase?: number) => ({ rounds: { count: n, goalIncreasePercent: inc.slice(0, n), ...(goalBase ? { goalBase } : {}) } });
const HOLD = (n: number) => ({ hold: { maxHeldReels: n } });
const ROLLS2 = { rolls: { maxRolls: 2, penaltyPercentByRoll: [0, 30] } };
const WILD = { reels: { wild: { enabled: true } } };
const CLASSIC = { rounds: { goalEndsRound: false } };
const SHORT = (s: number) => ({ timer: { roundSec: s } });
const sy = (id: string, bs: string, en: string, rules: Record<string, unknown>) => spinLevel(`sy-${id}`, t(bs, en), rules);
const SY_MIX = say('Sad sve zajedno. Prvo potraži kombinaciju koja nosi najviše bodova.', 'Now all together. First look for the combination worth the most points.');

const spinyamb: Campaign = {
  ...syStart,
  // 3 (2026-11-30): poglavlje po novom pravilu (PLAN A8.9)
  version: 3,
  chapters: withUnlocks([
    syStart.chapters[0]!,
    chapter(
      'vjetrovito-brdo',
      t('Vjetrovito brdo', 'Windy Hill'),
      [
        sy('vjetar-1', 'Povjetarac', 'Breeze', R(ROUNDS(3), HOLD(3))),
        sy('vjetar-2', 'Udar vjetra', 'Gust', R(ROUNDS(4), HOLD(3))),
        sy('vjetar-3', 'Vrtlog', 'Whirl', R(ROUNDS(4), HOLD(2))),
        sy('vjetar-4', 'Bura', 'Gale', R(ROUNDS(5), HOLD(2))),
        sy('vjetar-5', 'Košava', 'Gust Wind', R(ROUNDS(5, 220_000), HOLD(2))),
        ...mixLine(
          [
            sy('vjetar-6', 'Zmaj na vjetru', 'Kite in the Wind', R(ROUNDS(4, 220_000), HOLD(2))),
            sy('vjetar-7', 'Visoko', 'Up High', R(ROUNDS(5, 230_000), HOLD(2))),
            sy('vjetar-8', 'Iznad oblaka', 'Above the Clouds', R(ROUNDS(5, 240_000), HOLD(2))),
            sy('vjetar-9', 'Vjetrenjača', 'Windmill', R(ROUNDS(5, 250_000), HOLD(1))),
            sy('vjetar-10', 'Najviši let', 'Highest Flight', R(ROUNDS(5, 260_000), HOLD(2))),
          ],
          say('Isti vjetar, viši ciljevi. Zadrži samo rolne koje grade najbolju kombinaciju.', 'Same wind, higher goals. Hold only the reels that build the best combination.'),
        ),
      ],
      [
        show('reelHold', 'Na brdu vjetar čupa rolne iz ruku. Ne možeš zadržati sve: ovdje samo tri, pa dvije.', 'On the hill the wind tears reels from your hands. You cannot hold them all: here only three, then two.'),
        say('Zadrži one koje već grade kombinaciju, a ostale pusti da se vrte.', 'Hold the ones already building a combination, and let the rest spin.'),
        say('Pet nivoa sa manje zadržavanja, a onda isto, ali sa višim ciljevima.', 'Five levels with less holding, then the same with higher goals.'),
      ],
      [say('Zmajevi lete visoko! A gore se skupljaju oblaci. Kiša stiže.', 'The kites fly high! And clouds gather above. Rain is coming.')],
      { coins: 250, xp: 120, hints: 3 },
    ),
    chapter(
      'kisa',
      t('Kiša', 'The Rain'),
      [
        sy('kisa-1', 'Prve kapi', 'First Drops', R(ROUNDS(3), ROLLS2)),
        sy('kisa-2', 'Rominjanje', 'Drizzle', R(ROUNDS(4), ROLLS2)),
        sy('kisa-3', 'Pljusak', 'Downpour', R(ROUNDS(4), ROLLS2)),
        sy('kisa-4', 'Lokve', 'Puddles', R(ROUNDS(5), ROLLS2)),
        sy('kisa-5', 'Duga', 'Rainbow', R(ROUNDS(5, 220_000), ROLLS2)),
        ...mixLine(
          [
            sy('kisa-6', 'Kiša i vjetar', 'Wind and Rain', R(ROUNDS(4), ROLLS2, HOLD(3))),
            sy('kisa-7', 'Mokri zmaj', 'Wet Kite', R(ROUNDS(5), ROLLS2, HOLD(3))),
            sy('kisa-8', 'Grmljavina', 'Thunder', R(ROUNDS(5, 220_000), ROLLS2, HOLD(2))),
            sy('kisa-9', 'Oluja', 'The Storm', R(ROUNDS(5, 230_000), ROLLS2, HOLD(3))),
            sy('kisa-10', 'Poslije kiše', 'After the Rain', R(ROUNDS(5, 240_000), ROLLS2, HOLD(2))),
          ],
          SY_MIX,
        ),
      ],
      [
        show('spins', 'Po kiši imaš samo dvije vrtnje po potezu, a upis poslije druge vrijedi 30 % manje.', 'In the rain you get only two spins per turn, and a score after the second is worth 30% less.'),
        say('Ako prva vrtnja već donese dobru kombinaciju, upiši je odmah.', 'If the first spin already brings a good combination, score it right away.'),
        say('Prvo samo kiša, a onda kiša i vjetar zajedno.', 'First only rain, then rain and wind together.'),
      ],
      [say('Kiša je stala, a na nebu se pojavila duga. I nešto šareno u rolnama...', 'The rain stopped and a rainbow appeared. And something colourful in the reels...')],
      { coins: 280, xp: 140, hints: 3 },
    ),
    chapter(
      'dugin-zmaj',
      t('Dugin zmaj', 'Rainbow Kite'),
      [
        sy('duga-1', 'Šarena rolna', 'Colourful Reel', R(ROUNDS(3), WILD)),
        sy('duga-2', 'Duga', 'The Rainbow', R(ROUNDS(4), WILD)),
        sy('duga-3', 'Sedam boja', 'Seven Colours', R(ROUNDS(4, 230_000), WILD)),
        sy('duga-4', 'Dugin most', 'Rainbow Bridge', R(ROUNDS(5, 230_000), WILD)),
        sy('duga-5', 'Zlatni kraj duge', "Rainbow's End", R(ROUNDS(5, 250_000), WILD)),
        ...mixLine(
          [
            sy('duga-6', 'Duga u vjetru', 'Rainbow in the Wind', R(ROUNDS(4, 230_000), WILD, HOLD(2))),
            sy('duga-7', 'Duga po kiši', 'Rainbow in the Rain', R(ROUNDS(5, 230_000), WILD, ROLLS2)),
            sy('duga-8', 'Šareni vjetar', 'Colourful Wind', R(ROUNDS(5, 240_000), WILD, HOLD(2), ROLLS2)),
            sy('duga-9', 'Dvostruka duga', 'Double Rainbow', R(ROUNDS(5, 260_000), WILD, HOLD(3), ROLLS2)),
            sy('duga-10', 'Dugin zmaj', 'Rainbow Kite', R(ROUNDS(5, 270_000), WILD, HOLD(2), ROLLS2)),
          ],
          SY_MIX,
        ),
      ],
      [
        show('reelWild', 'Na rolnama se pojavljuje dugin znak. On može biti bilo koji simbol!', 'A rainbow sign appears on the reels. It can be any symbol!'),
        say('Dugin znak pomaže da skupiš tri iste, ful ili jamb. Zato su ciljevi ovdje veći.', 'The rainbow sign helps you get three of a kind, a full house or a yamb. That is why the goals are higher here.'),
        say('Pet nivoa sa dugom, a onda duga uz vjetar i kišu.', 'Five levels with the rainbow, then the rainbow with wind and rain.'),
      ],
      [say('Najšareniji zmaj na festivalu! Sad igramo kao stari majstori: do zadnje sekunde.', 'The most colourful kite at the festival! Now we play like the old masters: to the last second.')],
      { coins: 320, xp: 160, hints: 3 },
    ),
    chapter(
      'stari-majstori',
      t('Stari majstori', 'Old Masters'),
      [
        sy('klasik-1', 'Prvi majstor', 'First Master', R(ROUNDS(3), CLASSIC)),
        sy('klasik-2', 'Strpljenje', 'Patience', R(ROUNDS(4), CLASSIC)),
        sy('klasik-3', 'Do kraja', 'To the End', R(ROUNDS(4, 220_000), CLASSIC)),
        sy('klasik-4', 'Zbir', 'The Sum', R(ROUNDS(5), CLASSIC)),
        sy('klasik-5', 'Majstorski zbir', "Master's Sum", R(ROUNDS(5, 230_000), CLASSIC)),
        ...mixLine(
          [
            sy('klasik-6', 'Majstor vjetra', 'Wind Master', R(ROUNDS(4), CLASSIC, HOLD(2))),
            sy('klasik-7', 'Majstor kiše', 'Rain Master', R(ROUNDS(5), CLASSIC, ROLLS2)),
            sy('klasik-8', 'Majstor duge', 'Rainbow Master', R(ROUNDS(5, 240_000), CLASSIC, WILD, HOLD(2))),
            sy('klasik-9', 'Stari zanat', 'Old Craft', R(ROUNDS(5, 230_000), CLASSIC, HOLD(3), ROLLS2)),
            sy('klasik-10', 'Veliki majstor', 'Grand Master', R(ROUNDS(5, 250_000), CLASSIC, WILD, HOLD(2), ROLLS2)),
          ],
          SY_MIX,
        ),
      ],
      [
        say('Stari majstori igraju Klasik: dostignut cilj ne završava rundu, igra se do kraja vremena.', 'The old masters play Classic: reaching the goal does not end the round, you play until time runs out.'),
        say('Cilj je samo minimum za uspješnu rundu. Zvjezdice traže što veći zbir.', 'The goal is just the minimum for a good round. Stars ask for the biggest total you can get.'),
        say('Prvo čist Klasik, a onda Klasik uz vjetar, kišu i dugu.', 'First pure Classic, then Classic with wind, rain and rainbow.'),
      ],
      [say('Stari majstori su ti klimnuli glavom. To se ne dešava često.', 'The old masters nodded at you. That does not happen often.')],
      { coins: 360, xp: 180, hints: 4 },
    ),
    chapter(
      'brza-runda',
      t('Brza runda', 'Quick Round'),
      [
        sy('brzo-1', 'Brzi vjetar', 'Quick Wind', R(ROUNDS(3), SHORT(24))),
        sy('brzo-2', 'Žurba', 'Hurry', R(ROUNDS(4), SHORT(22))),
        sy('brzo-3', 'Treptaj', 'Blink', R(ROUNDS(4), SHORT(20))),
        sy('brzo-4', 'Munja', 'Lightning', R(ROUNDS(5), SHORT(20))),
        sy('brzo-5', 'Sokol', 'The Falcon', R(ROUNDS(5, 210_000), SHORT(20))),
        ...mixLine(
          [
            sy('brzo-6', 'Brzi vjetar', 'Swift Wind', R(ROUNDS(4), SHORT(20), HOLD(2))),
            sy('brzo-7', 'Brza kiša', 'Swift Rain', R(ROUNDS(5), SHORT(20), ROLLS2)),
            sy('brzo-8', 'Brza duga', 'Swift Rainbow', R(ROUNDS(5, 230_000), SHORT(20), WILD, HOLD(2))),
            sy('brzo-9', 'Brzi majstor', 'Swift Master', R(ROUNDS(5), SHORT(22), CLASSIC, ROLLS2)),
            sy('brzo-10', 'Munjevit let', 'Lightning Flight', R(ROUNDS(5, 230_000), SHORT(20), WILD, HOLD(2), ROLLS2)),
          ],
          SY_MIX,
        ),
      ],
      [
        show('clock', 'Brza runda: svaka runda traje kraće, oko 20 sekundi.', 'Quick round: every round is shorter, about 20 seconds.'),
        say('Vrti odmah i upisuj brzo. Preostale sekunde u Sprintu i dalje donose bonus.', 'Spin right away and score fast. Leftover seconds in Sprint still give a bonus.'),
        say('Prvo samo brze runde, a onda brze runde uz sve što znaš.', 'First only quick rounds, then quick rounds with everything you know.'),
      ],
      [say('Brži od vjetra! Veliki festival počinje, i svi te čekaju.', 'Faster than the wind! The great festival begins, and everyone is waiting for you.')],
      { coins: 400, xp: 200, hints: 4 },
    ),
    chapter(
      'veliki-festival',
      t('Veliki festival', 'Grand Festival'),
      [
        sy('festival-1', 'Otvaranje', 'Opening', R(ROUNDS(5, 240_000), HOLD(2), ROLLS2)),
        sy('festival-2', 'Parada zmajeva', 'Kite Parade', R(ROUNDS(5, 250_000), WILD, HOLD(2))),
        sy('festival-3', 'Majstorski krug', "Masters' Circle", R(ROUNDS(5, 240_000), CLASSIC, HOLD(2), ROLLS2)),
        sy('festival-4', 'Brza parada', 'Quick Parade', R(ROUNDS(5, 230_000), SHORT(20), WILD, ROLLS2)),
        sy('festival-5', 'Nebeski ples', 'Sky Dance', R(ROUNDS(5, 260_000), WILD, HOLD(2), ROLLS2)),
        sy('festival-6', 'Vjetar i duga', 'Wind and Rainbow', R(ROUNDS(5, 260_000), WILD, HOLD(1))),
        sy('festival-7', 'Noćni let', 'Night Flight', R(ROUNDS(5, 250_000), CLASSIC, SHORT(22), HOLD(2))),
        sy('festival-8', 'Zlatna vrpca', 'Golden Ribbon', R(ROUNDS(5, 270_000), WILD, HOLD(2), ROLLS2)),
        sy('festival-9', 'Veliki finale', 'Grand Finale', R(ROUNDS(5, 260_000), SHORT(20), CLASSIC, WILD, ROLLS2)),
        sy('festival-10', 'Kralj neba', 'King of the Sky', R(ROUNDS(5, 280_000), WILD, HOLD(2), ROLLS2, SHORT(22))),
      ],
      [say('Veliki festival! Vjetar, kiša, duga, stari majstori i brze runde, sve na jednom mjestu.', 'The grand festival! Wind, rain, rainbow, old masters and quick rounds, all in one place.'), say('Ovo je let za vrpcu. Pokaži im šta zmaj od papira može!', 'This is the flight for the ribbon. Show them what a paper kite can do!')],
      [say('Najviši zmaj na festivalu! Vrpca je naša. Ja sam... ja sam ponosan zmaj od papira!', 'The highest kite at the festival! The ribbon is ours. I am... I am a proud paper kite!')],
      { coins: 550, xp: 260, hints: 5 },
    ),
  ]),
};

// ─────────────────────────── Padajući blokovi (PLAN A16 faza 4, 2026-12-14) ───────────────────────────
// Prvo poglavlje (Gradilište, samo redovi) je ugrađeno, ostala su po preprekama (kamen, led, zlato,
// ključ i lokot, bomba, finale) u `blocks-campaign.ts`. Ciljeve predloži bot (withGoals).

const blocks: Campaign = {
  ...STARTER_CAMPAIGNS.blocks,
  // verzija +7 dolje je ista kao za ostale igre (ciljevi, boss, teme)
  chapters: withUnlocks(blocksChapters()),
};

// ─────────────────────────── Slagalica (PLAN A17 faza 5, 2026-12-15) ───────────────────────────
// Prvo poglavlje (Radionica, samo linije i bodovi) je ugrađeno, ostala su po preprekama (kamen, led, zlato,
// ključ i lokot, bomba, majstorski ispit) u `blockfit-campaign.ts`. Ograničenje komada i bombu izmjeri bot
// (sa boss pravilom zadnjeg nivoa poglavlja), ciljeve za zvjezdice predloži bot (withGoals).

const BLOCKFIT_BOSS = { boss: { stoneEvery: 4, stones: 2 } };
const blockfitChapters = withUnlocks(blockFitChapters());
const blockfit: Campaign | null = ONLY && !ONLY.has('blockfit') ? null : calibrateBlockFit({ ...STARTER_CAMPAIGNS.blockfit, chapters: blockfitChapters }, Math.min(RUNS, 40), (ci, li) => (ci > 0 && li === blockfitChapters[ci]!.levels.length - 1 ? BLOCKFIT_BOSS : {}));

// ─────────────────────────── Ne ljuti se, Planinska staza (PLAN A16.8 faza 6, 2026-12-16) ───────────────────────────
// Prvo poglavlje (Brdo iznad sela) je ugrađeno, ostala po poljima staze u `ludo-campaign.ts`; ciljeve predloži bot.

const ludo: Campaign = { ...STARTER_CAMPAIGNS.ludo, chapters: withUnlocks([...STARTER_CAMPAIGNS.ludo.chapters, ...ludoChapters()]) };

// ─────────────────────────── Saće, Med za košnicu (PLAN A18.2, 2026-12-16) ───────────────────────────
// Prvo poglavlje (Livada) je ugrađeno, ostala po preprekama u `hexa-campaign.ts`; ograničenje komada izmjeri bot
// (sa osom na zadnjem nivou poglavlja), ciljeve za zvjezdice predloži bot.

const HEXA_BOSS = { boss: { stoneEvery: 4, stones: 1 } };
const hexaChapterList = withUnlocks(hexaChapters());
// generator bez ONLY (ili sa hexa u njemu) računa Saće; ostalo ga preskače (proračun traje)
const hexa: Campaign | null = !ONLY || ONLY.has('hexa') ? calibrateHexa({ ...STARTER_CAMPAIGNS.hexa, chapters: hexaChapterList }, Math.min(RUNS, 30), (ci, li) => (ci > 0 && li === hexaChapterList[ci]!.levels.length - 1 ? HEXA_BOSS : {})) : null;

// ─────────────────────────── Pet u nizu, Turnir kamenčića (PLAN A18.3, 2026-12-16) ───────────────────────────
// Prvo poglavlje (Klupa u parku) je ugrađeno, ostala u `five-campaign.ts`; ciljeve predloži bot.

const five: Campaign = { ...STARTER_CAMPAIGNS.five, chapters: withUnlocks([...STARTER_CAMPAIGNS.five.chapters, ...fiveChapters()]) };

// ─────────────────────────── Iks-oks, Škola iksa i oksa (PLAN A18.4, 2026-12-16) ───────────────────────────
// Prvo poglavlje (Klupa) je ugrađeno, ostala u `tictac-campaign.ts`; ciljeve predloži bot (zagonetke svoje).

const tictac: Campaign = { ...STARTER_CAMPAIGNS.tictac, chapters: withUnlocks([...STARTER_CAMPAIGNS.tictac.chapters, ...tictacChapters()]) };

// ─────────────────────────── ciljevi (model od 2026-12-01) ───────────────────────────
//
// Svaki nivo dobija uslov pobjede (bez `win` = zadani za igru) i tri cilja iz mješavine (bodovi, niz, vrijeme,
// potezi, greške ...), mijenja se od nivoa do nivoa. Od drugog poglavlja: 4. nivo ima jedan obrnut (crveni) cilj
// za zvjezdicu, 9. nivo obrnut uslov pobjede (Peaks i Mahjong: ostavi tačno 2 na stolu; Kockice: ne dostigni cilj).
// Nivoi dobiju verziju 2 (stari replayevi sa prvim modelom ciljeva više ne važe).

const allLayouts = new Map([...existing, ...generated].map((l) => [l.id, l]));
const TWIST_WIN_GAMES = new Set(['peaks', 'mahjong', 'kockice']);

function levelGoals(c: Campaign, l: CampaignLevel, ci: number, li: number): Pick<CampaignLevel, 'win' | 'goals'> {
  // boss nivo nema obrnut cilj (dosta mu je njegovo pravilo)
  const twist: GoalMixOptions['twist'] = ci === 0 || l.boss || c.game === 'ludo' || c.game === 'five' || c.game === 'tictac' ? undefined : li === 3 ? 'star' : li === 8 && TWIST_WIN_GAMES.has(c.game) ? 'win' : undefined;
  // mjesto nivoa u kampanji (0 = prvi, 1 = zadnji): ciljevi rastu od laganih ka težim (2026-12-02)
  const all = c.chapters.flatMap((ch) => ch.levels);
  const level = all.length > 1 ? all.findIndex((x) => x.id === l.id) / (all.length - 1) : 0;
  const opts: GoalMixOptions = { pick: ci * 7 + li, twist, level };
  const cal = `cal2-${l.id}`;
  let sug: { win?: CampaignGoal[]; goals: CampaignGoal[]; summary: string[] };
  if (c.game === 'peaks' || c.game === 'mahjong') {
    const layout = allLayouts.get(l.layoutId ?? '');
    if (!layout) throw new Error(`${l.id}: nema rasporeda ${l.layoutId}`);
    sug = suggestPeaksGoals(PeaksRulesSchema.parse(mergeRules(PEAKS_DEFAULT_RULES, l.rules)), layout, RUNS, cal, opts);
  } else if (c.game === 'freecell') sug = suggestFreeCellGoals(FreeCellRulesSchema.parse(mergeRules(FREECELL_DEFAULT_RULES, l.rules)), l.seed!, 25_000, opts);
  else if (c.game === 'spider') sug = suggestSpiderGoals(SpiderRulesSchema.parse(mergeRules(SPIDER_DEFAULT_RULES, l.rules)), l.seed!, 30, opts);
  else if (c.game === 'kockice') sug = suggestKockiceGoals(KockiceRulesSchema.parse(mergeRules(KOCKICE_DEFAULT_RULES, l.rules)), RUNS, cal, opts);
  else if (c.game === 'blocks') sug = suggestBlocksGoals(BlocksRulesSchema.parse(mergeRules(BLOCKS_DEFAULT_RULES, l.rules)), Math.min(RUNS, 40), cal, opts);
  else if (c.game === 'ludo') sug = ci === 0 ? { goals: l.goals, summary: ['ugrađeno'] } : suggestLudoGoals(l.rules ?? {}, Math.min(RUNS, 40), cal);
  else if (c.game === 'tictac') sug = ci === 0 ? { goals: l.goals, summary: ['ugrađeno'] } : suggestTictacGoals(l.id, l.rules ?? {}, Math.min(RUNS, 16), cal);
  else if (c.game === 'five') sug = ci === 0 ? { goals: l.goals, summary: ['ugrađeno'] } : suggestFiveGoals(l.rules ?? {}, Math.min(RUNS, 24), cal);
  else if (c.game === 'hexa') sug = ci === 0 ? { ...(l.win ? { win: l.win } : {}), goals: l.goals, summary: ['ugrađeno'] } : suggestHexaGoals(withBoosters(HexaRulesSchema.parse(mergeRules(HEXA_DEFAULT_RULES, l.rules)), 'campaign'), Math.min(RUNS, 30), cal, opts);
  else if (c.game === 'blockfit') sug = suggestBlockFitGoals(withBoosters(BlockFitRulesSchema.parse(mergeRules(BLOCKFIT_DEFAULT_RULES, l.rules)), 'campaign'), Math.min(RUNS, 40), cal, opts);
  else sug = suggestSpinYambGoals(SpinYambRulesSchema.parse(mergeRules(SPINYAMB_DEFAULT_RULES, l.rules)), RUNS, cal, opts);
  log(`  ${l.id.padEnd(18)} ${sug.win ? `pobjeda: ${sug.win.map((g) => `${g.metric} ${g.op} ${g.value}`).join(' & ')}  ` : ''}★ ${sug.goals.map((g) => `${g.metric} ${g.op} ${g.value}`).join(' | ')}${twist ? `  (obrnuto: ${twist})` : ''}`);
  return { ...(sug.win ? { win: sug.win } : {}), goals: sug.goals };
}

function withGoals(c: Campaign): Campaign {
  log(`\nCiljevi: ${c.id}`);
  return {
    ...c,
    chapters: c.chapters.map((ch, ci) => ({
      ...ch,
      levels: ch.levels.map((l, li) => {
        const { win: _old, ...rest } = l;
        // boss nivo (PLAN A11) dobija još jednu verziju: pravila su mu se promijenila
        return { ...rest, version: Math.max(2, l.version + 1) + (l.boss ? 1 : 0), ...levelGoals(c, l, ci, li) };
      }),
    })),
  };
}

// ─────────────────────────── boss nivoi (PLAN A11, 2026-12-01) ───────────────────────────
//
// Od drugog poglavlja zadnji nivo je boss: jedno posebno pravilo (engine ga zna), replika vodiča prije nivoa.

const BOSS_RULES: Record<Campaign['game'], Record<string, unknown>> = {
  peaks: { boss: { avalancheSec: 15 } },
  mahjong: { boss: { fog: true } },
  freecell: { boss: { lockedCellUntilHome: 8 } },
  spider: { boss: { autoDealMoves: 25 } },
  kockice: { scoring: { noTriples: true } },
  spinyamb: { boss: { requiredCombo: 'full_house' } },
  blocks: { boss: { riseSec: 25 } },
  blockfit: BLOCKFIT_BOSS,
  ludo: LUDO_BOSS,
  hexa: HEXA_BOSS,
  five: FIVE_BOSS,
  tictac: TICTAC_BOSS,
};

/** tema poglavlja (PLAN A12.3, kampanja kao izlog): poglavlje se igra u kupovnoj temi */
const CHAPTER_THEMES: Record<string, CampaignChapter['theme']> = {
  'ledeno-jezero': 'ice',
  inje: 'ice',
  // PLAN A12.6, talas 1 (2026-12-02): Kovačnica, Proljetna, Mornarska, Šumska
  kovacnica: 'forge',
  'zelena-dolina': 'spring',
  vrt: 'spring',
  'tihi-hram': 'forest',
  pristaniste: 'sailor',
  pucina: 'sailor',
  plima: 'sailor',
  'isprepleteno-granje': 'forest',
  'srce-sume': 'forest',
  krcma: 'forge',
  'vjetrovito-brdo': 'spring',
  // talas 2 (2026-12-02): Zlatna, Sahat-kula, Olujna, Pustinja (i Ledena za planinski prolaz u Kockicama)
  'zlatni-rudnik': 'gold',
  'zlatni-paviljon': 'gold',
  'tovar-po-znaku': 'gold',
  'brzi-pazar': 'gold',
  'sahat-kula': 'clock',
  'vodeni-sat': 'clock',
  'stari-majstori': 'clock',
  nevrijeme: 'storm',
  oluja: 'storm',
  kisa: 'storm',
  'kamena-piramida': 'desert',
  pustinja: 'desert',
  'planinski-prolaz': 'ice',
  // talas 3 (2026-12-02): Vatrena, Festival, Kraljevska, Jesenja, Noćna
  'kraljevska-riznica': 'royal',
  'kraljica-sume': 'royal',
  barutana: 'fire',
  'zmajeva-vatra': 'fire',
  'brza-runda': 'fire',
  'sajam-cuda': 'festival',
  sajam: 'festival',
  'dugin-zmaj': 'festival',
  'veliki-festival': 'festival',
  suton: 'autumn',
  'krov-svijeta': 'night',
  'hram-neba': 'night',
  'tamni-gaj': 'night',
  'kraj-puta': 'night',
};

/** Noćna tema se osvaja završenom kampanjom bilo koje igre: nagrada zadnjeg poglavlja (PLAN A12.6, talas 3) */
const FINALE_THEME: NonNullable<CampaignChapter['reward']['theme']> = 'night';

function withBoss(c: Campaign): Campaign {
  return {
    ...c,
    chapters: c.chapters
      .map((ch) => (CHAPTER_THEMES[ch.id] ? { ...ch, theme: CHAPTER_THEMES[ch.id] } : ch))
      .map((ch, ci, all) => (ci === all.length - 1 ? { ...ch, reward: { ...ch.reward, theme: FINALE_THEME } } : ch))
      .map((ch, ci) =>
      ci === 0
        ? ch
        : {
            ...ch,
            levels: ch.levels.map((l, li) => {
              if (li !== ch.levels.length - 1) return l;
              const rules = R(l.rules ?? {}, BOSS_RULES[c.game]);
              const b = campaignBoss(c.game, { rules })!;
              const combo = c.game === 'spinyamb' ? 'Ful' : undefined;
              const [bs, en] = [bossText(b, 'bs', combo), bossText(b, 'en', combo === 'Ful' ? 'Full house' : undefined)];
              const story: StoryScene = l.story ?? [say(`Boss nivo! ${bs.name}: ${bs.text}`, `Boss level! ${en.name}: ${en.text}`)];
              return { ...l, boss: true, rules, story };
            }),
          },
    ),
  };
}

// ─────────────────────────── upis ───────────────────────────

// verzija +5: +1 mješoviti ciljevi, +2 boss nivoi, +3 teme poglavlja (PLAN A12.3), +4 talas 1 tema, +5 talas 2 tema (A12.6)
const campaigns = ([peaks, mahjong, freecell, spider, kockice, spinyamb, blocks, blockfit, ludo, hexa, five, tictac] as (Campaign | null)[])
  .filter((c): c is Campaign => !!c && (!ONLY || ONLY.has(c.game)))
  .map((c) => withGoals(withBoss({ ...c, version: c.version + 7 })));
for (const c of campaigns) {
  const p = CampaignSchema.safeParse(c);
  if (!p.success) throw new Error(`${c.id}: ${JSON.stringify(p.error.issues.slice(0, 5))}`);
}
// pravila svakog nivoa moraju proći šemu igre
const schemas = { peaks: PeaksRulesSchema, mahjong: PeaksRulesSchema, freecell: FreeCellRulesSchema, spider: SpiderRulesSchema, kockice: KockiceRulesSchema, spinyamb: SpinYambRulesSchema, blocks: BlocksRulesSchema, blockfit: BlockFitRulesSchema, ludo: LudoRulesSchema, hexa: HexaRulesSchema, five: FiveRulesSchema, tictac: TictacRulesSchema } as const;
const bases = { peaks: PEAKS_DEFAULT_RULES, mahjong: PEAKS_DEFAULT_RULES, freecell: FREECELL_DEFAULT_RULES, spider: SPIDER_DEFAULT_RULES, kockice: KOCKICE_DEFAULT_RULES, spinyamb: SPINYAMB_DEFAULT_RULES, blocks: BLOCKS_DEFAULT_RULES, blockfit: BLOCKFIT_DEFAULT_RULES, ludo: LUDO_DEFAULT_RULES, hexa: HEXA_DEFAULT_RULES, five: FIVE_DEFAULT_RULES, tictac: TICTAC_DEFAULT_RULES } as const;
for (const c of campaigns)
  for (const l of c.chapters.flatMap((ch) => ch.levels))
    if (!(schemas[c.game] as { safeParse: (x: unknown) => { success: boolean } }).safeParse(mergeRules(bases[c.game], l.rules)).success) throw new Error(`${c.id}/${l.id}: pravila nisu ispravna`);

const layoutDir = 'docs/examples/layouts/campaign';
if (DO_LAYOUTS) {
  rmSync(layoutDir, { recursive: true, force: true });
  mkdirSync(layoutDir, { recursive: true });
  for (const l of generated) writeFileSync(`${layoutDir}/${l.id}.json`, JSON.stringify(l, null, 2) + '\n');
}
mkdirSync('docs/examples/campaigns', { recursive: true });
// ONLY=hexa,ludo: samo te kampanje se pišu, ostale ostaju kakve jesu
if (!ONLY) for (const f of readdirSync('docs/examples/campaigns')) rmSync(`docs/examples/campaigns/${f}`);
for (const c of campaigns) writeFileSync(`docs/examples/campaigns/${c.id}.json`, JSON.stringify(CampaignSchema.parse(c), null, 2) + '\n');

log(`\n${generated.length} rasporeda u ${layoutDir}`);
for (const c of campaigns) log(`${c.id.padEnd(20)} ${c.chapters.length} poglavlja, ${c.chapters.reduce((n, ch) => n + ch.levels.length, 0)} nivoa  (zvjezdice za poglavlja: ${c.chapters.map((ch) => ch.starsToUnlock).join(', ')})`);
