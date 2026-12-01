/**
 * Default pravila (Pravilnik v1, 2026-11-24).
 * Ugrađena su u aplikaciju kao rezerva kad nema keširanih pravila sa servera.
 */
import type { GameBoosters, RoomRules } from './common';
import type { PeaksRules } from './peaks';
import type { SpinYambRules } from './spinyamb';
import type { FreeCellRules } from './freecell';
import type { KockiceRules } from './kockice';
import type { SpiderRules } from './spider';

/** boosteri za FreeCell, Spider, Kockice i Spin Yamb (PLAN A10): isključeni dok ih ne uključi `withBoosters` */
export const DEFAULT_GAME_BOOSTERS: GameBoosters = { enabled: false, maxPerMatch: { addTime: 1, undo: 1 }, addTimeSec: 15 };

export const DEFAULT_ROOM: RoomRules = {
  minPlayers: 2,
  maxPlayers: 6,
  reconnectGraceSec: 30,
  leaveCountsAsLoss: true,
};

export const PEAKS_DEFAULT_RULES: PeaksRules = {
  deck: { deckCount: 1, aceWraps: true },
  play: { pilePriority: 1, wrongTapPenalty: 1000, wrongTapBreaksStreak: false, scoreFloor: 0 },
  secondPile: { enabled: true, streakTrigger: 5, repeat: true },
  scoring: {
    cardPoints: { A: 1100, '2': 200, '3': 300, '4': 400, '5': 500, '6': 600, '7': 700, '8': 800, '9': 900, '10': 1000, J: 1000, Q: 1000, K: 1400 },
    streakCapEnabled: true,
    streakMultiplierCap: 10,
  },
  endBonus: { onlyWhenCleared: true, timeBonusEnabled: true, timeBonusPerSecond: 500, deckBonusEnabled: true, deckCardBonus: 1000 },
  keys: { keyCountsForStreak: false, keyBreaksStreak: false },
  time: { limitSec: 120 },
  boosters: { enabled: false, maxPerMatch: { undo: 1, addTime: 1, wildToPile: 1, peekDeck: 1 }, addTimeSec: 15, peekCount: 3 },
  race: { endMode: 'timer' },
  golf: { aceWraps: false, secondPile: false },
  pyramid: { kingAlone: true, pairWithPile: true, redeals: 1 },
  mahjong: { pairPoints: 1000, specialPairPoints: 2000, comboWindowSec: 6, shuffles: 2, shufflePenalty: 2000, limitSec: 360, pairTimeBonusSec: 0 },
  obstacles: { bombEndsGame: false, bombPenalty: 3000, goldPoints: 2000, clockSec: 10, wildCountsForStreak: true },
  boss: { avalancheSec: 0, fog: false },
  room: DEFAULT_ROOM,
};

const sym = (id: string, bs: string, en: string) => ({ id, name: { bs, en }, asset: `reel/${id}`, weight: 1 });
const three = (n: number, symbolId: string) => ({
  id: `three_${symbolId}`,
  name: { bs: `Tri ista (${n})`, en: `Three of a kind (${n})` },
  type: 'ofAKind' as const,
  count: 3,
  symbolId,
  points: 100_000,
  enabled: true,
});

export const SPINYAMB_DEFAULT_RULES: SpinYambRules = {
  reels: {
    count: 5,
    // PeakSpin simboli (app/scripts/gen-symbols.ts): planina, balon, kompas, fenjer, zmaj, vatra
    symbols: [
      sym('s1', 'Planina', 'Mountain'),
      sym('s2', 'Balon', 'Balloon'),
      sym('s3', 'Kompas', 'Compass'),
      sym('s4', 'Fenjer', 'Lantern'),
      sym('s5', 'Zmaj', 'Kite'),
      sym('s6', 'Vatra', 'Campfire'),
    ],
    wild: { enabled: false, weight: 0.5, asset: 'reel/wild' },
  },
  rolls: { maxRolls: 3, penaltyPercentByRoll: [0, 30, 50] },
  hold: { enabled: true, maxHeldReels: 5, lockAfterTurns: 0 },
  combinations: [
    three(1, 's1'),
    three(2, 's2'),
    three(3, 's3'),
    three(4, 's4'),
    three(5, 's5'),
    three(6, 's6'),
    { id: 'chance', name: { bs: 'Džoker', en: 'Joker' }, type: 'chance', points: 50_000, enabled: true },
    { id: 'pair', name: { bs: 'Par', en: 'Pair' }, type: 'ofAKind', count: 2, points: 30_000, enabled: true },
    { id: 'full_house', name: { bs: 'Ful', en: 'Full house' }, type: 'fullHouse', points: 80_000, enabled: true },
    { id: 'straight', name: { bs: 'Kenta', en: 'All different' }, type: 'allDifferent', points: 60_000, enabled: true },
    { id: 'poker', name: { bs: 'Poker', en: 'Four of a kind' }, type: 'ofAKind', count: 4, points: 150_000, enabled: true },
    { id: 'yamb', name: { bs: 'Jamb', en: 'Five of a kind' }, type: 'ofAKind', count: 5, points: 250_000, enabled: true },
  ],
  rounds: {
    count: 5,
    goalBase: 200_000,
    goalIncreasePercent: [0, 25, 80, 130, 180],
    failEndsGame: false,
    goalEndsRound: true,
    noOptionsEndsRound: true,
    allGoalsBonusEnabled: true,
    allGoalsBonus: 500_000,
  },
  timer: { roundSec: 30, startsOn: 'firstSpin', timeBonusPerSecond: 10_000 },
  sync: { countdownSec: 3, intermissionSec: 10, startWhenAllReady: true, placementPointsEnabled: false, placementPoints: [6, 4, 3, 2, 1, 0], elimination: false },
  boosters: DEFAULT_GAME_BOOSTERS,
  boss: { requiredCombo: '' },
  room: DEFAULT_ROOM,
};

/**
 * Multiplayer (utrka, izazov, turnir): tajmer kreće sa početkom runde,
 * da svi imaju tačno isto vrijeme bez obzira kad prvi put zavrte.
 */
export const SPINYAMB_MULTIPLAYER_RULES: SpinYambRules = {
  ...SPINYAMB_DEFAULT_RULES,
  timer: { ...SPINYAMB_DEFAULT_RULES.timer, startsOn: 'roundStart' },
};

/** FreeCell (PLAN A4). Turnir: RuleSet za mod "tournament" sa undos = 0. */
export const FREECELL_DEFAULT_RULES: FreeCellRules = {
  deal: { columns: 8, cells: 4 },
  play: { autoFoundation: true, fromFoundation: false, buildBy: 'alternate', emptyColumn: 'any', undos: 3 },
  scoring: { foundationPoints: 1000, comboWindowSec: 5, comboCap: 5, timeBonusPerSecond: 200, movesPar: 100, moveBonus: 300 },
  time: { limitSec: 480 },
  boosters: DEFAULT_GAME_BOOSTERS,
  boss: { lockedCellUntilHome: 0 },
  race: { endMode: 'timer' },
  room: DEFAULT_ROOM,
};

/** Utrka i turnir: bez undo (fer igra). */
export const FREECELL_MULTIPLAYER_RULES: FreeCellRules = { ...FREECELL_DEFAULT_RULES, play: { ...FREECELL_DEFAULT_RULES.play, undos: 0 } };

/** Kockice (PLAN A6): 6 kocki, 10 poteza, cilj 10.000. Isto i za utrku i turnir (nema pomagala). */
export const KOCKICE_DEFAULT_RULES: KockiceRules = {
  dice: { count: 6 },
  scoring: { single1: 100, single5: 50, triple1: 1000, tripleFace: 100, four: 2, five: 4, six: 8, straight: 1500, threePairs: 750, noTriples: false },
  turns: { count: 10, openingMin: 0 },
  target: { points: 10_000, bonusPerTurnLeft: 500 },
  time: { limitSec: 300 },
  boosters: DEFAULT_GAME_BOOSTERS,
  race: { endMode: 'timer' },
  room: DEFAULT_ROOM,
};

/** Spider (PLAN A7): 2 boje (srednje), 15 min, 3 undo-a u brzoj igri. */
export const SPIDER_DEFAULT_RULES: SpiderRules = {
  deal: { suits: 2, noEmptyToDeal: true },
  play: { undos: 3 },
  scoring: { runPoints: 5000, revealPoints: 300, timeBonusPerSecond: 100, movesPar: 250, moveBonus: 100 },
  time: { limitSec: 900 },
  boosters: DEFAULT_GAME_BOOSTERS,
  boss: { autoDealMoves: 0 },
  race: { endMode: 'timer' },
  room: DEFAULT_ROOM,
};

/** Utrka i turnir: bez undo (fer igra). */
export const SPIDER_MULTIPLAYER_RULES: SpiderRules = { ...SPIDER_DEFAULT_RULES, play: { undos: 0 } };
