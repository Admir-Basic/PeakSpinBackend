import type { ActionRejection } from '@peakspin/engine-core';
import type { BlocksRules } from '@peakspin/rules-schema';

/** Blokovi nemaju rasporeda: partija je samo seed (niz komada). */
export type BlocksSetup = Record<string, never>;

/** Sedam komada od po četiri kocke. Na tabli je komad zapisan kao indeks + 1 (1–7), 8 = sivi red (dvoboj). */
export const BLOCK_KINDS = ['I', 'O', 'T', 'S', 'Z', 'J', 'L'] as const;
export type BlockKind = (typeof BLOCK_KINDS)[number];
export const GARBAGE_CELL = 8;

export type BlocksStatus = 'ready' | 'playing' | 'ended';
/** topOut = tabla puna (novi komad nema mjesta ili je zaključan iznad table), target = obrisan cilj redova */
export type BlocksEndReason = 'topOut' | 'timeUp' | 'target' | 'forfeit' | 'raceEnded';

/** Komad u igri: `x`, `y` = gornji lijevi ugao kutije komada (n × n), `rot` 0–3 (u smjeru kazaljke). */
export interface ActivePiece {
  kind: BlockKind;
  rot: number;
  x: number;
  y: number;
}

export interface BlocksState {
  readonly rules: BlocksRules;
  readonly seed: string;
  status: BlocksStatus;
  endReason: BlocksEndReason | null;
  nowMs: number;
  /** 0 = bez vremena */
  timeLimitMs: number;

  cols: number;
  rows: number;
  /** red po red odozgo, `rows * cols`; 0 = prazno */
  board: number[];
  active: ActivePiece | null;
  /** redni broj sljedećeg komada iz niza (niz zavisi samo od seeda) */
  pieceIndex: number;
  hold: BlockKind | null;
  /** sačuvano već u ovom komadu */
  holdUsed: boolean;

  /** apsolutno vrijeme (ms) sljedećeg pada za jedno polje */
  fallAt: number;
  /** komad stoji na dnu: vrijeme zaključavanja; null dok pada */
  lockAt: number | null;
  lockResets: number;

  score: number;
  lines: number;
  level: number;
  /** uzastopni komadi koji brišu redove: -1 = nema niza, 0 = prvo brisanje, 1+ = niz */
  combo: number;
  maxCombo: number;
  pieces: number;
  quads: number;
  perfectClears: number;

  /** dvoboj: sivi redovi koji čekaju (dođu ispod table kad se sljedeći komad zaključa bez brisanja) */
  incoming: number;
  /** dvoboj: koliko puta su sivi redovi ušli (rupa je iz seeda po ovom broju) */
  garbageBatches: number;
  /** dvoboj: poslano protivnicima / primljeno ukupno */
  sent: number;
  received: number;
}

export type BlocksAction =
  | { type: 'start'; at: 0 }
  | { type: 'move'; at: number; dx: -1 | 1 }
  | { type: 'rotate'; at: number; dir: -1 | 1 }
  /** spusti jedno polje (+bodovi po polju) */
  | { type: 'softDrop'; at: number }
  /** baci do dna i zaključaj odmah */
  | { type: 'hardDrop'; at: number }
  | { type: 'hold'; at: number }
  /** samo vrijeme (pad, zaključavanje, kraj vremena) */
  | { type: 'tick'; at: number }
  /** dvoboj: protivnik je poslao sive redove (stižu kroz sobu, upisuju se u replay primaoca) */
  | { type: 'garbage'; at: number; lines: number }
  | { type: 'forfeit'; at: number }
  | { type: 'raceEnd'; at: number };

export type BlocksRejectionCode = 'NOT_STARTED' | 'ALREADY_STARTED' | 'ENDED' | 'TIME_ORDER' | 'BLOCKED' | 'GROUNDED' | 'NO_ROTATE' | 'HOLD_DISABLED' | 'HOLD_USED' | 'VERSUS_OFF' | 'BAD_LINES';
export type BlocksRejection = ActionRejection<BlocksRejectionCode>;

export type BlocksEvent =
  | { type: 'started'; timeLimitMs: number }
  | { type: 'spawned'; kind: BlockKind }
  | { type: 'moved'; dx: number }
  | { type: 'rotated'; dir: number; kicked: boolean }
  | { type: 'held'; kind: BlockKind; swapped: BlockKind | null }
  | { type: 'hardDropped'; distance: number }
  /** komad zaključan; `cells` = [x, y] na tabli */
  | { type: 'locked'; kind: BlockKind; cells: [number, number][] }
  /** `rows` = indeksi obrisanih redova prije brisanja (odozgo) */
  | { type: 'cleared'; rows: number[]; count: number; points: number; combo: number; perfect: boolean }
  | { type: 'levelUp'; level: number }
  /** dvoboj: redovi za protivnike (poslije poništavanja onih koji čekaju) */
  | { type: 'attack'; lines: number }
  /** dvoboj: stigli redovi od protivnika (čekaju) i koliko ih ukupno čeka */
  | { type: 'garbageQueued'; lines: number; incoming: number }
  /** dvoboj: vlastito brisanje poništilo redove koji čekaju */
  | { type: 'garbageCancelled'; lines: number; incoming: number }
  /** dvoboj: sivi redovi ušli ispod table (`hole` = kolona rupe) */
  | { type: 'garbageAdded'; lines: number; hole: number }
  | { type: 'ended'; reason: BlocksEndReason; result: BlocksResult };

export interface BlocksResult {
  score: number;
  lines: number;
  level: number;
  pieces: number;
  maxCombo: number;
  quads: number;
  perfectClears: number;
  /** dvoboj: poslani i primljeni sivi redovi */
  sent: number;
  received: number;
  targetReached: boolean;
  endReason: BlocksEndReason;
  durationMs: number;
}
