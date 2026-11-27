/**
 * Mahjong soliter (PLAN A1.10): pločice, slobodne pločice (vrh + lijeva ili desna strana) i rješivo dijeljenje.
 * Pločica (face) se čuva u `PeaksTileState.card` kao broj 0–41.
 */
import { createRng, type Rng } from '@peakspin/rng';
import type { PeaksLayout, TileId } from '@peakspin/rules-schema';

/**
 * 0–8 Krugovi 1–9, 9–17 Bambusi 1–9, 18–26 Znakovi 1–9 (po 4 primjerka),
 * 27–30 Vjetrovi (istok, jug, zapad, sjever), 31–33 Zmajevi (crveni, zeleni, bijeli) (po 4 primjerka),
 * 34–37 Cvijeće, 38–41 Godišnja doba (po 1 primjerak).
 */
export type MahjongFace = number;
export const MAHJONG_FACES = 42;

export type MahjongSuit = 'dots' | 'bamboo' | 'chars' | 'wind' | 'dragon' | 'flower' | 'season';

/** Boja i broj pločice (broj je 1–9 za boje, 1–4 za vjetrove, cvijeće i godišnja doba, 1–3 za zmajeve). */
export function mahjongFace(face: MahjongFace): { suit: MahjongSuit; n: number } {
  if (face < 9) return { suit: 'dots', n: face + 1 };
  if (face < 18) return { suit: 'bamboo', n: face - 8 };
  if (face < 27) return { suit: 'chars', n: face - 17 };
  if (face < 31) return { suit: 'wind', n: face - 26 };
  if (face < 34) return { suit: 'dragon', n: face - 30 };
  if (face < 38) return { suit: 'flower', n: face - 33 };
  return { suit: 'season', n: face - 37 };
}

/** Klasa za slaganje: svako cvijeće ide sa svakim cvijećem, isto za godišnja doba. */
const matchClass = (f: MahjongFace): number => (f >= 38 ? 38 : f >= 34 ? 34 : f);

export const mahjongMatch = (a: MahjongFace, b: MahjongFace): boolean => matchClass(a) === matchClass(b);

/** Zmajevi, cvijeće i godišnja doba nose više bodova. */
export const isSpecialFace = (f: MahjongFace): boolean => f >= 31;

/** Svih 72 para punog seta. */
export function fullPairs(): [MahjongFace, MahjongFace][] {
  const pairs: [MahjongFace, MahjongFace][] = [];
  for (let f = 0; f < 34; f++) pairs.push([f, f], [f, f]);
  pairs.push([34, 35], [36, 37], [38, 39], [40, 41]);
  return pairs;
}

// ─────────────────────────── susjedi i slobodne pločice ───────────────────────────

export interface MahjongIndex {
  /** pločice koje leže preko (viši sloj) */
  cover: Map<TileId, TileId[]>;
  /** susjedi u istom sloju, lijevo i desno */
  left: Map<TileId, TileId[]>;
  right: Map<TileId, TileId[]>;
  /** pločice čija se slobodnost može promijeniti kad se ova ukloni (ispod nje i pored nje) */
  touches: Map<TileId, TileId[]>;
}

const indexes = new WeakMap<PeaksLayout, MahjongIndex>();

/** Indeks se računa jednom po rasporedu (čista funkcija rasporeda). */
export function mahjongIndex(layout: PeaksLayout): MahjongIndex {
  const cached = indexes.get(layout);
  if (cached) return cached;
  const ix: MahjongIndex = { cover: new Map(), left: new Map(), right: new Map(), touches: new Map() };
  for (const t of layout.tiles) {
    ix.cover.set(t.id, t.coveredBy);
    ix.left.set(t.id, []);
    ix.right.set(t.id, []);
    ix.touches.set(t.id, []);
  }
  for (const t of layout.tiles) {
    for (const c of t.coveredBy) ix.touches.get(c)!.push(t.id);
    for (const o of layout.tiles) {
      if (o.id === t.id || o.z !== t.z || Math.abs(o.y - t.y) >= 1) continue;
      if (o.x === t.x - 1) ix.left.get(t.id)!.push(o.id);
      else if (o.x === t.x + 1) ix.right.get(t.id)!.push(o.id);
      else continue;
      ix.touches.get(o.id)!.push(t.id);
    }
  }
  indexes.set(layout, ix);
  return ix;
}

/** Slobodna: ništa preko nje i slobodna lijeva ili desna strana (među pločicama koje su još na stolu). */
export function mahjongFreeIn(ix: MahjongIndex, id: TileId, present: (id: TileId) => boolean): boolean {
  if (ix.cover.get(id)!.some(present)) return false;
  return !ix.left.get(id)!.some(present) || !ix.right.get(id)!.some(present);
}

// ─────────────────────────── rješivo dijeljenje ───────────────────────────

/**
 * Raspored pločica koji se sigurno može očistiti: nasumično skidaj po dvije slobodne pozicije dok se sto ne isprazni
 * (taj redoslijed je rješenje), pa svakom paru pozicija daj par pločica. Zaglavljen pokušaj se ponavlja.
 */
export function solvableFaces(layout: PeaksLayout, ids: readonly TileId[], pairs: readonly [MahjongFace, MahjongFace][], rng: Rng): Record<TileId, MahjongFace> {
  const ix = mahjongIndex(layout);
  for (let attempt = 0; attempt < 200; attempt++) {
    const present = new Set(ids);
    const has = (id: TileId) => present.has(id);
    const order: [TileId, TileId][] = [];
    while (present.size > 0) {
      const free = ids.filter((id) => present.has(id) && mahjongFreeIn(ix, id, has));
      if (free.length < 2) break;
      const a = rng.pick(free);
      const b = rng.pick(free.filter((id) => id !== a));
      present.delete(a);
      present.delete(b);
      order.push([a, b]);
    }
    if (present.size > 0) continue;
    const faces: Record<TileId, MahjongFace> = {};
    order.forEach(([a, b], i) => {
      const [f1, f2] = pairs[i]!;
      const swap = rng.next() < 0.5;
      faces[a] = swap ? f2 : f1;
      faces[b] = swap ? f1 : f2;
    });
    return faces;
  }
  // raspored koji se ne može očistiti nikako (npr. dvije pločice jedna na drugoj): samo izmiješaj
  const flat = rng.shuffle(pairs.flat());
  return Object.fromEntries(ids.map((id, i) => [id, flat[i]!]));
}

/** Pločice za novu partiju: nasumičan podskup parova punog seta, raspoređen rješivo. */
export function dealMahjong(layout: PeaksLayout, seed: string): Record<TileId, MahjongFace> {
  const rng = createRng(seed, 'peaks', 'mahjong');
  const pairs = rng.shuffle(fullPairs()).slice(0, layout.tiles.length / 2);
  return solvableFaces(
    layout,
    layout.tiles.map((t) => t.id),
    pairs,
    rng,
  );
}

/** Miješanje preostalih pločica (n-to miješanje u partiji): isti simboli, nov rješiv raspored. */
export function reshuffleMahjong(layout: PeaksLayout, seed: string, n: number, remaining: Record<TileId, MahjongFace>): Record<TileId, MahjongFace> {
  const rng = createRng(seed, 'peaks', 'mahjong-shuffle', n);
  const ids = layout.tiles.map((t) => t.id).filter((id) => id in remaining);
  const byClass = new Map<number, MahjongFace[]>();
  for (const id of ids) {
    const f = remaining[id]!;
    const list = byClass.get(matchClass(f)) ?? [];
    list.push(f);
    byClass.set(matchClass(f), list);
  }
  const pairs: [MahjongFace, MahjongFace][] = [];
  for (const list of byClass.values()) for (let i = 0; i + 1 < list.length; i += 2) pairs.push([list[i]!, list[i + 1]!]);
  return solvableFaces(layout, ids, rng.shuffle(pairs), rng);
}
