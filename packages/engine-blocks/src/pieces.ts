import { createRng } from '@peakspin/rng';
import { BLOCK_KINDS, type BlockKind } from './types';

/** Osnovni oblik u kutiji n × n (rot 0). */
const BASE: Record<BlockKind, { n: number; cells: [number, number][] }> = {
  I: { n: 4, cells: [[0, 1], [1, 1], [2, 1], [3, 1]] },
  O: { n: 2, cells: [[0, 0], [1, 0], [0, 1], [1, 1]] },
  T: { n: 3, cells: [[1, 0], [0, 1], [1, 1], [2, 1]] },
  S: { n: 3, cells: [[1, 0], [2, 0], [0, 1], [1, 1]] },
  Z: { n: 3, cells: [[0, 0], [1, 0], [1, 1], [2, 1]] },
  J: { n: 3, cells: [[0, 0], [0, 1], [1, 1], [2, 1]] },
  L: { n: 3, cells: [[2, 0], [0, 1], [1, 1], [2, 1]] },
};

/** Okret u smjeru kazaljke unutar kutije: (x, y) → (n − 1 − y, x). */
const rotateCw = (cells: [number, number][], n: number): [number, number][] => cells.map(([x, y]) => [n - 1 - y, x]);

const SHAPES: Record<BlockKind, [number, number][][]> = Object.fromEntries(
  BLOCK_KINDS.map((k) => {
    const { n, cells } = BASE[k];
    const rots = [cells];
    for (let r = 1; r < 4; r++) rots.push(rotateCw(rots[r - 1]!, n));
    return [k, rots];
  }),
) as Record<BlockKind, [number, number][][]>;

export const boxSize = (kind: BlockKind) => BASE[kind].n;
/** Kocke komada u kutiji za dati okret. */
export const pieceCells = (kind: BlockKind, rot: number): readonly [number, number][] => SHAPES[kind][((rot % 4) + 4) % 4]!;
export const kindValue = (kind: BlockKind) => BLOCK_KINDS.indexOf(kind) + 1;
export const kindOfValue = (v: number): BlockKind | null => (v >= 1 && v <= 7 ? BLOCK_KINDS[v - 1]! : null);

/** "Vreća" od 7: svaki komad tačno jednom u svakih 7, redoslijed iz seeda. Isti seed = isti niz za sve igrače. */
export function pieceAt(seed: string, index: number): BlockKind {
  const bag = Math.floor(index / 7);
  const order = createRng(seed, 'blocks', 'bag', bag).shuffle(BLOCK_KINDS);
  return order[index % 7]!;
}

export function pieceSequence(seed: string, from: number, count: number): BlockKind[] {
  return Array.from({ length: count }, (_, i) => pieceAt(seed, from + i));
}

/** Pomaci kad okret ne stane na mjesto (zid, kocke): prvo isto mjesto, pa lijevo, desno, gore jedno, pa dva u stranu. */
export const ROTATE_KICKS: readonly [number, number][] = [
  [0, 0],
  [-1, 0],
  [1, 0],
  [0, -1],
  [-2, 0],
  [2, 0],
];
