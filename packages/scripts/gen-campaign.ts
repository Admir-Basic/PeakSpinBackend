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
import { planFreeCell, suggestKockiceGoals, suggestPeaksGoals, suggestSpinYambGoals } from '@peakspin/bots';
import { FreeCellEngine } from '@peakspin/engine-freecell';
import { createRng } from '@peakspin/rng';
import {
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
} from '@peakspin/rules-schema';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const RUNS = Number(process.argv[process.argv.indexOf('--runs') + 1] || 200) || 200;

const t = (bs: string, en: string): LocalizedText => ({ bs, en });
const gte = (metric: string, value: number): CampaignGoal => ({ metric, op: 'gte', value });
const lte = (metric: string, value: number): CampaignGoal => ({ metric, op: 'lte', value });
const say = (bs: string, en: string): StoryScene[number] => ({ text: t(bs, en) });
const log = (...a: unknown[]) => console.log(...a);

// ─────────────────────────── oblici: Peaks ───────────────────────────

type Peak = [cx: number, h: number];

/** TriPeaks: vrhovi (centar, visina); red r odozdo ima karte gdje je |x − cx| ≤ (h − 1 − r) / 2. */
function peaksTiles(peaks: Peak[]): PeaksTileDraft[] {
  const H = Math.max(...peaks.map((p) => p[1]));
  const tiles: PeaksTileDraft[] = [];
  for (let r = 0; r < H; r++) {
    const top = H - 1 - r;
    for (let x2 = 0; x2 <= 18; x2++) {
      const x = x2 / 2;
      if ((x * 2) % 2 !== (r % 2)) continue; // red r: cijele (paran r) ili polovine (neparan r)
      if (peaks.some(([cx, h]) => r <= h - 1 && Math.abs(x - cx) <= (h - 1 - r) / 2 + 1e-9)) tiles.push({ id: `t${top}${String(x2).padStart(2, '0')}`, kind: 'card', x, y: top / 2, z: top });
    }
  }
  return tiles;
}

/** Golf: kolone (visine), karta k leži preko karte k − 1. */
function golfTiles(heights: number[], x0 = 1): PeaksTileDraft[] {
  const tiles: PeaksTileDraft[] = [];
  heights.forEach((h, c) => {
    for (let k = 0; k < h; k++) tiles.push({ id: `g${c}${k}`, kind: 'card', x: x0 + c, y: k / 2, z: k });
  });
  return tiles;
}

/** Piramida: redovi (širine), svaki red centriran na `cx`; red ispod pokriva red iznad. */
function pyramidTiles(widths: number[], cx = 4.5, prefix = 'p'): PeaksTileDraft[] {
  const tiles: PeaksTileDraft[] = [];
  widths.forEach((w, r) => {
    for (let i = 0; i < w; i++) tiles.push({ id: `${prefix}${r}${i}`, kind: 'card', x: cx - w / 2 + i, y: r / 2, z: r });
  });
  return tiles;
}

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

// ─────────────────────────── prepreke ───────────────────────────

type Deco = { ice?: number; bombs?: number; locks?: number; keys?: number; gold?: number; clocks?: number; wild?: boolean };

/** Doda prepreke na oblik (deterministički): led i lanci gore, bombe i lokoti u sredini, bonusi bilo gdje. */
function decorate(tiles: PeaksTileDraft[], d: Deco, seed: string): PeaksTileDraft[] {
  const rng = createRng(seed, 'deco');
  const out = tiles.map((x) => ({ ...x }));
  const maxZ = Math.max(...out.map((x) => x.z));
  const free = (x: PeaksTileDraft) => x.kind === 'card' && !x.ice && !x.bomb && !x.suitLock && !x.lockedByKey;
  const pick = (pred: (x: PeaksTileDraft) => boolean, n: number) => rng.shuffle(out.filter((x) => free(x) && pred(x))).slice(0, n);
  const top = (x: PeaksTileDraft) => x.z <= Math.floor(maxZ / 2);
  const mid = (x: PeaksTileDraft) => x.z > 0 && x.z < maxZ;
  for (let k = 0; k < (d.keys ?? 0); k++) {
    const key = pick(mid, 1)[0];
    if (!key) break;
    key.kind = 'key';
    for (const c of pick((x) => x.z < key.z, 2)) c.lockedByKey = key.id;
  }
  for (const c of pick(top, d.ice ?? 0)) c.ice = 1 + rng.int(0, 1);
  for (const c of pick(mid, d.bombs ?? 0)) c.bomb = 10 + rng.int(0, 4);
  for (const c of pick(top, d.locks ?? 0)) c.suitLock = { color: rng.next() < 0.5 ? 'red' : 'black', count: 2 + rng.int(0, 2) };
  const bonus = (x: PeaksTileDraft) => x.kind === 'card' && !x.gold && !x.clock;
  for (const c of rng.shuffle(out.filter(bonus)).slice(0, d.gold ?? 0)) c.gold = true;
  for (const c of rng.shuffle(out.filter(bonus)).slice(0, d.clocks ?? 0)) c.clock = true;
  if (d.wild) {
    const w = pick((x) => x.z === maxZ && !x.gold && !x.clock, 1)[0];
    if (w) w.kind = 'wild';
  }
  return out;
}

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
  }
  if (process.env.COUNT_ONLY) return { layout: { ...layout, stars: [1, 2, 3] as [number, number, number] }, win: 0, stars: [1, 2, 3] as [number, number, number], tiles: layout.tiles.length };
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
const OBSTACLES: Shape[] = [
  base(byId(TRIPEAKS, 'c-tp-tri-vrha'), 'c-ob-inje', t('Inje', 'Hoarfrost'), { ice: 4, clocks: 2 }),
  base(byId(GOLF, 'c-golf-klasik'), 'c-ob-lokoti', t('Lokoti', 'Padlocks'), { locks: 3, gold: 2 }),
  base(byId(TRIPEAKS, 'c-tp-cetiri'), 'c-ob-kljucar', t('Ključar', 'Keymaster'), { keys: 2, gold: 1 }),
  base(byId(PYRAMID, 'c-pyr-velika'), 'c-ob-fitilj', t('Fitilj', 'The Fuse'), { bombs: 2, ice: 2 }),
  base(byId(TRIPEAKS, 'c-tp-blizanci'), 'c-ob-mecava', t('Mećava', 'Blizzard'), { ice: 6, clocks: 1 }),
  base(byId(GOLF, 'c-golf-tornjevi'), 'c-ob-sef', t('Sef', 'The Safe'), { locks: 2, keys: 1, gold: 2 }),
  base(byId(TRIPEAKS, 'c-tp-kruna'), 'c-ob-barut', t('Barut', 'Gunpowder'), { bombs: 3, wild: true }),
  base(byId(PYRAMID, 'c-pyr-dvorci'), 'c-ob-zamak', t('Zaključani zamak', 'Locked Castle'), { locks: 2, ice: 2, gold: 1 }),
  base(byId(TRIPEAKS, 'c-tp-gigant'), 'c-ob-lavina', t('Lavina', 'Avalanche'), { ice: 4, bombs: 2, clocks: 2 }),
  base(byId(GOLF, 'c-golf-visoki'), 'c-ob-sve', t('Sve odjednom', 'Everything at Once'), { ice: 2, bombs: 1, locks: 1, keys: 1, gold: 1, wild: true }),
];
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
    const found: { seed: string; len: number }[] = [];
    for (let i = 1; found.length < v.count * 2 && i < 80; i++) {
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

function spiderLevels(prefix: string, nameBs: string, nameEn: string, suits: 1 | 2 | 4, count: number, runs: (i: number) => [number, number]): CampaignLevel[] {
  return Array.from({ length: count }, (_, i) => {
    const [r1, r2] = runs(i);
    return {
      id: `${prefix}-${i + 1}`,
      version: 1,
      name: t(`${nameBs} ${i + 1}`, `${nameEn} ${i + 1}`),
      seed: `campaign-${prefix}-${i + 1}`,
      rules: { deal: { suits } },
      goals: [gte('runs', r1), gte('runs', r2), gte('solved', 1)],
    };
  });
}

// ─────────────────────────── Kockice i Spin Yamb ───────────────────────────

function kockiceLevel(id: string, name: LocalizedText, rules: Record<string, unknown>) {
  const r = KockiceRulesSchema.parse(mergeRules(KOCKICE_DEFAULT_RULES, rules));
  const sug = suggestKockiceGoals(r, RUNS, `cal-${id}`);
  log(`  ${id}: cilj ${r.target.points} u ${r.turns.count} poteza → ${sug.summary.join(', ')}`);
  const level: CampaignLevel = { id, version: 1, name, rules, goals: sug.goals };
  return level;
}

function spinLevel(id: string, name: LocalizedText, rules: Record<string, unknown>) {
  const r = SpinYambRulesSchema.parse(mergeRules(SPINYAMB_DEFAULT_RULES, rules));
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
LEVEL_LINES['c-ob-kljucar'] = [say('Ključ otvara lance. Prvo oslobodi ključ, pa karte ispod lanca.', 'A key opens chains. Free the key first, then the cards under the chain.')];
LEVEL_LINES['c-ob-fitilj'] = [say('Čuješ li to šištanje? Bomba! Skini je prije nego što izgori fitilj.', 'Hear that hissing? A bomb! Clear it before the fuse burns out.')];
LEVEL_LINES['c-krov-vrh'] = [say('Ovo je to, putniče. Najviši vrh. Upali zadnju vatru i proljeće je naše!', 'This is it, traveller. The highest peak. Light the last fire and spring is ours!')];
LEVEL_LINES['c-mj-zmaj'] = [say('Zmaj je stari čuvar. Ne žuri, on poštuje strpljive.', 'The dragon is an old guardian. Do not rush; it respects the patient.')];
LEVEL_LINES['c-mj-zvonik'] = [say('Kad posljednja pločica padne, zvono će zazvoniti nad cijelom dolinom.', 'When the last tile falls, the bell will ring over the whole valley.')];

log(`\nPeaks (${RUNS} partija po rasporedu)`);
const peaksFirst = campaignFromLayouts('peaks', existing)!;
log(' Tri vrha');
const tpLevels = peaksChapter('tp', TRIPEAKS, generated);
log(' Zelena dolina');
const golfLevels = peaksChapter('golf', GOLF, generated);
log(' Kamena piramida');
const pyrLevels = peaksChapter('pyr', PYRAMID, generated);
log(' Ledeni greben');
const obLevels = peaksChapter('ob', OBSTACLES, generated);
log(' Krov svijeta');
const roofLevels = peaksChapter('krov', ROOF_SHAPES, generated);
const peaks: Campaign = {
  id: 'peaks-vrhovi',
  game: 'peaks',
  version: 1,
  name: peaksFirst.name,
  guide: CAMPAIGN_GUIDES.peaks,
  chapters: withUnlocks([
    peaksFirst.chapters[0]!,
    chapter('tri-vrha', t('Tri vrha', 'Three Peaks'), tpLevels, [say('Vidiš ona tri vrha? Kad su vatre na njima gorjele, cijela dolina je bila zelena.', 'See those three peaks? When fires burned on them, the whole valley was green.'), say('Karta za jedan veća ili manja. Lako za reći, a?', 'One card higher or lower. Easy to say, eh?')], [say('Tri vatre gore! Osjećaš li? Vjetar je već topliji.', 'Three fires burning! Feel that? The wind is already warmer.')], { coins: 250, xp: 120, hints: 3 }),
    chapter('zelena-dolina', t('Zelena dolina', 'Green Valley'), golfLevels, [say('Dolje u dolini pastiri igraju golf kartama. Kolone su ti livade.', 'Down in the valley, shepherds play golf with cards. The columns are your meadows.'), say('Ovdje nema drugog odlagališta, pa planiraj niz unaprijed.', 'There is no second pile here, so plan your run ahead.')], [say('Dolina je opet zelena! Ovce su zadovoljne. Ja isto, iako sam kompas.', 'The valley is green again! The sheep are happy. So am I, even though I am a compass.')], { coins: 250, xp: 120, hints: 3 }),
    chapter('kamena-piramida', t('Kamena piramida', 'Stone Pyramid'), pyrLevels, [say('Stari graditelji su složili piramidu od karata. Parovi daju 13, a kralj ide sam.', 'Old builders stacked a pyramid of cards. Pairs make 13, and the king goes alone.')], [say('Piramida je otvorena. Unutra je bila mapa sa još vrhova. Naravno.', 'The pyramid is open. Inside was a map with more peaks. Of course.')], { coins: 300, xp: 150, hints: 3 }),
    chapter('ledeni-greben', t('Ledeni greben', 'Icy Ridge'), obLevels, [say('Brrr. Na grebenu je sve zaleđeno, zaključano, a negdje i šišti.', 'Brrr. On the ridge everything is frozen, locked, and somewhere something is hissing.'), say('Led se topi dok igraš, lokot traži karte svoje boje, a bombu ne ostavljaj dugo.', 'Ice melts as you play, a padlock wants cards of its colour, and do not leave a bomb for long.')], [say('Prošli smo greben! Ostao je još samo jedan vrh. Onaj najviši.', 'We crossed the ridge! Only one peak remains. The highest one.')], { coins: 350, xp: 180, hints: 4 }),
    chapter('krov-svijeta', t('Krov svijeta', 'Roof of the World'), roofLevels, [say('Ovdje gore je zrak rijedak, a sat brži. Imaš manje vremena, ali više iskustva.', 'Up here the air is thin and the clock is faster. Less time, but more experience.')], [say('Sve vatre gore! Proljeće silazi u dolinu. Hvala ti, putniče. Ja ću... ja ću pokazivati na tebe.', 'All the fires are burning! Spring is coming down to the valley. Thank you, traveller. I will... I will point to you.')], { coins: 500, xp: 250, hints: 5 }),
  ]),
};

log(`\nMahjong (${RUNS} partija po rasporedu)`);
const mjFirst = campaignFromLayouts('mahjong', existing)!;
log(' Vrata hrama');
const mjGates = peaksChapter('mj', MAHJONG_GATES, generated);
log(' Vrt');
const mjGarden = peaksChapter('mj', MAHJONG_GARDEN, generated);
log(' Zvonik');
const mjTower = peaksChapter('mj', MAHJONG_TOWER, generated);
if (process.env.COUNT_ONLY) process.exit(0);
const mahjong: Campaign = {
  id: 'mahjong-hram',
  game: 'mahjong',
  version: 1,
  name: mjFirst.name,
  guide: CAMPAIGN_GUIDES.mahjong,
  chapters: withUnlocks([
    { ...mjFirst.chapters[0]!, levels: [...mjFirst.chapters[0]!.levels, ...mjGates], outro: [say('Vrata su otvorena. Iza njih je vrt koji niko nije vidio sto godina.', 'The gates are open. Behind them is a garden no one has seen for a hundred years.')] },
    chapter('vrt', t('Vrt', 'The Garden'), mjGarden, [say('Svaka pločica u vrtu čuva po jedan cvijet. Spoji ih, i vrt će procvjetati.', 'Every tile in the garden keeps one flower. Match them, and the garden will bloom.'), say('Strpljiv vrtlar bere najljepše plodove.', 'A patient gardener picks the finest fruit.')], [say('Vrt miriše kao nekad. Sada ostaje samo zvonik.', 'The garden smells as it once did. Only the bell tower remains.')], { coins: 300, xp: 150, hints: 3 }),
    chapter('zvonik', t('Zvonik', 'Bell Tower'), mjTower, [say('Zvonik je najviši dio hrama. Njegove pločice su naslagane visoko, kao godine.', 'The bell tower is the highest part of the temple. Its tiles are stacked high, like years.')], [say('Čuješ li? Zvono zvoni. Hram se sjeća svega. I tebe će pamtiti.', 'Do you hear it? The bell is ringing. The temple remembers everything. It will remember you too.')], { coins: 450, xp: 220, hints: 5 }),
  ]),
};

log('\nFreeCell (bot traži rješenja)');
const fcStart = STARTER_CAMPAIGNS.freecell;
const freecell: Campaign = {
  ...fcStart,
  version: 2,
  chapters: withUnlocks([
    fcStart.chapters[0]!,
    chapter(
      'plima',
      t('Plima', 'High Tide'),
      freecellLevels('fc-plima', 'Teretnjak', 'Freighter', [{ rules: { deal: { cells: 3 } }, count: 10 }]),
      [say('Plima diže brodove, a vjetar odnosi jedan sanduk sa palube. Sad imaš samo tri!', 'The tide lifts the ships and the wind blows one crate off the deck. Now you have only three!')],
      [say('Svi teretnjaci su u luci. Ali na horizontu... crni oblaci.', 'All freighters are in port. But on the horizon... black clouds.')],
      { coins: 300, xp: 150, hints: 3 },
    ),
    chapter(
      'oluja',
      t('Oluja', 'The Storm'),
      freecellLevels('fc-oluja', 'Brod u oluji', 'Ship in the Storm', [
        { rules: { deal: { cells: 3 }, play: { buildBy: 'suit' } }, count: 3 },
        { rules: { deal: { cells: 3 }, play: { emptyColumn: 'king' } }, count: 4 },
        { rules: { deal: { cells: 2 } }, count: 3 },
      ]),
      [say('Oluja je tu! Prazna kolona sad prima samo kralja, a neki brodovi traže teret iste boje.', 'The storm is here! An empty column now takes only a king, and some ships want cargo of the same suit.'), say('Drži kormilo čvrsto, mornaru!', 'Hold the helm tight, sailor!')],
      [say('Preživjeli smo oluju! Luka je sigurna. Mornaru, ti si sada kapetan.', 'We survived the storm! The harbour is safe. Sailor, you are a captain now.')],
      { coins: 450, xp: 220, hints: 5 },
    ),
  ]),
};

log('\nSpider');
const spStart = STARTER_CAMPAIGNS.spider;
const spider: Campaign = {
  ...spStart,
  version: 2,
  chapters: withUnlocks([
    spStart.chapters[0]!,
    chapter(
      'isprepleteno-granje',
      t('Isprepleteno granje', 'Tangled Branches'),
      spiderLevels('sp-granje', 'Granje', 'Branches', 2, 8, (i) => [3 + Math.floor(i / 2), 6]),
      [say('Dublje u šumi grane se prepliću u dvije boje. Niz složi samo od jedne boje!', 'Deeper in the forest, branches tangle in two suits. Build a run of one suit only!')],
      [say('Mostovi preko granja stoje! Još samo srce šume.', 'The bridges over the branches hold! Only the heart of the forest is left.')],
      { coins: 350, xp: 180, hints: 4 },
    ),
    chapter(
      'srce-sume',
      t('Srce šume', 'Heart of the Forest'),
      spiderLevels('sp-srce', 'Srce šume', 'Forest Heart', 4, 8, (i) => [2 + Math.floor(i / 3), 5]),
      [say('U srcu šume sve četiri boje su zapetljane. Ovo je pravi ispit za pletilje.', 'In the heart of the forest all four suits are tangled. This is a real test for weavers.')],
      [say('Šuma je opet puna puteva. Putnici te pozdravljaju, a ja ti pletem šal. Osam pari naočala ne laže.', 'The forest is full of paths again. Travellers greet you, and I am knitting you a scarf. Eight pairs of glasses do not lie.')],
      { coins: 500, xp: 250, hints: 5 },
    ),
  ]),
};

log('\nKockice');
const koStart = STARTER_CAMPAIGNS.kockice;
const kockice: Campaign = {
  ...koStart,
  version: 2,
  chapters: withUnlocks([
    koStart.chapters[0]!,
    chapter(
      'planinski-prolaz',
      t('Planinski prolaz', 'Mountain Pass'),
      [
        kockiceLevel('ko-prolaz-1', t('Stražar', 'The Guard'), { target: { points: 4000 }, turns: { count: 8 } }),
        kockiceLevel('ko-prolaz-2', t('Krčmar', 'The Innkeeper'), { target: { points: 5000 }, turns: { openingMin: 350 } }),
        kockiceLevel('ko-prolaz-3', t('Pastir', 'The Shepherd'), { target: { points: 4500 }, turns: { count: 8, openingMin: 300 } }),
        kockiceLevel('ko-prolaz-4', t('Trgovac', 'The Merchant'), { target: { points: 6000 } }),
        kockiceLevel('ko-prolaz-5', t('Mudrac', 'The Sage'), { target: { points: 5500 }, turns: { count: 8, openingMin: 500 } }),
        kockiceLevel('ko-prolaz-6', t('Vođa karavana', 'Caravan Master'), { target: { points: 7000 }, turns: { openingMin: 500 } }),
      ],
      [say('Planinski prolaz! Ovdje igraju ozbiljno: manje poteza, a prvi upis mora biti velik.', 'The mountain pass! They play seriously here: fewer turns, and the first entry must be big.')],
      [say('Prošli smo prolaz! Karavan ide dalje, a ja sam i dalje siguran: sljedeća je šestica.', 'We made it through the pass! The caravan moves on, and I am still sure: the next one is a six.')],
      { coins: 300, xp: 150, hints: 3 },
    ),
  ]),
};

log('\nSpin Yamb');
const syStart = STARTER_CAMPAIGNS.spinyamb;
const inc = SPINYAMB_DEFAULT_RULES.rounds.goalIncreasePercent;
const spinyamb: Campaign = {
  ...syStart,
  version: 2,
  chapters: withUnlocks([
    syStart.chapters[0]!,
    chapter(
      'vjetrovito-brdo',
      t('Vjetrovito brdo', 'Windy Hill'),
      [
        spinLevel('sy-brdo-1', t('Povjetarac', 'Breeze'), { rounds: { count: 4, goalIncreasePercent: inc.slice(0, 4) }, hold: { maxHeldReels: 3 } }),
        spinLevel('sy-brdo-2', t('Udar vjetra', 'Gust'), { rounds: { count: 4, goalIncreasePercent: inc.slice(0, 4) }, rolls: { maxRolls: 2, penaltyPercentByRoll: [0, 30] } }),
        spinLevel('sy-brdo-3', t('Vrtlog', 'Whirl'), { rounds: { count: 5, goalIncreasePercent: inc.slice(0, 5) }, hold: { maxHeldReels: 3 } }),
        spinLevel('sy-brdo-4', t('Bura', 'Gale'), { rounds: { count: 5, goalIncreasePercent: inc.slice(0, 5), goalBase: 220_000 }, hold: { maxHeldReels: 2 } }),
        spinLevel('sy-brdo-5', t('Oluja zmajeva', 'Kite Storm'), { rounds: { count: 5, goalIncreasePercent: inc.slice(0, 5) }, rolls: { maxRolls: 2, penaltyPercentByRoll: [0, 30] }, hold: { maxHeldReels: 3 } }),
        spinLevel('sy-brdo-6', t('Najviši let', 'Highest Flight'), { rounds: { count: 5, goalIncreasePercent: inc.slice(0, 5), goalBase: 240_000 } }),
      ],
      [say('Na brdu vjetar čupa rolne iz ruku. Ne možeš zadržati sve, a ponekad imaš i manje vrtnji!', 'On the hill the wind tears the reels from your hands. You cannot hold them all, and sometimes you get fewer spins!')],
      [say('Najviši zmaj na festivalu! Vrpca je naša. Ja sam... ja sam ponosan zmaj od papira!', 'The highest kite at the festival! The ribbon is ours. I am... I am a proud paper kite!')],
      { coins: 300, xp: 150, hints: 3 },
    ),
  ]),
};

// ─────────────────────────── upis ───────────────────────────

const campaigns = [peaks, mahjong, freecell, spider, kockice, spinyamb];
for (const c of campaigns) {
  const p = CampaignSchema.safeParse(c);
  if (!p.success) throw new Error(`${c.id}: ${JSON.stringify(p.error.issues.slice(0, 5))}`);
}
// pravila svakog nivoa moraju proći šemu igre
const schemas = { peaks: PeaksRulesSchema, mahjong: PeaksRulesSchema, freecell: FreeCellRulesSchema, spider: SpiderRulesSchema, kockice: KockiceRulesSchema, spinyamb: SpinYambRulesSchema } as const;
const bases = { peaks: PEAKS_DEFAULT_RULES, mahjong: PEAKS_DEFAULT_RULES, freecell: FREECELL_DEFAULT_RULES, spider: SPIDER_DEFAULT_RULES, kockice: KOCKICE_DEFAULT_RULES, spinyamb: SPINYAMB_DEFAULT_RULES } as const;
for (const c of campaigns)
  for (const l of c.chapters.flatMap((ch) => ch.levels))
    if (!(schemas[c.game] as { safeParse: (x: unknown) => { success: boolean } }).safeParse(mergeRules(bases[c.game], l.rules)).success) throw new Error(`${c.id}/${l.id}: pravila nisu ispravna`);

const layoutDir = 'docs/examples/layouts/campaign';
rmSync(layoutDir, { recursive: true, force: true });
mkdirSync(layoutDir, { recursive: true });
for (const l of generated) writeFileSync(`${layoutDir}/${l.id}.json`, JSON.stringify(l, null, 2) + '\n');
mkdirSync('docs/examples/campaigns', { recursive: true });
for (const f of readdirSync('docs/examples/campaigns')) rmSync(`docs/examples/campaigns/${f}`);
for (const c of campaigns) writeFileSync(`docs/examples/campaigns/${c.id}.json`, JSON.stringify(CampaignSchema.parse(c), null, 2) + '\n');

log(`\n${generated.length} rasporeda u ${layoutDir}`);
for (const c of campaigns) log(`${c.id.padEnd(20)} ${c.chapters.length} poglavlja, ${c.chapters.reduce((n, ch) => n + ch.levels.length, 0)} nivoa  (zvjezdice za poglavlja: ${c.chapters.map((ch) => ch.starsToUnlock).join(', ')})`);
