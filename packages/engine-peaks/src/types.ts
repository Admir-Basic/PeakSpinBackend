import type { ActionRejection } from '@peakspin/engine-core';
import type { Booster, PeaksLayout, PeaksRules, TileId } from '@peakspin/rules-schema';
import type { CardId } from './cards';

// ─────────────────────────── Setup ───────────────────────────

export interface PeaksSetup {
  layout: PeaksLayout;
}

// ─────────────────────────── Stanje ───────────────────────────

export type PeaksStatus = 'ready' | 'playing' | 'ended';

export type PeaksEndReason =
  | 'cleared' //   svi tile-ovi uklonjeni
  | 'noMoves' //   špil prazan i nema ispravnog poteza (uključujući ključeve)
  | 'timeUp' //    isteklo vrijeme
  | 'forfeit' //   igrač odustao / napustio
  | 'raceEnded' // utrka firstClear: neko drugi je očistio sto
  | 'exploded'; //  bomba je eksplodirala (obstacles.bombEndsGame)

export interface PeaksTileState {
  /** karta na ovoj poziciji (Mahjong: pločica 0–41, vidi mahjong.ts); null za ključ i džoker */
  card: CardId | null;
  removed: boolean;
  /** pod lancem dok se ne iskoristi ključ (lockedByKey iz layouta) */
  chained: boolean;
  /** led: preostali slojevi (0 = nema leda) */
  ice: number;
  /** bomba: preostali potezi (0 = nema bombe ili je eksplodirala) */
  bomb: number;
  /** lokot boje: koliko još karata te boje treba odigrati (0 = otključano) */
  lockLeft: number;
}

export interface PeaksState {
  readonly rules: PeaksRules;
  readonly layout: PeaksLayout;
  readonly seed: string;

  status: PeaksStatus;
  endReason: PeaksEndReason | null;
  /** zadnji `at` koji je engine vidio (ms od starta) */
  nowMs: number;
  /** ukupno vrijeme partije u ms (limitSec × 1000 + dodato pomagalom) */
  timeLimitMs: number;

  tiles: Record<TileId, PeaksTileState>;
  /** špil licem dolje; vrh je zadnji element */
  deck: CardId[];
  /** odlagališta; vrh je zadnji element. second = null kad je zatvoreno */
  piles: { main: CardId[]; second: CardId[] | null };
  /** koliko puta je drugo odlagalište otvoreno (za repeat = false) */
  secondPileOpenings: number;
  /** pomagalo wildToPile: na vrhu glavnog odlagališta je džoker, odgovara bilo koja karta */
  wildTop: boolean;
  /** Piramida: koliko puta je odlagalište okrenuto nazad u špil */
  redealsUsed: number;
  /** Mahjong: koliko puta su pločice promiješane */
  shufflesUsed: number;
  /** Mahjong: `at` zadnjeg para (za niz u vremenskom prozoru), -1 = još nema */
  lastPairAt: number;
  /** vrijeme dodato kartama sa satom (ms); undo ga vraća bez diranja pomagala +vrijeme */
  clockMs: number;
  /** `at` zadnjeg poteza (boss A11 lavina: poslije `boss.avalancheSec` bez poteza karta iz špila ide sama) */
  lastMoveAt: number;

  streak: number;
  maxStreak: number;
  score: number;
  wrongTaps: number;
  moves: number;

  boostersUsed: Record<Booster, number>;
  /** za undo pomagalo: stanje prije zadnjeg poteza (bez ugniježđene istorije) */
  undoSnapshot: PeaksUndoSnapshot | null;

  /** bonusi obračunati na kraju (0 dok traje) */
  bonus: { time: number; deck: number };
}

export type PeaksUndoSnapshot = Pick<
  PeaksState,
  'tiles' | 'deck' | 'piles' | 'secondPileOpenings' | 'wildTop' | 'redealsUsed' | 'shufflesUsed' | 'lastPairAt' | 'clockMs' | 'streak' | 'maxStreak' | 'score' | 'moves'
>;

// ─────────────────────────── Akcije ───────────────────────────

export type PeaksAction =
  | { type: 'start'; at: 0 }
  /**
   * Dodir slobodne pločice. TriPeaks/Golf: karta na odlagalište (±1).
   * Piramida: K sam, džoker, ili par sa gornjom kartom odlagališta (zbir 13).
   */
  | { type: 'playTile'; at: number; tileId: TileId }
  /** Piramida: par dvije slobodne karte sa stola (zbir 13). Mahjong: par istih pločica */
  | { type: 'playPair'; at: number; tileIds: [TileId, TileId] }
  /** Mahjong: promiješaj preostale pločice (nov rješiv raspored) */
  | { type: 'shuffle'; at: number }
  /** Piramida: K sa vrha odlagališta se uklanja sam */
  | { type: 'playPile'; at: number }
  /** Piramida: prazan špil, odlagalište se okreće nazad u špil */
  | { type: 'redeal'; at: number }
  | { type: 'draw'; at: number }
  | { type: 'useBooster'; at: number; booster: Booster }
  /** samo provjera vremena (server/host šalje periodično; klijent ga simulira lokalno) */
  | { type: 'tick'; at: number }
  | { type: 'forfeit'; at: number }
  /** utrka sa firstClear: domaćin/server javlja da je neko drugi očistio sto */
  | { type: 'raceEnd'; at: number };

export type PeaksRejectionCode =
  | 'NOT_STARTED'
  | 'ALREADY_STARTED'
  | 'ENDED'
  | 'TIME_ORDER'
  | 'UNKNOWN_TILE'
  | 'TILE_REMOVED'
  | 'TILE_COVERED'
  | 'TILE_CHAINED'
  | 'TILE_FROZEN' //       led na karti
  | 'TILE_LOCKED' //       lokot boje
  | 'DECK_EMPTY'
  | 'WRONG_VARIANT' //     akcija ne postoji u ovom načinu igre
  | 'SAME_TILE' //         par iste pločice
  | 'NOT_A_CARD' //        ključ ili džoker u paru
  | 'PILE_NOT_PLAYABLE' // vrh odlagališta nije K (ili je K pravilo isključeno)
  | 'NO_REDEAL' //         špil nije prazan ili su ponovna dijeljenja potrošena
  | 'NO_SHUFFLE' //        Mahjong: miješanja su potrošena
  | 'BOOSTER_DISABLED'
  | 'BOOSTER_LIMIT'
  | 'NOTHING_TO_UNDO';

export type PeaksRejection = ActionRejection<PeaksRejectionCode>;

// ─────────────────────────── Događaji (za animacije, zvuk, haptiku) ───────────────────────────

export type PeaksEvent =
  | { type: 'started'; timeLimitMs: number }
  | { type: 'tilePlayed'; tileId: TileId; card: CardId; pile: 'main' | 'second'; streak: number; multiplier: number; points: number }
  /** Piramida: uklonjen par (ili K sam); `fromPile` = karta sa odlagališta u paru */
  | { type: 'pairRemoved'; tileIds: TileId[]; cards: CardId[]; fromPile: CardId | null; streak: number; multiplier: number; points: number }
  | { type: 'deckRedealt'; deckLeft: number; redealsLeft: number }
  /** Mahjong: nove pločice na preostalim pozicijama */
  | { type: 'tilesShuffled'; faces: Record<TileId, number>; shufflesLeft: number; penalty: number }
  | { type: 'keyUsed'; tileId: TileId; unchained: TileId[] }
  /** džoker sa stola: TriPeaks/Golf ide na odlagalište (bilo koja karta odgovara), Piramida se uklanja sam */
  | { type: 'wildPlayed'; tileId: TileId; streak: number }
  /** led je pukao (sloj manje); `left` = preostali slojevi po pločici */
  | { type: 'iceCracked'; tiles: Record<TileId, number> }
  /** lokot boje: napredak (`left` po pločici; 0 = otključano) */
  | { type: 'locksProgressed'; tiles: Record<TileId, number> }
  /** bombe su odbrojale potez (`left` po pločici) */
  | { type: 'bombsTicked'; tiles: Record<TileId, number> }
  | { type: 'bombExploded'; tileId: TileId; penalty: number }
  | { type: 'goldCollected'; tileId: TileId; points: number }
  | { type: 'wrongTap'; tileId: TileId; penalty: number }
  | { type: 'tilesRevealed'; tileIds: TileId[] }
  | { type: 'cardDrawn'; card: CardId; deckLeft: number }
  | { type: 'streakBroken'; streak: number }
  | { type: 'secondPileOpened'; card: CardId; deckLeft: number }
  | { type: 'secondPileMerged'; cards: CardId[] }
  | { type: 'boosterUsed'; booster: Booster }
  | { type: 'deckPeeked'; cards: CardId[] }
  /** boss lavina: karta iz špila je sama otišla na odlagalište (u trenutku `at`) */
  | { type: 'avalanche'; card: CardId; deckLeft: number; at: number }
  | { type: 'timeAdded'; addedMs: number; timeLimitMs: number }
  | { type: 'undone' }
  | { type: 'bonusApplied'; time: number; deck: number }
  | { type: 'ended'; reason: PeaksEndReason; result: PeaksResult };

// ─────────────────────────── Rezultat ───────────────────────────

export interface PeaksResult {
  score: number;
  cleared: boolean;
  endReason: PeaksEndReason;
  durationMs: number;
  timeLeftMs: number;
  tilesTotal: number;
  tilesCleared: number;
  deckLeft: number;
  maxStreak: number;
  wrongTaps: number;
  moves: number;
  bonus: { time: number; deck: number };
  /** 0–3 ako layout ima pragove (kampanja), inače null */
  stars: 0 | 1 | 2 | 3 | null;
}
