import type { ActionRejection } from '@peakspin/engine-core';
import type { BlocksRules } from '@peakspin/rules-schema';

/** Blokovi nemaju rasporeda: partija je samo seed (niz komada). */
export type BlocksSetup = Record<string, never>;

/** Sedam komada od po četiri kocke. Na tabli je komad zapisan kao indeks + 1 (1–7), 8 = sivi red / kamen. */
export const BLOCK_KINDS = ['I', 'O', 'T', 'S', 'Z', 'J', 'L'] as const;
export type BlockKind = (typeof BLOCK_KINDS)[number];
export const GARBAGE_CELL = 8;
/** prepreke (kampanja, PLAN A16 faza 4) */
export const STONE_CELL = 8;
/** led: prvo popunjavanje reda ga samo napukne (kocke komada iz reda se odbace), drugo obriše red */
export const ICE_CELL = 9;
export const CRACKED_ICE_CELL = 10;
/** bomba: odbrojava komade (`obstacles.bombPieces`); obrisan red sa njom je gasi */
export const BOMB_CELL = 11;
/** zlatna kocka: obrisan red sa njom daje bonus */
export const GOLD_CELL = 12;
/** ključ: obrisan red sa ključem pretvori sve lokote u kamen */
export const KEY_CELL = 13;
/** lokot: red sa lokotom se ne briše dok je lokot zaključan */
export const LOCK_CELL = 14;
/** prepreke koje se broje za `obstaclesLeft` (kamen nije prepreka) */
export const isObstacle = (c: number) => c >= ICE_CELL && c <= LOCK_CELL;

export type BlocksStatus = 'ready' | 'playing' | 'ended';
/** topOut = tabla puna (novi komad nema mjesta ili je zaključan iznad table), target = obrisan cilj redova */
/** exploded = bomba je odbrojala do nule, cleared = nestale sve prepreke (`obstacles.clearToWin`) */
export type BlocksEndReason = 'topOut' | 'timeUp' | 'target' | 'cleared' | 'exploded' | 'forfeit' | 'raceEnded';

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

  /** prepreke: komada do eksplozije bombe (null = nema bombe ili ne odbrojava) */
  bombLeft: number | null;
  goldCollected: number;
  goldTotal: number;
  /** prepreka na početku (bez kamena) */
  obstaclesStart: number;
  /** boss: vrijeme sljedećeg reda kamenja odozdo (null = isključeno) */
  riseAt: number | null;
  rises: number;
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
  /** prepreke: led napukao (red ostaje, kocke komada iz njega su odbačene), zlato skupljeno, ključ otvorio lokote, bomba */
  | { type: 'iceCracked'; count: number; rows: number[] }
  | { type: 'goldCollected'; count: number; points: number }
  | { type: 'unlocked'; locks: number }
  | { type: 'bombTick'; left: number }
  | { type: 'bombDefused' }
  | { type: 'bombExploded' }
  /** boss: odozdo je izašao red kamenja (`hole` = kolona rupe) */
  | { type: 'rose'; hole: number }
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
  /** kampanja: nestale sve prepreke */
  cleared: boolean;
  obstaclesLeft: number;
  goldCollected: number;
  goldTotal: number;
  timeLeftMs: number;
  endReason: BlocksEndReason;
  durationMs: number;
}
