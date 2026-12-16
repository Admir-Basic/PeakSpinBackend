import { hexCenter } from './geometry';

/**
 * Komadi Saća (PLAN A18.2): 1–4 šestougla, zapisani kao pomaci (dq, dr) od prvog polja (uvijek [0, 0]).
 * Komadi se ne okreću, pa je svaki položaj svoj oblik. Boja (1–7) je po porodici.
 * Težine: manji komadi češći, propeler i luk rijetki.
 */
export interface HexShapeDef {
  id: string;
  cells: readonly (readonly [number, number])[];
  /** 1 crvena, 2 narandžasta, 3 zelena, 4 plava, 5 ljubičasta, 6 žuta, 7 tirkizna */
  color: number;
  weight: number;
}

export const HEXA_COLORS = 7;

const S = (id: string, color: number, weight: number, cells: [number, number][]): HexShapeDef => {
  // prvo polje je sidro (0, 0): pomjeri sve tako da prvo polje bude u nuli
  const [q0, r0] = cells[0]!;
  return { id, color, weight, cells: cells.map(([q, r]) => [q - q0, r - r0] as const) };
};

export const HEX_SHAPES: readonly HexShapeDef[] = [
  S('mono', 6, 4, [[0, 0]]),
  // dva: vodoravno, "\" i "/"
  S('d2e', 4, 5, [[0, 0], [1, 0]]),
  S('d2se', 4, 5, [[0, 0], [0, 1]]),
  S('d2sw', 4, 5, [[0, 0], [-1, 1]]),
  // tri u nizu
  S('i3e', 7, 3, [[0, 0], [1, 0], [2, 0]]),
  S('i3se', 7, 3, [[0, 0], [0, 1], [0, 2]]),
  S('i3sw', 7, 3, [[0, 0], [-1, 1], [-2, 2]]),
  // trokut (šiljak dole / gore)
  S('triD', 1, 4, [[0, 0], [1, 0], [0, 1]]),
  S('triU', 1, 4, [[0, 0], [-1, 1], [0, 1]]),
  // savijena trojka: središte + dva susjeda pod 120°
  S('v1', 3, 2, [[1, 0], [0, 0], [-1, 1]]),
  S('v2', 3, 2, [[0, 1], [0, 0], [-1, 0]]),
  S('v3', 3, 2, [[-1, 1], [0, 0], [0, -1]]),
  S('v4', 3, 2, [[-1, 0], [0, 0], [1, -1]]),
  S('v5', 3, 2, [[0, -1], [0, 0], [1, 0]]),
  S('v6', 3, 2, [[1, -1], [0, 0], [0, 1]]),
  // četiri u nizu
  S('i4e', 7, 2, [[0, 0], [1, 0], [2, 0], [3, 0]]),
  S('i4se', 7, 2, [[0, 0], [0, 1], [0, 2], [0, 3]]),
  S('i4sw', 7, 2, [[0, 0], [-1, 1], [-2, 2], [-3, 3]]),
  // romb (dva trokuta)
  S('rh1', 2, 3, [[0, 0], [1, 0], [0, 1], [1, 1]]),
  S('rh2', 2, 3, [[0, 0], [0, 1], [-1, 1], [-1, 2]]),
  S('rh3', 2, 3, [[0, 0], [1, 0], [-1, 1], [0, 1]]),
  // propeler: središte + tri susjeda svaki drugi
  S('pr1', 5, 1, [[0, -1], [0, 0], [1, 0], [-1, 1]]),
  S('pr2', 5, 1, [[1, -1], [0, 0], [-1, 0], [0, 1]]),
  // luk: četiri polja oko praznog središta
  S('arcD', 5, 1, [[-1, 0], [0, -1], [1, -1], [1, 0]]),
  S('arcU', 5, 1, [[-1, 0], [-1, 1], [0, 1], [1, 0]]),
];

export const hexShapeCells = (shape: number): readonly (readonly [number, number])[] => HEX_SHAPES[shape]?.cells ?? [];
export const hexShapeCellCount = (shape: number) => hexShapeCells(shape).length;

/**
 * Središta polja komada (jedinica = poluprečnik šestougla) pomjerena tako da je okvir komada od (0, 0);
 * `w`, `h` = širina i visina okvira sa samim šestouglovima (za crtanje u ladici).
 */
export function hexShapeLayout(shape: number): { centers: [number, number][]; w: number; h: number } {
  const pts = hexShapeCells(shape).map(([q, r]) => hexCenter(q, r));
  if (!pts.length) return { centers: [], w: 0, h: 0 };
  const hw = Math.sqrt(3) / 2;
  const minX = Math.min(...pts.map((p) => p[0])) - hw;
  const minY = Math.min(...pts.map((p) => p[1])) - 1;
  const maxX = Math.max(...pts.map((p) => p[0])) + hw;
  const maxY = Math.max(...pts.map((p) => p[1])) + 1;
  return { centers: pts.map(([x, y]) => [x - minX, y - minY]), w: maxX - minX, h: maxY - minY };
}
