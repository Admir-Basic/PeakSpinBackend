import { z } from 'zod';
import { m } from './meta';
import { RoomRulesSchema, ruleSetSchema } from './common';

export const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'] as const;
export const RankSchema = z.enum(RANKS);
export type Rank = z.infer<typeof RankSchema>;

export const BOOSTERS = ['undo', 'addTime', 'wildToPile', 'peekDeck'] as const;
export const BoosterSchema = z.enum(BOOSTERS);
export type Booster = z.infer<typeof BoosterSchema>;

const points = (bs: string, en: string) => z.number().int().min(0).max(1_000_000).meta(m(bs, en, { unit: 'pts' }));

export const PeaksRulesSchema = z.object({
  deck: z.object({
    deckCount: z.number().int().min(1).max(2).meta(m('Broj špilova', 'Number of decks', { lockedInRanked: true })),
    aceWraps: z.boolean().meta(
      m('As se veže i sa K', 'Ace wraps to King', {
        helpBs: 'A se može staviti i na 2 i na K (niz ide u krug).',
        helpEn: 'Ace connects to both 2 and King.',
      }),
    ),
  }),

  play: z.object({
    pilePriority: z
      .union([z.literal(1), z.literal(2)])
      .meta(m('Prioritet odlagališta', 'Pile priority', { helpBs: 'Na koje odlagalište ide karta kad odgovara na oba.', helpEn: 'Pile used when a card matches both.' })),
    wrongTapPenalty: points('Kazna za pogrešan dodir', 'Wrong tap penalty'),
    wrongTapBreaksStreak: z.boolean().meta(m('Pogrešan dodir prekida streak', 'Wrong tap breaks streak')),
    scoreFloor: z.number().int().meta(m('Najmanji mogući rezultat', 'Score floor', { unit: 'pts' })),
  }),

  secondPile: z.object({
    enabled: z.boolean().meta(m('Drugo odlagalište uključeno', 'Second pile enabled')),
    streakTrigger: z.number().int().min(2).max(30).meta(m('Streak koji otvara drugo odlagalište', 'Streak that opens second pile', { unit: 'cards' })),
    repeat: z.boolean().meta(
      m('Otvara se svaki put', 'Opens every time', {
        helpBs: 'Uključeno: otvara se svaki put kad se napravi streak, ako nije već otvoreno. Isključeno: samo jednom po partiji.',
        helpEn: 'On: opens on every qualifying streak if closed. Off: once per game.',
      }),
    ),
  }),

  scoring: z.object({
    cardPoints: z.record(RankSchema, z.number().int().min(0).max(100_000)).meta(m('Bodovi po karti', 'Points per card', { unit: 'pts' })),
    streakCapEnabled: z.boolean().meta(m('Limit množioca uključen', 'Streak multiplier cap enabled')),
    streakMultiplierCap: z.number().int().min(1).max(100).meta(m('Max. množilac streaka', 'Max streak multiplier', { unit: 'x' })),
  }),

  endBonus: z.object({
    onlyWhenCleared: z.boolean().meta(m('Bonusi samo kad je sto očišćen', 'Bonuses only when cleared')),
    timeBonusEnabled: z.boolean().meta(m('Bonus za preostalo vrijeme', 'Time bonus enabled')),
    timeBonusPerSecond: points('Bonus po preostaloj sekundi', 'Bonus per remaining second'),
    deckBonusEnabled: z.boolean().meta(m('Bonus za karte u špilu', 'Deck bonus enabled')),
    deckCardBonus: points('Bonus po karti u špilu', 'Bonus per card left in deck'),
  }),

  keys: z.object({
    keyCountsForStreak: z.boolean().meta(m('Ključ povećava streak', 'Key increases streak')),
    keyBreaksStreak: z.boolean().meta(m('Ključ prekida streak', 'Key breaks streak')),
  }),

  time: z.object({
    limitSec: z.number().int().min(10).max(1800).meta(m('Trajanje partije', 'Time limit', { unit: 's', lockedInRanked: true })),
  }),

  boosters: z.object({
    enabled: z.boolean().meta(m('Pomagala dozvoljena', 'Boosters allowed', { lockedInRanked: true })),
    maxPerMatch: z.record(BoosterSchema, z.number().int().min(0).max(10)).meta(m('Max. pomagala po partiji', 'Max boosters per match', { unit: 'count' })),
    addTimeSec: z.number().int().min(1).max(120).meta(m('+ vrijeme (pomagalo)', 'Add-time booster', { unit: 's' })),
    peekCount: z.number().int().min(1).max(10).meta(m('Otkrij N karata iz špila', 'Peek deck count', { unit: 'cards' })),
  }),

  race: z.object({
    endMode: z.enum(['timer', 'firstClear']).meta(
      m('Kraj utrke', 'Race end mode', {
        helpBs: 'timer: svi igraju do kraja vremena. firstClear: prvi koji očisti sto zaustavlja partiju.',
        helpEn: 'timer: everyone plays until time runs out. firstClear: first to clear ends the match.',
      }),
    ),
  }),

  /** samo za rasporede sa variant = 'golf' (PLAN A1.9) */
  golf: z
    .object({
      aceWraps: z.boolean().meta(m('Golf: As se veže i sa K', 'Golf: Ace wraps to King')),
      secondPile: z.boolean().meta(
        m('Golf: drugo odlagalište', 'Golf: second pile', {
          helpBs: 'Uključeno: drugo odlagalište radi kao u TriPeaksu (podešavanja iznad).',
          helpEn: 'On: the second pile works as in TriPeaks (settings above).',
        }),
      ),
    })
    .default({ aceWraps: false, secondPile: false })
    .meta(m('Golf', 'Golf')),

  /** samo za rasporede sa variant = 'pyramid' (PLAN A1.9) */
  pyramid: z
    .object({
      kingAlone: z.boolean().meta(m('Piramida: K se uklanja sam', 'Pyramid: King removed alone')),
      pairWithPile: z.boolean().meta(
        m('Piramida: par sa odlagalištem', 'Pyramid: pair with pile', {
          helpBs: 'Karta sa stola može u par sa gornjom kartom sa odlagališta.',
          helpEn: 'A table card can pair with the top card of the pile.',
        }),
      ),
      redeals: z
        .number()
        .int()
        .min(0)
        .max(3)
        .meta(
          m('Piramida: ponovna dijeljenja', 'Pyramid: redeals', {
            unit: 'count',
            helpBs: 'Koliko puta se odlagalište okreće nazad u špil kad se špil isprazni.',
            helpEn: 'How many times the pile is turned back into the deck when the deck runs out.',
            lockedInRanked: true,
          }),
        ),
    })
    .default({ kingAlone: true, pairWithPile: true, redeals: 1 })
    .meta(m('Piramida', 'Pyramid')),

  /** samo za rasporede sa variant = 'mahjong' (PLAN A1.10) */
  mahjong: z
    .object({
      pairPoints: points('Mahjong: bodovi za par', 'Mahjong: points per pair'),
      specialPairPoints: points('Mahjong: par zmajeva, cvijeća, godišnjih doba', 'Mahjong: dragon, flower, season pair'),
      comboWindowSec: z
        .number()
        .min(1)
        .max(30)
        .meta(
          m('Mahjong: vrijeme za niz', 'Mahjong: combo window', {
            unit: 's',
            helpBs: 'Par u ovom roku poslije prethodnog nastavlja streak, inače streak kreće od 1.',
            helpEn: 'A pair within this time after the previous one continues the streak, otherwise it restarts at 1.',
          }),
        ),
      shuffles: z
        .number()
        .int()
        .min(0)
        .max(5)
        .meta(m('Mahjong: miješanja po partiji', 'Mahjong: shuffles per game', { unit: 'count', lockedInRanked: true })),
      shufflePenalty: points('Mahjong: kazna za miješanje', 'Mahjong: shuffle penalty'),
      limitSec: z
        .number()
        .int()
        .min(30)
        .max(1800)
        .meta(m('Mahjong: trajanje partije', 'Mahjong: time limit', { unit: 's', lockedInRanked: true })),
      /** dodano poslije (PLAN A5.8): "trka sa satom", svaki par dodaje sekunde */
      pairTimeBonusSec: z
        .number()
        .min(0)
        .max(10)
        .default(0)
        .meta(m('Mahjong: sekunde za par', 'Mahjong: seconds per pair', { unit: 's', helpBs: '0 = isključeno.', helpEn: '0 = off.' })),
    })
    .default({ pairPoints: 1000, specialPairPoints: 2000, comboWindowSec: 6, shuffles: 2, shufflePenalty: 2000, limitSec: 360, pairTimeBonusSec: 0 })
    .meta(m('Mahjong', 'Mahjong')),

  /** boss nivo (PLAN A11): zadano isključeno, kampanja ga uključi kroz pravila nivoa */
  boss: z
    .object({
      avalancheSec: z
        .number()
        .int()
        .min(0)
        .max(120)
        .meta(
          m('Boss: lavina', 'Boss: avalanche', {
            unit: 's',
            helpBs: 'TriPeaks, Golf i Piramida: ako ovoliko sekundi nema poteza, karta iz špila sama ode na odlagalište i prekine niz. 0 = isključeno.',
            helpEn: 'TriPeaks, Golf and Pyramid: if no move is made for this many seconds, a stock card goes to the pile by itself and breaks the streak. 0 = off.',
          }),
        ),
      fog: z.boolean().meta(
        m('Boss: magla', 'Boss: fog', {
          helpBs: 'Mahjong, Golf i Piramida: vide se samo slobodne karte / pločice, ostale su okrenute.',
          helpEn: 'Mahjong, Golf and Pyramid: only free cards / tiles are shown, the rest are face down.',
        }),
      ),
    })
    .default({ avalancheSec: 0, fog: false })
    .meta(m('Boss', 'Boss')),

  /** prepreke i specijalne karte iz rasporeda (PLAN A1.11); važi za TriPeaks, Golf i Piramidu */
  obstacles: z
    .object({
      bombEndsGame: z.boolean().meta(
        m('Bomba završava partiju', 'Bomb ends the game', {
          helpBs: 'Isključeno: eksplozija daje kaznu i prekida streak, a partija ide dalje.',
          helpEn: 'Off: an explosion costs points and breaks the streak, and the game goes on.',
        }),
      ),
      bombPenalty: points('Kazna za eksploziju bombe', 'Bomb explosion penalty'),
      goldPoints: points('Bodovi za zlatnu kartu', 'Gold card points'),
      clockSec: z.number().int().min(1).max(60).meta(m('Sat: dodatno vrijeme', 'Clock card: extra time', { unit: 's' })),
      wildCountsForStreak: z.boolean().meta(m('Džoker na stolu povećava streak', 'Table wild increases streak')),
    })
    .default({ bombEndsGame: false, bombPenalty: 3000, goldPoints: 2000, clockSec: 10, wildCountsForStreak: true })
    .meta(m('Prepreke', 'Obstacles')),

  room: RoomRulesSchema,
}).superRefine((r, ctx) => {
  if (r.room.minPlayers > r.room.maxPlayers) {
    ctx.addIssue({ code: 'custom', path: ['room', 'minPlayers'], message: 'minPlayers > maxPlayers' });
  }
  if (r.keys.keyCountsForStreak && r.keys.keyBreaksStreak) {
    ctx.addIssue({ code: 'custom', path: ['keys'], message: 'Ključ ne može i povećati i prekinuti streak' });
  }
});

export type PeaksRules = z.infer<typeof PeaksRulesSchema>;
export const PeaksRuleSetSchema = ruleSetSchema('peaks', PeaksRulesSchema);
export type PeaksRuleSet = z.infer<typeof PeaksRuleSetSchema>;
