import { CAMPAIGN_GUIDES, type Campaign, type CampaignGoal, type CampaignLevel } from './campaign';
import { SPINYAMB_DEFAULT_RULES } from './defaults';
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

/** Ugrađene kampanje po igri (Peaks i Mahjong nastaju iz rasporeda: campaignFromLayouts). */
export const STARTER_CAMPAIGNS = {
  freecell: FREECELL_STARTER_CAMPAIGN,
  spider: SPIDER_STARTER_CAMPAIGN,
  kockice: KOCKICE_STARTER_CAMPAIGN,
  spinyamb: SPINYAMB_STARTER_CAMPAIGN,
  blocks: BLOCKS_STARTER_CAMPAIGN,
  blockfit: BLOCKFIT_STARTER_CAMPAIGN,
} as const;
