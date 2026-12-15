import type { LudoBoardShape } from '@peakspin/rules-schema';

/**
 * Opšti opis table: engine ne zna za krst ni koordinate, samo za stazu u krug, start svake boje i kućicu.
 * Crtež (koordinate polja) je stvar aplikacije. Novi oblik (krug, šestougao, planinska staza, PLAN A16.8)
 * = novi unos ovdje.
 */
export interface LudoBoard {
  shape: LudoBoardShape;
  /** broj polja staze */
  track: number;
  /** koliko boja tabla ima */
  colors: number;
  /** apsolutno polje starta po boji */
  starts: number[];
  /** mjesta u kućici */
  home: number;
}

const BOARDS: Record<LudoBoardShape, LudoBoard> = {
  /** klasičan krst: 40 polja, startovi na 0, 10, 20, 30, kućica od 4 polja */
  plus: { shape: 'plus', track: 40, colors: 4, starts: [0, 10, 20, 30], home: 4 },
};

export function ludoBoard(shape: LudoBoardShape): LudoBoard {
  return BOARDS[shape];
}

/** apsolutno polje staze za napredak `p` boje `color` (samo 0 ≤ p < track) */
export function absField(board: LudoBoard, color: number, p: number): number {
  return (board.starts[color]! + p) % board.track;
}
