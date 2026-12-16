import { CAMPAIGN_GUIDES, type Campaign, type CampaignGoal, type CampaignLevel } from './campaign';
import { SPINYAMB_DEFAULT_RULES } from './defaults';
import { LUDO_TRAIL_PATCH, type LudoTrailField } from './ludo';
import type { LocalizedText } from './meta';

/**
 * Ugrađene kampanje (PLAN A8): prvo poglavlje igara koje nemaju raspored (FreeCell, Spider, Kockice,
 * Spin Yamb). Server ih upiše kao objavljene kad u bazi nema kampanje te igre; aplikacija ih koristi
 * bez interneta. Ostala poglavlja dodaje admin. Pragovi su početni (bot + procjena), podešavaju se u fazi sadržaja.
 */

const t = (bs: string, en: string): LocalizedText => ({ bs, en });
const gte = (metric: string, value: number): CampaignGoal => ({ metric, op: 'gte', value });
const lte = (metric: string, value: number): CampaignGoal => ({ metric, op: 'lte', value });
const NAMES = [t('Prvi', 'First'), t('Drugi', 'Second'), t('Treći', 'Third'), t('Četvrti', 'Fourth'), t('Peti', 'Fifth'), t('Šesti', 'Sixth')];

export const FREECELL_STARTER_CAMPAIGN: Campaign = {
  id: 'freecell-luka',
  game: 'freecell',
  version: 1,
  name: t('Luka prije oluje', 'Harbour Before the Storm'),
  guide: CAMPAIGN_GUIDES.freecell,
  chapters: [
    {
      id: 'mirna-luka',
      name: t('Mirna luka', 'Quiet Harbour'),
      starsToUnlock: 0,
      intro: [
        { text: t('Hej, mornaru! Kapetanica Bura. Oluja stiže, a teret je razbacan po cijeloj palubi!', 'Ahoy, sailor! Captain Gale here. A storm is coming and the cargo is all over the deck!') },
        { text: t('Složi karte po skladištima, od asa do kralja. Četiri sanduka na palubi su ti za predah.', 'Stack the cards in the holds, ace to king. The four crates on deck are for a breather.') },
      ],
      outro: [{ text: t('Prvi brodovi su isplovili suhi. Ali vjetar jača... Spremi se za plimu!', 'The first ships sailed off dry. But the wind is rising... get ready for the tide!') }],
      levels: [100, 96, 92, 90, 88, 85].map(
        (moves, i): CampaignLevel => ({
          id: `fc-luka-${i + 1}`,
          version: 1,
          name: t(`${NAMES[i]!.bs} brod`, `${NAMES[i]!.en} ship`),
          seed: `campaign-fc-luka-${i + 1}`,
          goals: [gte('timeLeftMs', 90_000), gte('timeLeftMs', 180_000), lte('moves', moves)],
          ...(i === 2 ? { story: [{ text: t('Manje poteza, manje znoja. Mornari to vole.', 'Fewer moves, less sweat. Sailors love that.') }] } : {}),
          ...(i === 5 ? { rules: { play: { undos: 1 } }, story: [{ text: t('Zadnji brod danas. Ovaj put samo jedno "vrati". Bez panike!', 'Last ship today. Only one undo this time. No panic!') }] } : {}),
        }),
      ),
      reward: { coins: 200, xp: 100, hints: 3 },
    },
  ],
};

export const SPIDER_STARTER_CAMPAIGN: Campaign = {
  id: 'spider-suma',
  game: 'spider',
  version: 1,
  name: t('Mostovi Mračne šume', 'Bridges of the Dark Forest'),
  guide: CAMPAIGN_GUIDES.spider,
  chapters: [
    {
      id: 'sumski-rub',
      name: t('Šumski rub', 'Forest Edge'),
      starsToUnlock: 0,
      intro: [
        { text: t('Oh, zdravo! Ne boj se, ja sam Pletilja. Pauk, da, ali od onih dobrih.', 'Oh, hello! Don’t be scared, I’m Weaver. A spider, yes, but one of the nice ones.') },
        { text: t('Od svakog niza od kralja do asa ispletem jedan most. Pomozi mi da putnici nađu put kroz šumu.', 'From every run from king to ace I weave one bridge. Help me so travellers can find their way.') },
      ],
      outro: [{ text: t('Rub šume je opet prohodan! Dublje unutra grane se prepliću... tamo će trebati dvije boje.', 'The forest edge is passable again! Deeper in, the branches tangle... we’ll need two suits there.') }],
      levels: [180, 175, 170, 165, 160, 150].map(
        (moves, i): CampaignLevel => ({
          id: `sp-rub-${i + 1}`,
          version: 1,
          name: t(`${NAMES[i]!.bs} most`, `${NAMES[i]!.en} bridge`),
          seed: `campaign-sp-rub-${i + 1}`,
          rules: { deal: { suits: 1 } },
          goals: [gte('timeLeftMs', 150_000), gte('timeLeftMs', 300_000), lte('moves', moves)],
          ...(i === 3 ? { story: [{ text: t('Psst, prazna kolona je zlata vrijedna. Ne troši je olako.', 'Psst, an empty column is worth gold. Don’t waste it.') }] } : {}),
        }),
      ),
      reward: { coins: 200, xp: 100, hints: 3 },
    },
  ],
};

export const KOCKICE_STARTER_CAMPAIGN: Campaign = {
  id: 'kockice-karavan',
  game: 'kockice',
  version: 1,
  name: t('Karavan na putu', 'Caravan on the Road'),
  guide: CAMPAIGN_GUIDES.kockice,
  chapters: [
    {
      id: 'konaciste',
      name: t('Konačište', 'The Inn'),
      starsToUnlock: 0,
      intro: [
        { text: t('Zdravo! Ja sam Kocko. Kockica. Govoreća. Da, i ja sam iznenađen.', 'Hi! I’m Dicey. A die. A talking one. Yes, I’m surprised too.') },
        { text: t('Karavan kreće u zoru, a mjesto u njemu se osvaja kockama. Siguran sam da će pasti šestica!', 'The caravan leaves at dawn and a seat is won with dice. I’m sure we’ll roll a six!') },
      ],
      outro: [{ text: t('Imamo mjesto u karavanu! Sljedeća stanica: planinski prolaz. Tamo igraju ozbiljnije.', 'We’ve got a seat in the caravan! Next stop: the mountain pass. They play harder there.') }],
      levels: [3000, 4000, 4500, 5000, 6000, 7000].map(
        (points, i): CampaignLevel => ({
          id: `ko-konaciste-${i + 1}`,
          version: 1,
          name: t(`Izazivač ${i + 1}`, `Challenger ${i + 1}`),
          rules: { target: { points } },
          goals: [lte('busts', 2), lte('turnsPlayed', 8), lte('busts', 1)],
          ...(i === 2 ? { story: [{ text: t('Znaš kad treba stati? Ni ja. Ali kažu da pametni upišu na vrijeme.', 'Know when to stop? Me neither. But they say the smart ones bank in time.') }] } : {}),
        }),
      ),
      reward: { coins: 150, xp: 80, hints: 2 },
    },
  ],
};

const SPIN_GOALS = SPINYAMB_DEFAULT_RULES.rounds.goalIncreasePercent;

export const SPINYAMB_STARTER_CAMPAIGN: Campaign = {
  id: 'spinyamb-festival',
  game: 'spinyamb',
  version: 1,
  name: t('Festival zmajeva', 'Kite Festival'),
  guide: CAMPAIGN_GUIDES.spinyamb,
  chapters: [
    {
      id: 'livada',
      name: t('Livada', 'The Meadow'),
      starsToUnlock: 0,
      intro: [
        { text: t('Juhuu! Ja sam Zmajko, zmaj od papira. Danas je festival!', 'Woohoo! I’m Kitey, a paper kite. It’s festival day!') },
        { text: t('Svaki cilj runde me digne više. Ako budem najviši, dobijamo festivalsku vrpcu!', 'Every round goal lifts me higher. If I fly highest, we win the festival ribbon!') },
      ],
      outro: [{ text: t('Livada je naša! Na Vjetrovitom brdu vjetar je jači, a takmičari spretniji.', 'The meadow is ours! On Windy Hill the wind is stronger and the rivals sharper.') }],
      levels: (
        [
          [3, 200_000, [1, 2, 3]],
          [3, 220_000, [1, 2, 3]],
          [4, 200_000, [1, 2, 3]],
          [4, 220_000, [1, 2, 3]],
          [5, 200_000, [2, 3, 4]],
          [5, 220_000, [2, 3, 4]],
        ] as const
      ).map(
        ([count, goalBase, g], i): CampaignLevel => ({
          id: `sy-livada-${i + 1}`,
          version: 1,
          name: t(`${NAMES[i]!.bs} let`, `${NAMES[i]!.en} flight`),
          rules: { rounds: { count, goalBase, goalIncreasePercent: SPIN_GOALS.slice(0, count) } },
          win: [gte('goalsReached', g[0])],
          goals: [gte('goalsReached', g[1]), gte('goalsReached', g[2]), gte('goalsReached', Math.min(5, g[2] + 1))],
          ...(i === 2 ? { story: [{ text: t('Zadrži rolne koje valjaju. Vjetar ne čeka!', 'Hold the reels that are good. The wind won’t wait!') }] } : {}),
        }),
      ),
      reward: { coins: 150, xp: 80, hints: 2 },
    },
  ],
};

/**
 * Padajući blokovi (PLAN A16 faza 4): prvo poglavlje su samo redovi (cilj redova u zadanom vremenu).
 * Ostala poglavlja (kamen, led, zlato, ključ i lokot, bomba, finale) pravi generator (`pnpm gen:campaign`).
 */
export const BLOCKS_STARTER_CAMPAIGN: Campaign = {
  id: 'blocks-toranj',
  game: 'blocks',
  version: 1,
  name: t('Toranj do oblaka', 'Tower to the Clouds'),
  guide: CAMPAIGN_GUIDES.blocks,
  chapters: [
    {
      id: 'gradiliste',
      name: t('Gradilište', 'Building Site'),
      starsToUnlock: 0,
      intro: [
        { text: t('Zdravo! Ja sam Zidarka Ciglica. Gradimo toranj do oblaka, a za to treba mnogo pospremljenih redova.', 'Hi! I’m Bricky the Builder. We’re building a tower to the clouds, and that takes lots of tidy rows.') },
        { text: t('Kad je red pun, nestane. Obriši zadani broj redova prije nego istekne vrijeme.', 'When a row is full, it disappears. Clear the target lines before the time runs out.') },
      ],
      outro: [{ text: t('Temelji stoje! Sljedeće: kamenolom, gdje tabla ne počinje prazna.', 'The foundations stand! Next: the quarry, where the board doesn’t start empty.') }],
      levels: (
        [
          [5, 180, 800],
          [8, 180, 800],
          [10, 180, 750],
          [12, 180, 700],
          [15, 180, 650],
          [15, 150, 600],
          [20, 180, 550],
          [20, 150, 500],
        ] as const
      ).map(
        ([lines, sec, startMs], i): CampaignLevel => ({
          id: `bl-gradiliste-${i + 1}`,
          version: 1,
          name: t(`Sprat ${i + 1}`, `Floor ${i + 1}`),
          rules: { target: { lines }, time: { limitSec: sec }, speed: { startMs } },
          win: [gte('lines', lines)],
          goals: [gte('timeLeftMs', 30_000), gte('score', lines * 150), gte('timeLeftMs', 60_000)],
          ...(i === 2 ? { story: [{ text: t('Čuvaj pomaže: ostavi komad sa strane i uzmi ga kad mu nađeš mjesto.', 'Hold helps: set a piece aside and take it back when you find its spot.') }] } : {}),
        }),
      ),
      reward: { coins: 150, xp: 80, hints: 2 },
    },
  ],
};

/**
 * Slagalica (PLAN A17 faza 5): prvo poglavlje je samo čišćenje linija sa ograničenim brojem komada.
 * Ostala poglavlja (kamen, led, zlato, ključ i lokot, bomba, finale) pravi generator (`pnpm gen:campaign`).
 */
export const BLOCKFIT_STARTER_CAMPAIGN: Campaign = {
  id: 'blockfit-radionica',
  game: 'blockfit',
  // 2: vodič se zove Drvoslav (Admir 2026-12-15)
  version: 2,
  name: t('Majstorska radionica', 'The Master’s Workshop'),
  guide: CAMPAIGN_GUIDES.blockfit,
  chapters: [
    {
      id: 'radionica',
      name: t('Radionica', 'The Workshop'),
      starsToUnlock: 0,
      intro: [
        { text: t('Dobro došao u radionicu! Ja sam Drvoslav, majstor stolar. Ovdje se svaki komad slaže na svoje mjesto.', 'Welcome to the workshop! I’m Timber, the master carpenter. Here every piece goes in its place.') },
        { text: t('Popuni red ili kolonu i ona nestane. Na svakom nivou imaš zadatak i ograničen broj komada.', 'Fill a row or a column and it disappears. Each level has a task and a limited number of pieces.'), show: 'bfLimit' },
      ],
      outro: [{ text: t('Ruke su ti spretne! Sljedeće: kamenolom, gdje tabla ne počinje prazna.', 'You have skilled hands! Next: the quarry, where the board doesn’t start empty.') }],
      levels: (
        [
          [3, 0, 18],
          [4, 0, 20],
          [5, 0, 22],
          [0, 150, 25],
          [6, 0, 26],
          [8, 0, 30],
          [0, 250, 32],
          [10, 0, 36],
          [12, 0, 40],
          [0, 400, 45],
        ] as const
      ).map(
        ([lines, score, pieces], i): CampaignLevel => ({
          id: `bf-radionica-${i + 1}`,
          version: 1,
          name: t(`Komad ${i + 1}`, `Piece ${i + 1}`),
          rules: { target: { score, lines, obstacles: false }, limits: { pieces } },
          ...(lines > 0 ? { win: [gte('lines', lines)] } : { win: [gte('score', score)] }),
          goals: [gte('score', (lines || score / 25) * 25), gte('maxCombo', 2), { metric: 'placed', op: 'lte', value: Math.round(pieces * 0.8) }],
          ...(i === 3 ? { story: [{ text: t('Sad brojim bodove! Više linija odjednom i čišćenje zaredom donose najviše.', 'Now I count points! Several lines at once and clears in a row bring the most.') }] } : {}),
        }),
      ),
      reward: { coins: 150, xp: 80, hints: 2 },
    },
  ],
};

/**
 * Pravila nivoa Planinske staze: osnova staze (`LUDO_TRAIL_PATCH`), staza, figure, izlazak i protivnici.
 * Isto koristi generator (`packages/scripts/ludo-campaign.ts`).
 */
export function ludoLevelRules(o: { length: number; fields?: LudoTrailField[]; pieces: number; exitOn?: 'six' | 'oneOrSix'; bots: number; level: 'easy' | 'medium' | 'hard'; bounce?: boolean; fog?: number; avalanche?: { every: number; zone: number } }): Record<string, unknown> {
  return {
    ...LUDO_TRAIL_PATCH,
    start: { ...LUDO_TRAIL_PATCH.start, exitOn: o.exitOn ?? 'six' },
    pieces: { count: o.pieces },
    trail: { length: o.length, fields: o.fields ?? [], bounce: o.bounce ?? false, fog: o.fog ?? 0, avalanche: o.avalanche ?? { every: 0, zone: 6 } },
    opponents: { count: o.bots, level: o.level },
  };
}

const crystals = (...at: number[]): LudoTrailField[] => at.map((a) => ({ at: a, kind: 'crystal' as const }));

/**
 * Ne ljuti se, Planinska staza (PLAN A16.8 faza 6): prvo poglavlje je čista staza (1 lak bot, 1–2 figure),
 * od 6. nivoa kristali. Ostala poglavlja (odron i kamp, led, most, žičara, vjetar i magla, vrh) pravi generator.
 */
export const LUDO_STARTER_CAMPAIGN: Campaign = {
  id: 'ludo-planinska-staza',
  game: 'ludo',
  version: 1,
  name: t('Planinska staza', 'The Mountain Trail'),
  guide: CAMPAIGN_GUIDES.ludo,
  chapters: [
    {
      id: 'brdo-iznad-sela',
      name: t('Brdo iznad sela', 'The Hill Above the Village'),
      starsToUnlock: 0,
      intro: [
        { text: t('Zdravo, penjaču! Ja sam Kremen, planinski vodič. Ovdje nema krsta ni kućica: samo staza od kampa dole do vrha gore.', 'Hello, climber! I’m Flint, a mountain guide. No cross and no homes here: just a trail from the camp below to the summit above.'), show: 'ldTrail' },
        { text: t('Svi kreću iz istog kampa. Ko prvi dovede sve svoje figure na vrh, pobjeđuje. Na vrh se ulazi samo tačnim brojem.', 'Everyone starts from the same camp. Whoever brings all their pieces to the summit first wins. You can only step onto the summit with an exact roll.') },
        { text: t('Pazi: ko stane na tuđu figuru, šalje je nazad. Polazni kamp je siguran, tamo stoje svi zajedno.', 'Careful: stepping on someone else’s piece sends it back. The starting camp is safe, everyone stands there together.'), show: 'ldCamp' },
      ],
      outro: [{ text: t('Prvi vrh je tvoj! Sljedeće: šumski greben, gdje kamenje zna kliznuti pod nogama.', 'The first summit is yours! Next: the forest ridge, where stones can slide under your feet.') }],
      levels: (
        [
          [18, 1, 'oneOrSix', []],
          [20, 2, 'oneOrSix', []],
          [22, 2, 'oneOrSix', []],
          [22, 2, 'six', []],
          [24, 2, 'six', []],
          [24, 2, 'six', [9]],
          [26, 2, 'six', [8, 17]],
          [26, 2, 'six', [6, 14, 21]],
          [28, 2, 'six', [10, 19]],
          [30, 2, 'six', [7, 15, 24]],
        ] as const
      ).map(
        ([length, pieces, exitOn, cr], i): CampaignLevel => ({
          id: `ld-brdo-${i + 1}`,
          version: 1,
          name: t(`Uspon ${i + 1}`, `Climb ${i + 1}`),
          rules: ludoLevelRules({ length, pieces, exitOn, bots: 1, level: 'easy', fields: crystals(...cr) }),
          goals: cr.length ? [lte('captured', 1), lte('rolls', Math.round((length * pieces) / 1.9) + 2), gte('crystals', cr.length)] : [lte('captured', 1), lte('rolls', Math.round((length * pieces) / 1.9) + 2), lte('captured', 0)],
          ...(i === 3 ? { story: [{ text: t('Od sada iz kampa izlaziš samo sa šesticom. Kad nemaš nijednu figuru na stazi, bacaš do tri puta.', 'From now on you leave the camp only with a six. With no piece on the trail, you roll up to three times.') }] } : {}),
          ...(i === 5 ? { story: [{ text: t('Vidiš ono što svjetluca? Kristal! Stani na njega i tvoj je. Kristali donose zvjezdice.', 'See that sparkle? A crystal! Step on it and it’s yours. Crystals bring stars.'), show: 'ldCrystal' }] } : {}),
        }),
      ),
      reward: { coins: 150, xp: 80, hints: 2 },
    },
  ],
};

/**
 * Saće (PLAN A18.2): prvo poglavlje (Livada) je čišćenje redova na manjoj tabli (poluprečnik 3) sa ograničenim
 * brojem komada. Ostala poglavlja (med, cvijeće, led, kamen, osa, finale) pravi generator (`pnpm gen:campaign`).
 */
export const HEXA_STARTER_CAMPAIGN: Campaign = {
  id: 'hexa-med-za-kosnicu',
  game: 'hexa',
  version: 2,
  name: t('Med za košnicu', 'Honey for the Hive'),
  guide: CAMPAIGN_GUIDES.hexa,
  chapters: [
    {
      id: 'livada',
      name: t('Livada', 'The Meadow'),
      starsToUnlock: 0,
      intro: [
        { text: t('Bzzz! Ja sam Zuja, pčela iz košnice na kraju livade. Pomozi mi da složim saće prije zime!', 'Bzzz! I’m Buzzy, a bee from the hive at the end of the meadow. Help me build the honeycomb before winter!'), show: 'hxLine' },
        { text: t('Prevuci komad na tablu. Pun red nestaje, a redovi idu u tri smjera: vodoravno i ukoso na obje strane.', 'Drag a piece onto the board. A full line disappears, and lines run three ways: straight across and diagonally both ways.') },
      ],
      outro: [{ text: t('Saće raste! Sljedeće: košnica, gdje te čeka pravi med.', 'The honeycomb is growing! Next: the hive, where real honey awaits.') }],
      levels: (
        [
          [2, 0, 10],
          [3, 0, 12],
          [4, 0, 14],
          [0, 150, 16],
          [5, 0, 16],
          [6, 0, 18],
          [0, 220, 20],
          [7, 0, 20],
          [8, 0, 22],
          [0, 320, 26],
        ] as const
      ).map(
        ([lines, score, pieces], i): CampaignLevel => ({
          id: `hx-livada-${i + 1}`,
          version: 1,
          name: t(`Cvijet ${i + 1}`, `Blossom ${i + 1}`),
          rules: { board: { radius: 3 }, target: { score, lines, honey: 0, flowers: false, obstacles: false }, limits: { pieces } },
          ...(lines > 0 ? { win: [gte('lines', lines)] } : { win: [gte('score', score)] }),
          // niz: 2 zaredom, a na zadnja tri nivoa 3
          goals: [gte('score', (lines || score / 20) * 20), gte('maxCombo', i >= 7 ? 3 : 2), { metric: 'placed', op: 'lte', value: Math.round(pieces * 0.8) }],
          ...(i === 3 ? { story: [{ text: t('Sad brojim bodove! Više redova odjednom i čišćenje zaredom donose najviše meda.', 'Now I count points! Several lines at once and clears in a row bring the most honey.') }] } : {}),
        }),
      ),
      reward: { coins: 150, xp: 80, hints: 2 },
    },
  ],
};

/** Pravila nivoa Turnira kamenčića: protivnici, prepreke i boss (isto koristi generator `packages/scripts/five-campaign.ts`). */
export function fiveLevelRules(o: {
  bots?: number;
  level: 'easy' | 'medium' | 'hard';
  start?: number;
  stones?: { x: number; y: number }[];
  stars?: { x: number; y: number }[];
  sand?: { x: number; y: number; until: number }[];
  preset?: { x: number; y: number; seat: number }[];
  double?: number;
}): Record<string, unknown> {
  return {
    turn: { timeSec: 0 },
    ...(o.start ? { board: { start: o.start } } : {}),
    obstacles: { stones: o.stones ?? [], stars: o.stars ?? [], sand: o.sand ?? [], preset: o.preset ?? [] },
    boss: { doubleEvery: o.double ?? 0 },
    opponents: { count: o.bots ?? 1, level: o.level },
  };
}

/**
 * Pet u nizu, Turnir kamenčića (PLAN A18.3): prvo poglavlje (Klupa u parku) je čista tabla protiv lakog bota,
 * od 6. nivoa zvijezde. Ostala poglavlja (kamenje, pijesak, troje za stolom, dupli potez, finale) pravi generator.
 */
const STAR_SETS: { x: number; y: number }[][] = [[], [], [], [], [], [{ x: 2, y: -2 }], [{ x: -2, y: 2 }, { x: 2, y: 2 }], [{ x: 0, y: -3 }, { x: 3, y: 0 }], [{ x: -3, y: -3 }, { x: 3, y: 3 }, { x: 0, y: 3 }], [{ x: -2, y: 0 }, { x: 2, y: 0 }, { x: 0, y: -2 }]];
export const FIVE_STARTER_CAMPAIGN: Campaign = {
  id: 'five-turnir-kamencica',
  game: 'five',
  version: 1,
  name: t('Turnir kamenčića', 'The Pebble Tournament'),
  guide: CAMPAIGN_GUIDES.five,
  chapters: [
    {
      id: 'klupa-u-parku',
      name: t('Klupa u parku', 'The Park Bench'),
      starsToUnlock: 0,
      intro: [
        { text: t('Zdravo! Ja sam Kamenko, najokrugliji kamenčić u parku. Ovdje se igra Pet u nizu, a ja vodim turnir.', 'Hi! I’m Pebble, the roundest stone in the park. We play Five in a Row here, and I run the tournament.'), show: 'fvLine' },
        { text: t('Stavljaš svoj kamenčić na prazno polje, pa bot svoj. Ko prvi složi pet u nizu, vodoravno, uspravno ili ukoso, pobjeđuje.', 'You place your stone on an empty field, then the bot places its own. The first to line up five, across, down or diagonally, wins.') },
        { text: t('Tabla nema ivica: kad igraš uz rub, ona sama naraste. Pazi na bota, i on slaže svoj niz!', 'The board has no edge: play near the rim and it grows by itself. Watch the bot, it is building its own line too!'), show: 'fvGrow' },
      ],
      outro: [{ text: t('Bravo, prošao si klupu! Sljedeće: kamenjar, gdje stijene zatvaraju puteve.', 'Well done, you beat the bench! Next: the rocky yard, where boulders block the way.') }],
      levels: STAR_SETS.map(
        (stars, i): CampaignLevel => ({
          id: `fv-klupa-${i + 1}`,
          version: 1,
          name: t(`Partija ${i + 1}`, `Game ${i + 1}`),
          rules: fiveLevelRules({ level: 'easy', stars }),
          goals: stars.length ? [gte('won', 1), gte('starsTaken', stars.length), lte('moves', 14 - Math.min(3, Math.floor(i / 3)))] : [gte('won', 1), lte('moves', 16 - i), lte('moves', 12 - Math.floor(i / 2))],
          ...(i === 5 ? { story: [{ text: t('Vidiš zvijezdu na tabli? Stavi kamenčić na nju i tvoja je. Zvijezde donose zvjezdice!', 'See the star on the board? Put a stone on it and it’s yours. Stars bring you stars!'), show: 'fvStar' }] } : {}),
        }),
      ),
      reward: { coins: 150, xp: 80, hints: 2 },
    },
  ],
};

/** Pravila nivoa Škole iksa i oksa (isto koristi generator `packages/scripts/tictac-campaign.ts`). */
export function tictacLevelRules(o: {
  mode: 'classic' | 'nesting' | 'ultimate';
  level: 'easy' | 'medium' | 'hard';
  preset?: { cell: number; seat: number; size?: number }[];
  fade?: number;
  first?: number;
  perSize?: number;
}): Record<string, unknown> {
  return { mode: o.mode, turn: { timeSec: 0 }, first: o.first ?? 0, fade: o.fade ?? 0, preset: o.preset ?? [], opponents: { level: o.level }, ...(o.perSize ? { nesting: { perSize: o.perSize } } : {}) };
}

/** Zagonetke prvog poglavlja: X na potezu sigurno pobjeđuje u `n` poteza (provjerava test sa `tictacForcedWin`). */
export const TICTAC_STARTER_PUZZLES: { n: number; preset: { cell: number; seat: number }[] }[] = [
  { n: 1, preset: [{ cell: 0, seat: 0 }, { cell: 3, seat: 1 }, { cell: 2, seat: 0 }, { cell: 8, seat: 1 }] },
  { n: 1, preset: [{ cell: 4, seat: 0 }, { cell: 5, seat: 1 }, { cell: 7, seat: 0 }, { cell: 8, seat: 1 }] },
  { n: 2, preset: [{ cell: 3, seat: 0 }, { cell: 5, seat: 1 }, { cell: 2, seat: 0 }, { cell: 1, seat: 1 }] },
  { n: 2, preset: [{ cell: 0, seat: 0 }, { cell: 6, seat: 1 }, { cell: 1, seat: 0 }, { cell: 2, seat: 1 }] },
  { n: 2, preset: [{ cell: 5, seat: 0 }, { cell: 4, seat: 1 }, { cell: 7, seat: 0 }, { cell: 3, seat: 1 }] },
];

/**
 * Iks-oks, Škola iksa i oksa (PLAN A18.4): prvo poglavlje (Klupa) je Klasik protiv lakog bota, od 6. nivoa
 * zagonetke (pobijedi iz zadane pozicije). Ostala poglavlja (Ploča, Babuške, Velike babuške, Tabla u tabli,
 * Školsko takmičenje, Finale) pravi generator.
 */
export const TICTAC_STARTER_CAMPAIGN: Campaign = {
  id: 'tictac-skola',
  game: 'tictac',
  version: 1,
  name: t('Škola iksa i oksa', 'Chalk School'),
  guide: CAMPAIGN_GUIDES.tictac,
  chapters: [
    {
      id: 'klupa',
      name: t('Klupa', 'The Desk'),
      starsToUnlock: 0,
      intro: [
        { text: t('Dobar dan, đače! Ja sam Kreda, a ovo je moja ploča. Danas učimo iks-oks.', 'Good morning, pupil! I’m Chalky, and this is my blackboard. Today we learn noughts and crosses.'), show: 'ttLine' },
        { text: t('Ti crtaš X, bot crta O, naizmjenično. Tri svoja znaka u nizu, vodoravno, uspravno ili ukoso, i partija je tvoja.', 'You draw X, the bot draws O, in turns. Three of your marks in a row, across, down or diagonally, and the game is yours.') },
        { text: t('Pazi i na njegove znakove: kad ima dva u nizu, zatvori mu treće polje!', 'Watch its marks too: when it has two in a row, block the third square!'), show: 'ttBlock' },
      ],
      outro: [{ text: t('Odlično! Sljedeći čas je za pločom: pametniji bot i moja spužva.', 'Excellent! Next lesson is at the blackboard: a smarter bot and my sponge.') }],
      levels: Array.from({ length: 10 }, (_, i): CampaignLevel => {
        const pz = i >= 5 ? TICTAC_STARTER_PUZZLES[i - 5]! : null;
        return {
          id: `tt-klupa-${i + 1}`,
          version: 1,
          name: pz ? t(`Zadatak ${i - 4}`, `Puzzle ${i - 4}`) : t(`Čas ${i + 1}`, `Lesson ${i + 1}`),
          rules: tictacLevelRules({ mode: 'classic', level: pz ? 'hard' : 'easy', preset: pz?.preset ?? [], first: !pz && i % 2 === 1 ? 1 : 0 }),
          goals: pz ? [gte('won', 1), lte('moves', pz.n + 1), lte('moves', pz.n)] : [gte('won', 1), lte('moves', 5), lte('moves', 4 - (i >= 3 ? 1 : 0))],
          ...(i === 5 ? { story: [{ text: t('Zadatak! Na ploči su već neki znakovi. Ti si na potezu: nađi pobjedu.', 'A puzzle! Some marks are already on the board. It’s your move: find the win.'), show: 'ttPuzzle' }] } : {}),
        };
      }),
      reward: { coins: 150, xp: 80, hints: 2 },
    },
  ],
};

/** Ugrađene kampanje po igri (Peaks i Mahjong nastaju iz rasporeda: campaignFromLayouts). */
export const STARTER_CAMPAIGNS = {
  freecell: FREECELL_STARTER_CAMPAIGN,
  spider: SPIDER_STARTER_CAMPAIGN,
  kockice: KOCKICE_STARTER_CAMPAIGN,
  spinyamb: SPINYAMB_STARTER_CAMPAIGN,
  blocks: BLOCKS_STARTER_CAMPAIGN,
  blockfit: BLOCKFIT_STARTER_CAMPAIGN,
  ludo: LUDO_STARTER_CAMPAIGN,
  hexa: HEXA_STARTER_CAMPAIGN,
  five: FIVE_STARTER_CAMPAIGN,
  tictac: TICTAC_STARTER_CAMPAIGN,
} as const;
