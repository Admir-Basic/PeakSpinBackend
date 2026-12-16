/**
 * Tabla Saća (PLAN A18.2): šestouglovi "šiljkom gore" u aksijalnim koordinatama (q, r), veliki šestougao
 * poluprečnika R = sva polja sa |q| ≤ R, |r| ≤ R, |q + r| ≤ R. Polja su numerisana red po red odozgo
 * (r = −R … R), u redu slijeva nadesno.
 *
 * Tri smjera redova: 0 = vodoravno (isti r), 1 = ukoso "\" (isti q), 2 = ukoso "/" (isti s = −q − r).
 * Rupe (`x` u početnoj tabli) nisu dio table ni redova.
 */
export interface HexCell {
  q: number;
  r: number;
}

export interface HexLine {
  dir: 0 | 1 | 2;
  cells: number[];
}

export interface HexGeometry {
  radius: number;
  cells: HexCell[];
  /** indeks polja po "q,r" */
  index: Map<string, number>;
  /** rupa: nije dio table */
  hole: boolean[];
  /** redovi (bez rupa, bar 2 polja) */
  lines: HexLine[];
  /** redovi kroz polje (indeksi u `lines`) */
  linesOf: number[][];
  /** susjedi polja u šest smjerova (E, SE, SW, W, NW, NE); −1 = van table ili rupa */
  neighbors: number[][];
  /** broj redova po visini (2R + 1) */
  rows: number;
}

/** šest smjerova oko polja: E, SE, SW, W, NW, NE */
export const HEX_DIRS: readonly (readonly [number, number])[] = [
  [1, 0],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [0, -1],
  [1, -1],
];

/** polja reda `row` (0 = gornji) za poluprečnik R: q od max(−R, −R − r) do min(R, R − r) */
export function rowRange(radius: number, row: number): { r: number; q0: number; q1: number } {
  const r = row - radius;
  return { r, q0: Math.max(-radius, -radius - r), q1: Math.min(radius, radius - r) };
}

const cache = new Map<string, HexGeometry>();

/**
 * Geometrija table poluprečnika `radius`; `holeRows` = redovi početne table (znak `x` = rupa).
 * Ista tabla = isti objekat (keš), pa se geometrija ne računa pri svakom potezu.
 */
export function hexGeometry(radius: number, holeRows: readonly string[] = []): HexGeometry {
  const holeKey = holeRows.some((row) => row.includes('x')) ? holeRows.map((row) => row.replace(/[^x]/g, '.')).join('/') : '';
  const key = `${radius}|${holeKey}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const cells: HexCell[] = [];
  const index = new Map<string, number>();
  const hole: boolean[] = [];
  const rows = radius * 2 + 1;
  for (let row = 0; row < rows; row++) {
    const { r, q0, q1 } = rowRange(radius, row);
    for (let q = q0; q <= q1; q++) {
      index.set(`${q},${r}`, cells.length);
      hole.push(holeRows[row]?.[q - q0] === 'x');
      cells.push({ q, r });
    }
  }
  const at = (q: number, r: number) => {
    const i = index.get(`${q},${r}`);
    return i === undefined || hole[i] ? -1 : i;
  };
  const neighbors = cells.map(({ q, r }) => HEX_DIRS.map(([dq, dr]) => at(q + dq, r + dr)));

  const lines: HexLine[] = [];
  const add = (dir: 0 | 1 | 2, pick: (c: HexCell) => number) => {
    for (let v = -radius; v <= radius; v++) {
      const line = cells.flatMap((c, i) => (pick(c) === v && !hole[i] ? [i] : []));
      if (line.length >= 2) lines.push({ dir, cells: line });
    }
  };
  add(0, (c) => c.r);
  add(1, (c) => c.q);
  add(2, (c) => -c.q - c.r);
  const linesOf = cells.map(() => [] as number[]);
  lines.forEach((l, li) => l.cells.forEach((i) => linesOf[i]!.push(li)));

  const g: HexGeometry = { radius, cells, index, hole, lines, linesOf, neighbors, rows };
  cache.set(key, g);
  return g;
}

/** Polje na (q, r) ili −1 (van table, rupa). */
export function cellAt(g: HexGeometry, q: number, r: number): number {
  const i = g.index.get(`${q},${r}`);
  return i === undefined || g.hole[i] ? -1 : i;
}

/** Središte polja u jedinicama "poluprečnik šestougla = 1" (šiljak gore); (0, 0) = središte table. */
export function hexCenter(q: number, r: number): [number, number] {
  return [Math.sqrt(3) * (q + r / 2), 1.5 * r];
}
