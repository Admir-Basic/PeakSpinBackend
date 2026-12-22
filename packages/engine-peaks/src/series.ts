import { createRng, type Rng } from '@peakspin/rng';
import { SERIES_KEYS_DEFAULT, SERIES_OBSTACLES, compileLayout, tilesOverlap, validateLayoutStructure, type PeaksLayout, type PeaksTileDraft, type RoomSeries, type SeriesKeys, type SeriesObstacle } from '@peakspin/rules-schema';

/**
 * Oblici stolova i prepreke (deterministički iz seeda). Koriste ih generator kampanje (`gen-campaign.ts`)
 * i serija partija u sobi (PLAN A13.2), pa server i LAN domaćin prave isti sto i bez interneta.
 * Ovo nije logika enginea (ne mijenja PEAKS_ENGINE_VERSION): pravi samo raspored, a engine ga igra kao svaki drugi.
 */

export type Peak = [cx: number, h: number];

/** TriPeaks: vrhovi (centar, visina); red r odozdo ima karte gdje je |x − cx| ≤ (h − 1 − r) / 2. */
export function peaksTiles(peaks: Peak[]): PeaksTileDraft[] {
  const H = Math.max(...peaks.map((p) => p[1]));
  const tiles: PeaksTileDraft[] = [];
  for (let r = 0; r < H; r++) {
    const top = H - 1 - r;
    for (let x2 = 0; x2 <= 18; x2++) {
      const x = x2 / 2;
      if ((x * 2) % 2 !== r % 2) continue; // red r: cijele (paran r) ili polovine (neparan r)
      if (peaks.some(([cx, h]) => r <= h - 1 && Math.abs(x - cx) <= (h - 1 - r) / 2 + 1e-9)) tiles.push({ id: `t${top}${String(x2).padStart(2, '0')}`, kind: 'card', x, y: top / 2, z: top });
    }
  }
  return tiles;
}

/** Golf: kolone (visine), karta k leži preko karte k − 1. */
export function golfTiles(heights: number[], x0 = 1): PeaksTileDraft[] {
  const tiles: PeaksTileDraft[] = [];
  heights.forEach((h, c) => {
    for (let k = 0; k < h; k++) tiles.push({ id: `g${c}${k}`, kind: 'card', x: x0 + c, y: k / 2, z: k });
  });
  return tiles;
}

/** Piramida: redovi (širine), svaki red centriran na `cx`; red ispod pokriva red iznad. */
export function pyramidTiles(widths: number[], cx = 4.5, prefix = 'p'): PeaksTileDraft[] {
  const tiles: PeaksTileDraft[] = [];
  widths.forEach((w, r) => {
    for (let i = 0; i < w; i++) tiles.push({ id: `${prefix}${r}${i}`, kind: 'card', x: cx - w / 2 + i, y: r / 2, z: r });
  });
  return tiles;
}

/**
 * Prepreke na obliku. `group`: koliko karata jedan ključ zaključa odjednom (grupni lanac, PLAN A13.4).
 * `keyLocks`: koliko karata zaključa svaki ključ iz `keys` (zadano 2).
 */
export type Deco = { ice?: number; bombs?: number; locks?: number; keys?: number; keyLocks?: number; gold?: number; clocks?: number; wild?: boolean; group?: number };

/**
 * Grupni lanac (PLAN A13.4): vrh jednog brda (od vrha nadolje, dok ne bude `n` karata) pod jednim ključem.
 * Ključ je karta koja nije (posredno) pokrivena grupom, po mogućnosti odmah ispod grupe, da je igrač mora otkopati.
 */
function groupLock(out: PeaksTileDraft[], n: number, rng: Rng, free: (x: PeaksTileDraft) => boolean) {
  const coveredBy = new Map(out.map((t) => [t.id, out.filter((o) => o.id !== t.id && o.z > t.z && tilesOverlap(t, o))]));
  const minZ = Math.min(...out.filter(free).map((x) => x.z));
  const start = rng.shuffle(out.filter((x) => free(x) && x.z === minZ))[0];
  if (!start) return;
  const group = new Set([start]);
  while (group.size < n) {
    const next = rng.shuffle(out.filter((x) => free(x) && !group.has(x) && [...group].some((g) => coveredBy.get(g.id)!.includes(x))));
    next.sort((a, b) => a.z - b.z);
    if (!next[0]) break;
    group.add(next[0]);
  }
  // zabranjeno za ključ: grupa i sve što grupa (posredno) pokriva
  const blocked = new Set<PeaksTileDraft>(group);
  for (let grew = true; grew; ) {
    grew = false;
    for (const t of out)
      if (!blocked.has(t) && coveredBy.get(t.id)!.some((c) => blocked.has(c))) {
        blocked.add(t);
        grew = true;
      }
  }
  const gz = Math.max(...[...group].map((g) => g.z));
  const ok = out.filter((x) => free(x) && !blocked.has(x));
  const covered = ok.filter((x) => coveredBy.get(x.id)!.length > 0);
  const pool = covered.length ? covered : ok;
  const key = rng.shuffle(pool).sort((a, b) => Math.abs(a.z - gz - 1) - Math.abs(b.z - gz - 1))[0];
  if (!key) return;
  key.kind = 'key';
  for (const g of group) g.lockedByKey = key.id;
}

/** Doda prepreke na oblik (deterministički): led i lanci gore, bombe i lokoti u sredini, bonusi bilo gdje. */
export function decorate(tiles: PeaksTileDraft[], d: Deco, seed: string): PeaksTileDraft[] {
  const rng = createRng(seed, 'deco');
  const out = tiles.map((x) => ({ ...x }));
  const maxZ = Math.max(...out.map((x) => x.z));
  const free = (x: PeaksTileDraft) => x.kind === 'card' && !x.ice && !x.bomb && !x.suitLock && !x.lockedByKey;
  const pick = (pred: (x: PeaksTileDraft) => boolean, n: number) => rng.shuffle(out.filter((x) => free(x) && pred(x))).slice(0, n);
  const top = (x: PeaksTileDraft) => x.z <= Math.floor(maxZ / 2);
  const mid = (x: PeaksTileDraft) => x.z > 0 && x.z < maxZ;
  if (d.group) groupLock(out, d.group, rng, free);
  for (let k = 0; k < (d.keys ?? 0); k++) {
    const key = pick(mid, 1)[0];
    if (!key) break;
    key.kind = 'key';
    for (const c of pick((x) => x.z < key.z, d.keyLocks ?? 2)) c.lockedByKey = key.id;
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

// ─────────────────────────── serija partija (PLAN A13.2) ───────────────────────────

export type SeriesVariant = 'tripeaks' | 'golf' | 'pyramid';

/** TriPeaks oblici serije, od manjeg ka većem (12 do 37 karata). */
const TRIPEAKS_SHAPES: Peak[][] = [
  [[2, 3], [7, 3]],
  [[1, 3], [4, 3], [7, 3]],
  [[4.5, 6]],
  [[1.5, 4], [4.5, 2], [7.5, 4]],
  [[1, 3], [4.5, 4], [8, 3]],
  [[1, 3], [3, 3], [5, 3], [7, 3], [9, 3]],
  [[1.5, 4], [4.5, 4], [7.5, 4]],
  [[2, 5], [7, 5]],
  [[1.5, 4], [3.5, 4], [5.5, 4], [7.5, 4]],
  [[1.5, 4], [4.5, 6], [7.5, 4]],
  [[1, 5], [4, 5], [7, 5]],
];

/** Težina partije `index` (od 0) u seriji od `of`: 0 = najlakša, 1 = najteža; jedna partija = srednja. */
export const seriesDifficulty = (index: number, of: number) => (of > 1 ? Math.max(0, Math.min(1, index / (of - 1))) : 0.5);

function seriesShape(variant: SeriesVariant, d: number, rng: Rng): PeaksTileDraft[] {
  if (variant === 'golf') {
    // od 5 kolona po 3 do 7 kolona po 5; oblik kolona (ravno, brdo, dolina) slučajno
    const cols = 5 + Math.round(2 * d);
    const h = 3 + Math.round(2 * d);
    const kind = rng.int(0, 2);
    const mid = (cols - 1) / 2;
    const heights = Array.from({ length: cols }, (_, c) => Math.max(2, h + (kind === 1 ? -Math.round(Math.abs(c - mid) / 2) : kind === 2 ? Math.round(Math.abs(c - mid) / 2) - 1 : 0)));
    return golfTiles(heights, (9 - cols) / 2);
  }
  if (variant === 'pyramid') {
    // od 4 do 7 redova (10 do 28 karata)
    const rows = 4 + Math.round(3 * d);
    return pyramidTiles(Array.from({ length: rows }, (_, r) => r + 1));
  }
  // TriPeaks: oblik oko ciljanog broja karata (~15 do ~35), između dva najbliža slučajno
  const target = 15 + 20 * d;
  const sized = TRIPEAKS_SHAPES.map((p) => ({ p, n: peaksTiles(p).length })).sort((a, b) => Math.abs(a.n - target) - Math.abs(b.n - target));
  return peaksTiles(sized[rng.int(0, 1)]!.p);
}

/**
 * Ključevi partije (Admir 2026-12-19): izabrani broj je granica u zadnjoj partiji, ranije partije imaju manje
 * (od 1 naviše); `random` = slučajno od 1 do granice za tu partiju (granica raste do 3). Svaki ključ zaključa
 * 1 kartu na početku serije, a do 3 u zadnjoj partiji.
 */
export function seriesKeyCount(keys: SeriesKeys, index: number, of: number, seed: string): { keys: number; keyLocks: number } {
  const d = seriesDifficulty(index, of);
  const max = keys === 'random' ? 3 : keys;
  const cap = Math.max(1, Math.round(max * d));
  const n = keys === 'random' ? createRng(seed, 'series-keys', index).int(1, cap) : cap;
  return { keys: n, keyLocks: 1 + Math.round(1.5 * d) };
}

/** Ima li partija `index` (od 0) katanac kad je zadano `keyFrom` (takmičenje): prije nikad, pa slučajno (pola partija), pa uvijek. */
export function seriesHasKey(from: NonNullable<RoomSeries['keyFrom']>, index: number, seed: string): boolean {
  const game = index + 1;
  if (game >= from.always) return true;
  return game >= from.maybe && createRng(seed, 'series-key-on', index).next() < 0.5;
}

/**
 * Prepreke partije: izabrane redom od lakše ka težoj, broj vrsta i komada raste sa težinom.
 * Prva partija serije je bez prepreka, zadnja ima sve izabrane.
 */
function seriesDeco(variant: SeriesVariant, chosen: readonly SeriesObstacle[], index: number, of: number, cards: number, keys: SeriesKeys, seed: string, keyFrom?: RoomSeries['keyFrom']): Deco {
  const list = SERIES_OBSTACLES.filter((o) => chosen.includes(o));
  const d = seriesDifficulty(index, of);
  // prva partija bez prepreka, od druge bar prva izabrana (Admir 2026-12-19: od lakših ka težim), zadnja sve
  const kinds = of === 1 ? Math.round(list.length / 2) : index >= of - 1 ? list.length : index === 0 ? 0 : Math.max(1, Math.round(d * list.length));
  const on = new Set(list.slice(0, kinds));
  if (keyFrom && chosen.includes('keys')) {
    if (seriesHasKey(keyFrom, index, seed)) on.add('keys');
    else on.delete('keys');
  }
  const more = (base: number, extra: number) => base + Math.round(extra * d);
  return {
    ...(on.has('wild') ? { wild: true } : {}),
    ...(on.has('ice') ? { ice: more(2, 3) } : {}),
    ...(on.has('gold') ? { gold: more(1, 2) } : {}),
    ...(on.has('clock') ? { clocks: more(1, 2) } : {}),
    ...(on.has('keys') ? seriesKeyCount(keys, index, of, seed) : {}),
    ...(on.has('suitLock') ? { locks: more(1, 1) } : {}),
    ...(on.has('group') ? { group: variant === 'golf' ? more(3, 1) : cards >= 21 ? 6 : 3 } : {}),
    ...(on.has('bombs') ? { bombs: more(1, 1) } : {}),
  };
}

/**
 * Sto partije `index` (od 0) u seriji od `of` partija: od manjeg ka većem, prepreke uvedene redom (PLAN A13.2).
 * Čista funkcija od seeda partije: server i LAN domaćin dobiju isti raspored. Raspored sa preprekama koji ne prođe
 * provjeru (npr. ključ ispod svoje grupe) pokuša se sa drugim seedom, a na kraju ide bez prepreka.
 */
export function seriesLayout(o: { variant: SeriesVariant; seed: string; index: number; of: number; obstacles: readonly SeriesObstacle[]; keys?: SeriesKeys; keyFrom?: RoomSeries['keyFrom'] }): PeaksLayout {
  const rng = createRng(o.seed, 'series-shape', o.index);
  const shape = seriesShape(o.variant, seriesDifficulty(o.index, o.of), rng);
  const deco = seriesDeco(o.variant, o.obstacles, o.index, o.of, shape.length, o.keys ?? SERIES_KEYS_DEFAULT, o.seed, o.keyFrom);
  const base = {
    id: `series-${o.variant}-${o.index + 1}`,
    name: { bs: `Partija ${o.index + 1}`, en: `Game ${o.index + 1}` },
    version: 1,
    variant: o.variant,
    pools: ['quick' as const],
    tags: ['series'],
  };
  for (let attempt = 0; attempt < 5; attempt++) {
    const tiles = decorate(shape, deco, `${o.seed}~series~${o.index}~${attempt}`);
    try {
      const layout = compileLayout({ ...base, tiles });
      if (validateLayoutStructure(layout.tiles).length === 0) return layout;
    } catch {
      // pokušaj sa drugim seedom
    }
  }
  return compileLayout({ ...base, tiles: shape });
}
