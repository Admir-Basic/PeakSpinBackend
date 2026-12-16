import { z } from 'zod';
import { LocalizedTextSchema } from './meta';

/**
 * Layout (raspored stola) za Peaks.
 *
 * Koordinate su u "kartama": x = 1 je širina jedne karte, y = 1 visina jedne karte.
 * Korak je 0.5 (pola karte), kao u prototipu. z je sloj: veći z leži iznad.
 *
 * Editor u adminu radi sa PeaksLayoutDraft (bez coveredBy). Pri objavi se
 * poziva compileLayout() koji računa ko koga pokriva, i to ide u bazu i aplikaciju.
 */

/**
 * Način igre rasporeda (PLAN A1.9): tripeaks (±1 na odlagalište), golf (isto, kolone licem gore),
 * pyramid (parovi sa zbirom 13), mahjong (parovi istih pločica, A1.10). Bez polja = tripeaks (stari rasporedi).
 */
export const PEAKS_VARIANTS = ['tripeaks', 'golf', 'pyramid', 'mahjong'] as const;
export const PeaksVariantSchema = z.enum(PEAKS_VARIANTS);
export type PeaksVariant = z.infer<typeof PeaksVariantSchema>;

/**
 * Rang lista (i sezona) po načinu: bodovi različitih načina nisu uporedivi.
 * TriPeaks zadržava staro ime 'peaks', pa stari rezultati ostaju na istoj listi.
 * Spider i FreeCell imaju listu po težini brze igre (`difficultyBoard`): srednja zadržava staro ime ('spider', 'freecell').
 * Spin Yamb ima listu po načinu (`spinYambBoard`): Sprint zadržava staro ime 'spinyamb', Klasik je 'spinyamb-classic'.
 */
export const BOARD_IDS = [
  'peaks',
  'peaks-golf',
  'peaks-pyramid',
  'peaks-mahjong',
  'spinyamb',
  'spinyamb-classic',
  'freecell',
  'freecell-easy',
  'freecell-hard',
  'kockice',
  'spider',
  'spider-easy',
  'spider-hard',
  'blocks',
  'blockfit',
  'ludo',
  'hexa',
  'five',
  'tictac',
] as const;
export const BoardIdSchema = z.enum(BOARD_IDS);
export type BoardId = z.infer<typeof BoardIdSchema>;
/** Liste koje sabiraju bodove u periodu (Ne ljuti se: bodovi po partiji, `ludoPoints`); ostale pamte najbolji rezultat. */
export const SUM_BOARDS: readonly BoardId[] = ['ludo', 'five', 'tictac'];
export const boardSums = (b: BoardId) => SUM_BOARDS.includes(b);
export const peaksBoard = (variant: PeaksVariant): BoardId => (variant === 'tripeaks' ? 'peaks' : `peaks-${variant}`);

export const TileIdSchema = z.string().regex(/^[a-z0-9_-]+$/i);
export type TileId = z.infer<typeof TileIdSchema>;

const coord = z.number().min(0).max(20).multipleOf(0.5);

export const PeaksTileDraftSchema = z.object({
  id: TileIdSchema,
  /** card = obična karta (dobija kartu iz miješanja), key = ključ koji otključava lance, wild = džoker na stolu (A1.11) */
  kind: z.enum(['card', 'key', 'wild']),
  x: coord,
  y: coord,
  z: z.number().int().min(0).max(20),
  /** id ključa koji drži ovu kartu pod lancem (samo za kind = card) */
  lockedByKey: TileIdSchema.optional(),
  /** led: slojevi; svaka karta odigrana sa stola skine sloj sa svake slobodne zaleđene karte */
  ice: z.number().int().min(1).max(3).optional(),
  /** bomba: broj poteza dok je slobodna, pa eksplodira */
  bomb: z.number().int().min(3).max(30).optional(),
  /** lokot boje: zaključana dok se sa stola ne odigra `count` karata te boje */
  suitLock: z.object({ color: z.enum(['red', 'black']), count: z.number().int().min(1).max(8) }).optional(),
  /** zlatna karta: bodovi kad se odigra */
  gold: z.boolean().optional(),
  /** sat: dodatno vrijeme kad se odigra */
  clock: z.boolean().optional(),
});
/** Prepreke (najviše jedna po pločici) i bonusi (najviše jedan). */
export const TILE_OBSTACLES = ['lockedByKey', 'ice', 'bomb', 'suitLock'] as const;
export const TILE_BONUSES = ['gold', 'clock'] as const;
/** prepreke koje Mahjong pločica ne može imati */
export const MAHJONG_FORBIDDEN = ['lockedByKey', 'suitLock'] as const;
export type PeaksTileDraft = z.infer<typeof PeaksTileDraftSchema>;

export const PeaksTileSchema = PeaksTileDraftSchema.extend({
  /** pločice koje leže preko ove; ova je slobodna kad su sve uklonjene (izračunato) */
  coveredBy: z.array(TileIdSchema),
});
export type PeaksTile = z.infer<typeof PeaksTileSchema>;

const layoutBase = {
  id: z.string().min(1),
  name: LocalizedTextSchema,
  variant: PeaksVariantSchema.default('tripeaks'),
  version: z.number().int().min(1),
  /** pragovi bodova za 1, 2 i 3 zvjezdice (kampanja) */
  stars: z.tuple([z.number().int().min(0), z.number().int().min(0), z.number().int().min(0)]).optional(),
  /** gdje se layout smije koristiti */
  pools: z.array(z.enum(['campaign', 'quick'])).min(1),
  /** redoslijed u kampanji (samo ako je u pool-u campaign) */
  campaignOrder: z.number().int().min(1).optional(),
  tags: z.array(z.string()).default([]),
  /** rezultat simulatora u adminu (informativno) */
  simStats: z
    .object({ runs: z.number().int(), winRate: z.number().min(0).max(1), avgScore: z.number(), p50Score: z.number(), p90Score: z.number() })
    .optional(),
};

export const PeaksLayoutDraftSchema = z.object({ ...layoutBase, tiles: z.array(PeaksTileDraftSchema).min(1) });
export type PeaksLayoutDraft = z.infer<typeof PeaksLayoutDraftSchema>;
/** Nacrt kako ga piše editor ili test: polja sa defaultom (variant, tags) mogu izostati. */
export type PeaksLayoutDraftInput = z.input<typeof PeaksLayoutDraftSchema>;

export const PeaksLayoutSchema = z
  .object({ ...layoutBase, tiles: z.array(PeaksTileSchema).min(1) })
  .superRefine((layout, ctx) => {
    for (const issue of validateLayoutStructure(layout.tiles)) ctx.addIssue({ code: 'custom', message: issue });
    if (layout.stars && !(layout.stars[0] <= layout.stars[1] && layout.stars[1] <= layout.stars[2])) {
      ctx.addIssue({ code: 'custom', path: ['stars'], message: 'Pragovi zvjezdica moraju rasti' });
    }
  });
export type PeaksLayout = z.infer<typeof PeaksLayoutSchema>;

/**
 * Standardni raspored načina (PLAN A1.9): Golf = 7 kolona po 5 karata, Piramida = 7 redova (28).
 * TriPeaks nema jedan standardni raspored (prototipi su u docs/examples/layouts).
 * Koordinate počinju od x = 1, pa je sto centriran u 9 kolona aplikacije.
 */
export function standardTiles(variant: Exclude<PeaksVariant, 'tripeaks'>): PeaksTileDraft[] {
  const tiles: PeaksTileDraft[] = [];
  if (variant === 'mahjong') return mahjongTower();
  if (variant === 'golf') {
    for (let col = 0; col < 7; col++) for (let r = 0; r < 5; r++) tiles.push({ id: `g${col}${r}`, kind: 'card', x: col + 1, y: r * 0.5, z: r });
  } else {
    for (let r = 0; r < 7; r++) for (let i = 0; i <= r; i++) tiles.push({ id: `p${r}${i}`, kind: 'card', x: (6 - r) * 0.5 + i + 1, y: r * 0.5, z: r });
  }
  return tiles;
}

/**
 * Mahjong "Toranj" (72 pločice): sloj 0 je 8 × 5, sloj 1 je 6 × 3 iznad sredine, sloj 2 je 4 × 2 između redova,
 * vrh su 2 pločice, a sa strane su po 2 pločice u sredini visine (kao "uši").
 */
function mahjongTower(): PeaksTileDraft[] {
  const tiles: PeaksTileDraft[] = [];
  const add = (id: string, x: number, y: number, z: number) => tiles.push({ id, kind: 'card', x, y, z });
  for (let r = 0; r < 5; r++) for (let c = 0; c < 8; c++) add(`m0${r}${c}`, c + 1, r, 0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 6; c++) add(`m1${r}${c}`, c + 2, r + 1, 1);
  for (let r = 0; r < 2; r++) for (let c = 0; c < 4; c++) add(`m2${r}${c}`, c + 3, r + 1.5, 2);
  add('m30', 4, 2, 3);
  add('m31', 5, 2, 3);
  add('mL0', 0, 1.5, 0);
  add('mL1', 0, 2.5, 0);
  add('mR0', 9, 1.5, 0);
  add('mR1', 9, 2.5, 0);
  return tiles;
}

/** Dvije pločice se preklapaju ako im se pravougaonici (1 × 1) sijeku. */
export function tilesOverlap(a: { x: number; y: number }, b: { x: number; y: number }): boolean {
  return Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1;
}

/** Računa coveredBy: b pokriva a ako se preklapaju i b je u višem sloju. */
export function compileLayout(draft: PeaksLayoutDraftInput): PeaksLayout {
  const tiles: PeaksTile[] = draft.tiles.map((t) => ({
    ...t,
    coveredBy: draft.tiles.filter((o) => o.id !== t.id && o.z > t.z && tilesOverlap(t, o)).map((o) => o.id),
  }));
  return PeaksLayoutSchema.parse({ ...draft, tiles });
}

/** Strukturne provjere layouta (bez pravila igre). Vraća listu grešaka. */
export function validateLayoutStructure(tiles: readonly PeaksTile[]): string[] {
  const errors: string[] = [];
  const byId = new Map(tiles.map((t) => [t.id, t]));
  if (byId.size !== tiles.length) errors.push('Id pločica nisu jedinstveni');

  for (const t of tiles) {
    for (const c of t.coveredBy) {
      if (!byId.has(c)) errors.push(`${t.id}: coveredBy sadrži nepostojeći ${c}`);
      if (c === t.id) errors.push(`${t.id}: pokriva samu sebe`);
    }
    if (t.lockedByKey) {
      const key = byId.get(t.lockedByKey);
      if (t.kind !== 'card') errors.push(`${t.id}: samo karta može biti pod lancem`);
      if (!key || key.kind !== 'key') errors.push(`${t.id}: lockedByKey mora pokazivati na ključ`);
    }
    const obstacles = TILE_OBSTACLES.filter((k) => t[k] !== undefined);
    const bonuses = TILE_BONUSES.filter((k) => t[k]);
    if (t.kind !== 'card' && (obstacles.length || bonuses.length)) errors.push(`${t.id}: prepreke i bonusi idu samo na kartu`);
    if (obstacles.length > 1) errors.push(`${t.id}: najviše jedna prepreka (${obstacles.join(', ')})`);
    if (bonuses.length > 1) errors.push(`${t.id}: najviše jedan bonus (${bonuses.join(', ')})`);
  }

  // ciklusi u pokrivanju bi značili da se pločica nikad ne može osloboditi
  const state = new Map<string, 0 | 1 | 2>();
  const visit = (id: string): boolean => {
    const s = state.get(id);
    if (s === 1) return true;
    if (s === 2) return false;
    state.set(id, 1);
    const cyc = (byId.get(id)?.coveredBy ?? []).some(visit);
    state.set(id, 2);
    return cyc;
  };
  if (tiles.some((t) => visit(t.id))) errors.push('Ciklus u pokrivanju pločica');
  else errors.push(...keyDeadlocks(tiles, byId));

  if (!tiles.some((t) => t.coveredBy.length === 0)) errors.push('Nijedna pločica nije slobodna na početku');
  return errors;
}

/**
 * Ključ ne smije biti, ni posredno, ispod karte koju sam otključava (PLAN A13.4): karta zavisi od onih koje je pokrivaju
 * i od svog ključa, pa ciklus u tim zavisnostima znači da se partija ne može završiti (i dva ključa koji drže jedan drugog).
 */
function keyDeadlocks(tiles: readonly PeaksTile[], byId: Map<string, PeaksTile>): string[] {
  if (!tiles.some((t) => t.lockedByKey)) return [];
  const deps = (t: PeaksTile) => (t.lockedByKey ? [...t.coveredBy, t.lockedByKey] : t.coveredBy);
  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  let found: string[] | null = null;
  const visit = (id: string): boolean => {
    const s = state.get(id);
    if (s === 1) {
      found = stack.slice(stack.indexOf(id));
      return true;
    }
    if (s === 2) return false;
    state.set(id, 1);
    stack.push(id);
    const t = byId.get(id);
    const cyc = !!t && deps(t).some(visit);
    stack.pop();
    state.set(id, 2);
    return cyc;
  };
  for (const t of tiles) {
    if (visit(t.id)) {
      const keys = [...new Set((found ?? []).filter((id) => byId.get(id)?.kind === 'key'))];
      return [`Ključ ${keys.join(', ')} je (posredno) ispod karte koju otključava: partija se ne može završiti`];
    }
  }
  return [];
}

/** Mahjong: najviše pločica u setu (PLAN A1.10). */
export const MAHJONG_MAX_TILES = 144;

/** Mahjong: paran broj pločica, najviše 144, bez ključeva i lanaca, pločice u istom sloju se ne preklapaju. */
export function validateMahjongLayout(tiles: readonly PeaksTileDraft[]): string[] {
  const errors: string[] = [];
  if (tiles.length % 2 !== 0) errors.push(`Mahjong treba paran broj pločica (sada ${tiles.length})`);
  if (tiles.length > MAHJONG_MAX_TILES) errors.push(`Mahjong ima najviše ${MAHJONG_MAX_TILES} pločica (sada ${tiles.length})`);
  // 2026-11-30: led, bomba, zlatna i sat rade i na pločicama; ključ, lanac, lokot boje i džoker ne (par su dvije obične pločice)
  if (tiles.some((t) => t.kind !== 'card' || MAHJONG_FORBIDDEN.some((k) => t[k] !== undefined)))
    errors.push('Mahjong nema ključeve, lance, lokote boje ni džokere (led, bomba, zlatna i sat mogu)');
  for (let i = 0; i < tiles.length; i++)
    for (let j = i + 1; j < tiles.length; j++) {
      const a = tiles[i]!;
      const b = tiles[j]!;
      if (a.z === b.z && tilesOverlap(a, b)) errors.push(`${a.id} i ${b.id} se preklapaju u istom sloju`);
    }
  return errors;
}

/** Provjera layouta naspram pravila: ima li dovoljno karata u špilu(ovima). */
export function validateLayoutForRules(layout: PeaksLayout, deckCount: number): string[] {
  if (layout.variant === 'mahjong') return validateMahjongLayout(layout.tiles);
  const cardTiles = layout.tiles.filter((t) => t.kind === 'card').length;
  const total = 52 * deckCount;
  const errors: string[] = [];
  // 1 karta ide otvorena na odlagalište, ostatak u špil
  if (cardTiles + 1 > total) errors.push(`Layout ima ${cardTiles} karata na stolu, a špil(ovi) imaju ${total}`);
  return errors;
}
