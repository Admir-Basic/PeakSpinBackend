/**
 * Oblici komada (PLAN A17.3): kocke zapisane kao redovi (`x` = kocka). Komadi se ne okreću, pa je svaki
 * položaj svoj oblik. Boja (1–7) je po porodici oblika, da se komad prepozna po boji.
 * Težine: manji komadi češći, kvadrat 3 × 3, pravougaonik 2 × 3, linija od 5 i veliki ugao rijetki
 * (bot sa ovim težinama igra većinom 80–350 komada, prosjek ~165).
 */
export interface ShapeDef {
  id: string;
  rows: string[];
  /** 1 crvena ♥, 2 narandžasta ♦, 3 zelena ♣, 4 plava ♠, 5 ljubičasta vrh, 6 žuta zvijezda, 7 tirkizna vrh */
  color: number;
  weight: number;
}

export const BLOCKFIT_COLORS = 7;

const S = (id: string, color: number, weight: number, ...rows: string[]): ShapeDef => ({ id, rows, color, weight });

export const SHAPES: readonly ShapeDef[] = [
  S('dot', 6, 3, 'x'),
  S('i2h', 4, 5, 'xx'),
  S('i2v', 4, 5, 'x', 'x'),
  S('i3h', 4, 6, 'xxx'),
  S('i3v', 4, 6, 'x', 'x', 'x'),
  S('i4h', 7, 5, 'xxxx'),
  S('i4v', 7, 5, 'x', 'x', 'x', 'x'),
  S('i5h', 7, 1, 'xxxxx'),
  S('i5v', 7, 1, 'x', 'x', 'x', 'x', 'x'),
  S('c3a', 3, 4, 'xx', 'x.'),
  S('c3b', 3, 4, 'xx', '.x'),
  S('c3c', 3, 4, 'x.', 'xx'),
  S('c3d', 3, 4, '.x', 'xx'),
  S('o2', 1, 7, 'xx', 'xx'),
  S('r23', 1, 2, 'xxx', 'xxx'),
  S('r32', 1, 2, 'xx', 'xx', 'xx'),
  S('o3', 1, 1, 'xxx', 'xxx', 'xxx'),
  S('t1', 5, 3, 'xxx', '.x.'),
  S('t2', 5, 3, '.x.', 'xxx'),
  S('t3', 5, 3, 'x.', 'xx', 'x.'),
  S('t4', 5, 3, '.x', 'xx', '.x'),
  S('l1', 2, 3, 'x.', 'x.', 'xx'),
  S('l2', 2, 3, 'xxx', 'x..'),
  S('l3', 2, 3, 'xx', '.x', '.x'),
  S('l4', 2, 3, '..x', 'xxx'),
  S('j1', 2, 3, '.x', '.x', 'xx'),
  S('j2', 2, 3, 'x..', 'xxx'),
  S('j3', 2, 3, 'xx', 'x.', 'x.'),
  S('j4', 2, 3, 'xxx', '..x'),
  S('s1', 3, 2, '.xx', 'xx.'),
  S('s2', 3, 2, 'x.', 'xx', '.x'),
  S('z1', 3, 2, 'xx.', '.xx'),
  S('z2', 3, 2, '.x', 'xx', 'x.'),
  S('c5a', 5, 1, 'xxx', 'x..', 'x..'),
  S('c5b', 5, 1, 'xxx', '..x', '..x'),
  S('c5c', 5, 1, 'x..', 'x..', 'xxx'),
  S('c5d', 5, 1, '..x', '..x', 'xxx'),
];

/** kocke oblika kao [dx, dy] od gornjeg lijevog ugla */
export function shapeCells(shape: number): [number, number][] {
  const def = SHAPES[shape];
  if (!def) return [];
  const out: [number, number][] = [];
  def.rows.forEach((row, dy) => [...row].forEach((ch, dx) => ch === 'x' && out.push([dx, dy])));
  return out;
}

export function shapeSize(shape: number): { w: number; h: number } {
  const def = SHAPES[shape];
  if (!def) return { w: 0, h: 0 };
  return { w: Math.max(...def.rows.map((r) => r.length)), h: def.rows.length };
}

export const shapeCellCount = (shape: number) => shapeCells(shape).length;
