import type { LudoBoardShape, LudoRules, LudoTrailField, LudoTrailKind } from '@peakspin/rules-schema';

/**
 * Opšti opis table: engine ne zna za krst ni koordinate, samo za stazu, start svake boje i kućicu.
 * Crtež (koordinate polja) je stvar aplikacije. Novi oblik (krug, šestougao) = novi unos ovdje.
 * Planinska staza (`trail`, kampanja, PLAN A16.8 faza 6) nije krug: svi kreću sa polja 0 i idu do vrha
 * (polje `track`), koji prima sve figure.
 */
export interface LudoBoard {
  shape: LudoBoardShape;
  /** broj polja staze */
  track: number;
  /** koliko boja tabla ima */
  colors: number;
  /** apsolutno polje starta po boji */
  starts: number[];
  /** mjesta u kućici (na stazi: 1 = vrh, a on prima sve figure) */
  home: number;
}

/** klasičan krst: 40 polja, startovi na 0, 10, 20, 30, kućica od 4 polja */
const PLUS: LudoBoard = { shape: 'plus', track: 40, colors: 4, starts: [0, 10, 20, 30], home: 4 };

/** Tabla oblika bez dodatnih podataka (plus). Staza zavisi od pravila: `ludoBoardOf`. */
export function ludoBoard(shape: LudoBoardShape): LudoBoard {
  if (shape === 'trail') return { shape: 'trail', track: 40, colors: 4, starts: [0, 0, 0, 0], home: 1 };
  return PLUS;
}

/** Tabla iz pravila (staza ima svoju dužinu). */
export function ludoBoardOf(rules: Pick<LudoRules, 'board' | 'trail'>): LudoBoard {
  if (rules.board.shape === 'trail') return { shape: 'trail', track: rules.trail.length, colors: 4, starts: [0, 0, 0, 0], home: 1 };
  return PLUS;
}

/** apsolutno polje staze za napredak `p` boje `color` (samo 0 ≤ p < track) */
export function absField(board: LudoBoard, color: number, p: number): number {
  return (board.starts[color]! + p) % board.track;
}

export interface TrailCell {
  kind: LudoTrailKind;
  /** žičara: odredište */
  to?: number;
  /** most: koliko prelazaka izdrži */
  hold?: number;
}

const trailCache = new WeakMap<object, (TrailCell | null)[]>();

/**
 * Polja staze po broju (null = obično polje). Polje 0 je uvijek kamp. Neispravna polja (izvan staze, žičara
 * unazad ili preko vrha, dva puta isto polje) se zanemare, pa je engine siguran i sa lošim pravilima.
 */
export function trailCells(rules: Pick<LudoRules, 'trail'>): (TrailCell | null)[] {
  const t = rules.trail;
  const hit = trailCache.get(t);
  if (hit) return hit;
  const cells: (TrailCell | null)[] = Array.from({ length: t.length }, () => null);
  cells[0] = { kind: 'camp' };
  for (const f of t.fields as LudoTrailField[]) {
    if (f.at <= 0 || f.at >= t.length || cells[f.at]) continue;
    if (f.kind === 'lift' && (f.to === undefined || f.to <= f.at || f.to >= t.length)) continue;
    cells[f.at] = { kind: f.kind, ...(f.kind === 'lift' ? { to: f.to! } : {}), ...(f.kind === 'bridge' ? { hold: f.hold ?? 3 } : {}) };
  }
  trailCache.set(t, cells);
  return cells;
}
