import type { ActionRejection } from '@peakspin/engine-core';
import type { BlockFitRules } from '@peakspin/rules-schema';

/** Slagalica nema rasporeda: partija je samo seed (niz komada). */
export type BlockFitSetup = Record<string, never>;

/**
 * Polje table: 0 prazno, 1–7 obična kocka te boje, a od 8 prepreke (kampanja, PLAN A17 faza 5).
 * Sve što nije 0 zauzima polje i puni liniju.
 */
export const STONE = 8;
/** led: prvo čišćenje ga napukne (ostaje na mjestu), drugo ga skine */
export const ICE = 9;
export const ICE_CRACKED = 10;
/** zlato: čišćenje ga skupi (`obstacles.goldPoints`) */
export const GOLD = 11;
/** bomba: odbrojava komade (`bombLeft`), čišćenje je gasi */
export const BOMB = 12;
/** ključ: čišćenje ga skupi; kad nema više ključeva, svi lokoti postanu kamen */
export const KEY = 13;
/** lokot: ostaje na mjestu dok ima ključeva na tabli */
export const LOCK = 14;
/** prepreke za `obstaclesLeft` (kamen nije prepreka) */
export const isObstacle = (c: number) => c >= ICE && c <= LOCK;
export const START_CELL: Record<string, number> = { '.': 0, '#': STONE, I: ICE, G: GOLD, B: BOMB, K: KEY, L: LOCK };

/** Booster u partiji: ↶ vrati zadnji komad, 🔨 ukloni jednu kocku, 🔄 nova tri komada. */
export const BLOCKFIT_BOOSTERS = ['undo', 'hammer', 'shuffle'] as const;
export type BlockFitBooster = (typeof BLOCKFIT_BOOSTERS)[number];

/** Komad u ladici: indeks oblika iz `SHAPES` i boja (1–7). */
export interface TrayPiece {
  shape: number;
  color: number;
}

export type BlockFitStatus = 'ready' | 'playing' | 'ended';
/**
 * noMoves = nijedan komad iz ladice ne staje; target = ispunjen cilj (kampanja); outOfPieces = potrošeni
 * komadi (`limits.pieces`) bez cilja; exploded = bomba je odbrojala do nule
 */
export type BlockFitEndReason = 'noMoves' | 'timeUp' | 'forfeit' | 'raceEnded' | 'target' | 'outOfPieces' | 'exploded';

export interface BlockFitState {
  readonly rules: BlockFitRules;
  readonly seed: string;
  status: BlockFitStatus;
  endReason: BlockFitEndReason | null;
  nowMs: number;
  /** 0 = bez vremena */
  timeLimitMs: number;

  size: number;
  /** red po red odozgo, `size * size`; 0 = prazno, 1–7 boja kocke */
  board: number[];
  /** ladica: null = komad je već postavljen */
  tray: (TrayPiece | null)[];
  /** koliko je ladica podijeljeno (niz komada zavisi od seeda i ovog broja) */
  trays: number;

  score: number;
  /** očišćene linije (redovi + kolone) */
  lines: number;
  /** uzastopna postavljanja koja čiste: 0 = nema niza, 1 = prvo čišćenje, 2+ = niz */
  combo: number;
  maxCombo: number;
  placed: number;
  cells: number;
  perfectClears: number;
  /** Zen: koliko puta su došla nova tri komada jer nijedan nije stao */
  refills: number;

  /** prepreke (kampanja): komada do eksplozije (null = nema bombe ili ne odbrojava) */
  bombLeft: number | null;
  goldCollected: number;
  /** prepreka na početku (za `obstaclesLeft`) */
  obstaclesStart: number;
  /**
   * Nijedan komad ne staje, a boosteri su uključeni i bar jedan je ostao: partija čeka booster ili `finish`.
   * Bez boostera partija odmah završi (`noMoves`).
   */
  stuck: boolean;
  /** iskorišteni boosteri u partiji */
  boostersUsed: Record<BlockFitBooster, number>;
  /** nova tri iz boostera (svoj tok iz seeda) */
  shuffles: number;
  /** stanje prije zadnjeg komada (↶ vrati potez; jedan korak) */
  undo: BlockFitSnapshot | null;
  /** dvoboj: koliko je puta stiglo kamenje od protivnika (svoj tok slučajnosti iz seeda) */
  attacksReceived: number;
  stonesReceived: number;
}

/** Dio stanja koji ↶ vraća (bez sata i iskorištenih boostera). */
export type BlockFitSnapshot = Omit<BlockFitState, 'rules' | 'seed' | 'nowMs' | 'boostersUsed' | 'undo' | 'shuffles' | 'attacksReceived' | 'stonesReceived'>;

export type BlockFitAction =
  | { type: 'start'; at: 0 }
  /** postavi komad iz ladice (`slot`) sa gornjim lijevim uglom na (x, y) */
  | { type: 'place'; at: number; slot: number; x: number; y: number }
  /** samo vrijeme (kraj vremena) */
  | { type: 'tick'; at: number }
  | { type: 'forfeit'; at: number }
  | { type: 'raceEnd'; at: number }
  /** booster (brza igra i kampanja); čekić traži polje (x, y) */
  | { type: 'useBooster'; at: number; booster: BlockFitBooster; x?: number; y?: number }
  /** igrač je zaglavio (`stuck`) i ne želi booster: kraj `noMoves` */
  | { type: 'finish'; at: number }
  /** dvoboj: kamenje od protivnika (domaćin javi napad, igrač ga upiše kao svoju akciju) */
  | { type: 'stones'; at: number; count: number };

export type BlockFitRejectionCode = 'NOT_STARTED' | 'ALREADY_STARTED' | 'ENDED' | 'TIME_ORDER' | 'BAD_SLOT' | 'EMPTY_SLOT' | 'NO_FIT' | 'BOOSTERS_OFF' | 'BOOSTER_LIMIT' | 'NOTHING_TO_UNDO' | 'BAD_CELL' | 'LOCKED' | 'NOT_STUCK' | 'VERSUS_OFF' | 'BAD_COUNT';
export type BlockFitRejection = ActionRejection<BlockFitRejectionCode>;

export type BlockFitEvent =
  | { type: 'started'; timeLimitMs: number }
  | { type: 'trayDealt'; tray: TrayPiece[]; refill: boolean }
  | { type: 'placed'; slot: number; x: number; y: number; color: number; cells: number[] }
  /** očišćeni redovi i kolone; `cells` = indeksi polja sa bojom prije čišćenja */
  | { type: 'cleared'; rows: number[]; cols: number[]; cells: { i: number; color: number }[]; points: number }
  | { type: 'combo'; combo: number }
  | { type: 'perfectClear'; points: number }
  /** prepreke: led napukao (polja), zlato skupljeno, ključ skupljen, lokoti otvoreni (postali kamen), bomba */
  | { type: 'iceCracked'; cells: number[] }
  | { type: 'goldCollected'; cells: number[]; points: number }
  | { type: 'keyCollected'; cells: number[] }
  | { type: 'unlocked'; cells: number[] }
  | { type: 'bombTick'; left: number }
  | { type: 'bombDefused' }
  | { type: 'bombExploded' }
  /** boss: kamenje palo na prazna polja */
  | { type: 'stonesDropped'; cells: number[] }
  /** dvoboj: ovo čišćenje šalje protivnicima `stones` kamenja */
  | { type: 'attack'; stones: number }
  /** dvoboj: kamenje od protivnika palo na prazna polja */
  | { type: 'stonesReceived'; cells: number[] }
  /** nijedan komad ne staje, partija čeka booster ili `finish` */
  | { type: 'stuck' }
  /** čekić: `cells` = razbijene kocke (sa bojom, za bljesak; napukao led ih nema) */
  | { type: 'boosterUsed'; booster: BlockFitBooster; cells?: { i: number; color: number }[] }
  | { type: 'ended'; reason: BlockFitEndReason };

export interface BlockFitResult {
  score: number;
  lines: number;
  placed: number;
  maxCombo: number;
  perfectClears: number;
  endReason: BlockFitEndReason;
  durationMs: number;
  /** kampanja: cilj ispunjen (`target`) */
  targetReached: boolean;
  goldCollected: number;
  obstaclesLeft: number;
}
