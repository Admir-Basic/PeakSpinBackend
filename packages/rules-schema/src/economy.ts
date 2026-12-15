import { z } from 'zod';
import { CatalogThemeSchema, THEME_IDS, type ThemeId } from './cosmetics';
import { m } from './meta';

/**
 * Ekonomija (PLAN A9): energija ⚡ i prodavnica za coinse. Dio pravila nagrada (`RewardRules.economy`),
 * pa se mijenja u dashboardu (Nagrade) i stiže u aplikaciju kroz `/content` (`economy`).
 * Virtualna valuta (coinsi, 💡, ⚡) se nikad ne mijenja u novac (nema isplate). Coinsi se mogu kupiti u storu (paketi coinsa).
 */
const count = (min: number, max: number, bs: string, en: string, help?: [string, string]) =>
  z
    .number()
    .int()
    .min(min)
    .max(max)
    .meta(m(bs, en, { unit: 'count', ...(help ? { helpBs: help[0], helpEn: help[1] } : {}) }));

const NO_BOOSTERS = { addTime: 0, undo: 0, wildToPile: 0, hammer: 0, shuffle: 0 };
const boosterPack = (coins: number, b: Partial<typeof NO_BOOSTERS>) => ({ coins, energy: 0, hints: 0, refill: false, unlimitedMinutes: 0, nameChanges: 0, boosters: { ...NO_BOOSTERS, ...b } });
/** paketi boostera za coinse (PLAN A10) */
export const DEFAULT_SHOP_BOOSTERS = { boostTime: boosterPack(150, { addTime: 3 }), boostUndo: boosterPack(200, { undo: 3 }), boostWild: boosterPack(250, { wildToPile: 3 }), boostHammer: boosterPack(200, { hammer: 3 }), boostShuffle: boosterPack(150, { shuffle: 3 }) };

/** Stavka prodavnice; labele nose naziv stavke, jer dashboard ugniježđene objekte crta bez podnaslova. */
const shopItem = (bs: string, en: string) =>
  z
    .object({
      coins: count(0, 100_000, `${bs}: cijena (coinsi)`, `${en}: price (coins)`),
      energy: count(0, 500, `${bs}: daje ⚡`, `${en}: gives ⚡`),
      hints: count(0, 99, `${bs}: daje 💡`, `${en}: gives 💡`),
      /** dopuni energiju do maksimuma (umjesto `energy`) */
      refill: z.boolean().meta(m(`${bs}: dopuna ⚡ do maksimuma`, `${en}: refill ⚡ to max`)),
      /** neograničena energija toliko minuta (PLAN A9.6 faza 5); dodano poslije: default 0 */
      unlimitedMinutes: count(0, 24 * 60, `${bs}: neograničena ⚡ (minuta)`, `${en}: unlimited ⚡ (minutes)`).default(0),
      /** promjene nadimka (2026-11-30); dodano poslije: default 0 */
      nameChanges: count(0, 10, `${bs}: promjena imena`, `${en}: name changes`).default(0),
      /** boosteri (PLAN A10); dodano poslije: default 0 */
      boosters: z
        .object({
          addTime: count(0, 99, `${bs}: daje ⏱ +vrijeme`, `${en}: gives ⏱ add time`),
          undo: count(0, 99, `${bs}: daje ↶ drugu šansu`, `${en}: gives ↶ second chance`),
          wildToPile: count(0, 99, `${bs}: daje 🃏 džoker`, `${en}: gives 🃏 joker`),
          /** Slagalica (PLAN A17 faza 5); dodano poslije: default 0 */
          hammer: count(0, 99, `${bs}: daje 🔨 čekić`, `${en}: gives 🔨 hammer`).default(0),
          shuffle: count(0, 99, `${bs}: daje 🔄 nova tri`, `${en}: gives 🔄 new three`).default(0),
        })
        .default(NO_BOOSTERS),
    })
    .meta(m(bs, en));
export const ShopCoinItemSchema = shopItem('Stavka prodavnice', 'Shop item');
export type ShopCoinItem = z.infer<typeof ShopCoinItemSchema>;

/** Proizvod u storu (Google Play / App Store preko RevenueCata, PLAN A9.4); `productId` je id proizvoda u storu. */
const storeProduct = (bs: string, en: string) =>
  z
    .object({
      productId: z
        .string()
        .min(1)
        .max(100)
        .meta(m(`${bs}: id proizvoda u storu`, `${en}: store product id`)),
      /** dodano poslije (paketi coinsa): default 0 */
      coins: count(0, 1_000_000, `${bs}: daje 🪙`, `${en}: gives 🪙`).default(0),
      energy: count(0, 999, `${bs}: daje ⚡`, `${en}: gives ⚡`),
      hints: count(0, 999, `${bs}: daje 💡`, `${en}: gives 💡`),
      noAds: z.boolean().meta(m(`${bs}: ukida međureklame (trajno)`, `${en}: removes interstitials (forever)`)),
      unlimitedMinutes: count(0, 366 * 24 * 60, `${bs}: neograničena ⚡ (minuta)`, `${en}: unlimited ⚡ (minutes)`),
      /** neograničena energija zauvijek (umjesto minuta); dodano poslije: default false */
      unlimitedForever: z.boolean().meta(m(`${bs}: neograničena ⚡ zauvijek`, `${en}: unlimited ⚡ forever`)).default(false),
      oncePerAccount: z.boolean().meta(m(`${bs}: samo jednom po nalogu`, `${en}: once per account`)),
      /** teme (izgled igre, PLAN A12): paket teme za pravi novac; dodano poslije: default [] */
      themes: z
        .array(z.enum(THEME_IDS))
        .max(20)
        .meta(m(`${bs}: daje teme`, `${en}: gives themes`))
        .default([]),
    })
    .meta(m(bs, en));
export const StoreProductSchema = storeProduct('Proizvod', 'Product');
export type StoreProduct = z.infer<typeof StoreProductSchema>;
export const STORE_PRODUCT_KEYS = ['energy10', 'energy30', 'hints5', 'hints15', 'hints40', 'noAds', 'starter', 'unlimited1h', 'unlimited1d', 'unlimited30d', 'unlimitedForever', 'coinsSmall', 'coinsMedium', 'coinsLarge', 'themePicture', 'themeIce', 'themeForge', 'themeSpring', 'themeSailor', 'themeForest', 'themeGold', 'themeClock', 'themeStorm', 'themeDesert', 'themeFire', 'themeFestival', 'themeRoyal', 'themeAutumn', 'themeNight', 'themeNeon', 'themePackSeasons', 'themePackJourney', 'themePackSplendor', 'themePackAll'] as const;
export type StoreProductKey = (typeof STORE_PRODUCT_KEYS)[number];

const product = (productId: string, p: Partial<StoreProduct>): StoreProduct => ({ productId, coins: 0, energy: 0, hints: 0, noAds: false, unlimitedMinutes: 0, unlimitedForever: false, oncePerAccount: false, themes: [], ...p });
/** id-jevi proizvoda moraju biti isti u Play Console / App Store Connect i RevenueCatu */
export const DEFAULT_STORE_PRODUCTS: Record<StoreProductKey, StoreProduct> = {
  // energija je ×5 (2026-11-28): manji paket 50 ⚡, veći 150 ⚡ (ključevi energy10 / energy30 ostaju)
  energy10: product('peakspin_energy_50', { energy: 50 }),
  energy30: product('peakspin_energy_150', { energy: 150 }),
  hints5: product('peakspin_hints_5', { hints: 5 }),
  hints15: product('peakspin_hints_15', { hints: 15 }),
  hints40: product('peakspin_hints_40', { hints: 40 }),
  noAds: product('peakspin_no_ads', { noAds: true, oncePerAccount: true }),
  starter: product('peakspin_starter', { noAds: true, hints: 20, energy: 100, oncePerAccount: true }),
  // neograničena energija: 1 sat, 1 dan, 30 dana, zauvijek (jednom po nalogu)
  unlimited1h: product('peakspin_unlimited_1h', { unlimitedMinutes: 60 }),
  unlimited1d: product('peakspin_unlimited_1d', { unlimitedMinutes: 24 * 60 }),
  unlimited30d: product('peakspin_unlimited_30d', { unlimitedMinutes: 30 * 24 * 60 }),
  unlimitedForever: product('peakspin_unlimited_forever', { unlimitedForever: true, oncePerAccount: true }),
  // paketi coinsa (coinsi se kupuju, ali se nikad ne mijenjaju nazad u novac)
  coinsSmall: product('peakspin_coins_1000', { coins: 1000 }),
  coinsMedium: product('peakspin_coins_3000', { coins: 3000 }),
  coinsLarge: product('peakspin_coins_10000', { coins: 10000 }),
  // teme za pravi novac (PLAN A12): ista tema se može kupiti i za coinse (`economy.themes`)
  // PLAN A15.6: dosadašnji osnovni dizajn sa likovima J/Q/K
  themePicture: product('peakspin_theme_picture', { themes: ['picture'], oncePerAccount: true }),
  themeIce: product('peakspin_theme_ice', { themes: ['ice'], oncePerAccount: true }),
  // PLAN A12.6, talas 1
  themeForge: product('peakspin_theme_forge', { themes: ['forge'], oncePerAccount: true }),
  themeSpring: product('peakspin_theme_spring', { themes: ['spring'], oncePerAccount: true }),
  themeSailor: product('peakspin_theme_sailor', { themes: ['sailor'], oncePerAccount: true }),
  themeForest: product('peakspin_theme_forest', { themes: ['forest'], oncePerAccount: true }),
  // PLAN A12.6, talas 2
  themeGold: product('peakspin_theme_gold', { themes: ['gold'], oncePerAccount: true }),
  themeClock: product('peakspin_theme_clock', { themes: ['clock'], oncePerAccount: true }),
  themeStorm: product('peakspin_theme_storm', { themes: ['storm'], oncePerAccount: true }),
  themeDesert: product('peakspin_theme_desert', { themes: ['desert'], oncePerAccount: true }),
  themeFire: product('peakspin_theme_fire', { themes: ['fire'], oncePerAccount: true }),
  themeFestival: product('peakspin_theme_festival', { themes: ['festival'], oncePerAccount: true }),
  themeRoyal: product('peakspin_theme_royal', { themes: ['royal'], oncePerAccount: true }),
  themeAutumn: product('peakspin_theme_autumn', { themes: ['autumn'], oncePerAccount: true }),
  themeNight: product('peakspin_theme_night', { themes: ['night'], oncePerAccount: true }),
  themeNeon: product('peakspin_theme_neon', { themes: ['neon'], oncePerAccount: true }),
  // paketi više tema (PLAN A12.5): jedna kupovina, sve teme iz paketa (koje igrač već ima ostaju kakve jesu)
  themePackSeasons: product('peakspin_theme_pack_seasons', { themes: ['spring', 'autumn', 'ice', 'storm'], oncePerAccount: true }),
  themePackJourney: product('peakspin_theme_pack_journey', { themes: ['sailor', 'forest', 'desert', 'clock'], oncePerAccount: true }),
  themePackSplendor: product('peakspin_theme_pack_splendor', { themes: ['gold', 'royal', 'festival', 'fire'], oncePerAccount: true }),
  themePackAll: product('peakspin_theme_pack_all', { themes: ['picture', 'ice', 'forge', 'spring', 'sailor', 'forest', 'gold', 'clock', 'storm', 'desert', 'fire', 'festival', 'royal', 'autumn', 'night', 'neon'], oncePerAccount: true }),
};

/**
 * Planirane cijene u eurima (2026-12-09, Admir): upisuju se u Play Console i App Store Connect pod istim `productId`.
 * Aplikacija ih prikazuje samo dok store nije podešen (testna faza); poslije piše cijena iz stora u valuti igrača.
 * Pravilo: 1 € ≈ 1.000 🪙, a kupovina za novac nikad nije lošija od kupovine istog za kupljene coinse.
 */
export const PLANNED_STORE_PRICES_EUR: Record<StoreProductKey, number> = {
  coinsSmall: 0.99,
  coinsMedium: 2.49,
  coinsLarge: 6.99,
  energy10: 0.99,
  energy30: 2.49,
  unlimited1h: 0.99,
  unlimited1d: 1.99,
  unlimited30d: 7.99,
  unlimitedForever: 19.99,
  hints5: 0.99,
  hints15: 1.99,
  hints40: 3.99,
  noAds: 3.99,
  starter: 4.99,
  themePicture: 1.99,
  themeIce: 1.99,
  themeForge: 1.99,
  themeSpring: 1.99,
  themeSailor: 1.99,
  themeForest: 1.99,
  themeGold: 1.99,
  themeClock: 1.99,
  themeStorm: 1.99,
  themeDesert: 1.99,
  themeFire: 1.99,
  themeFestival: 1.99,
  themeRoyal: 1.99,
  themeAutumn: 1.99,
  themeNight: 2.99,
  themeNeon: 1.99,
  themePackSeasons: 4.99,
  themePackJourney: 4.99,
  themePackSplendor: 4.99,
  themePackAll: 12.99,
};

/** "Zauvijek" se upiše kao datum daleko u budućnosti; sve preko 10 godina telefon prikazuje kao zauvijek. */
export const UNLIMITED_FOREVER_UNTIL = Date.UTC(9999, 11, 31);
export const isUnlimitedForever = (msLeft: number | null) => msLeft !== null && msLeft > 10 * 365 * 24 * 3600_000;

/** cijene tema u coinsima (PLAN A12) */
export const DEFAULT_THEME_PRICES = { picture: 3000, ice: 4000, forge: 3500, spring: 3500, sailor: 4000, forest: 4000, gold: 4500, clock: 4000, storm: 4000, desert: 4000, fire: 4000, festival: 4500, royal: 4500, autumn: 3500, night: 6000, neon: 4500 };

export const DEFAULT_ADS = { enabled: true, energyAmount: 5, energyPerDay: 5, hintsPerDay: 3, coinsDoublePerDay: 3, boostersPerDay: 3, interstitialEveryGames: 3, interstitialMinSeconds: 180, interstitialGraceGames: 5 };

/** Stavke prodavnice za coinse (id je stabilan: aplikacija i server ga koriste). */
export const SHOP_COIN_ITEM_IDS = ['energy1', 'energyRefill', 'hints3', 'unlimited1h', 'nameChange', 'boostTime', 'boostUndo', 'boostWild', 'boostHammer', 'boostShuffle'] as const;
export type ShopCoinItemId = (typeof SHOP_COIN_ITEM_IDS)[number];

export const EconomyRulesSchema = z
  .object({
    energyMax: count(1, 250, 'Energija: maksimum', 'Energy: maximum', ['Do ovoliko se ⚡ puni sama; novi igrač počinje pun.', 'Energy refills by itself up to this; new players start full.']),
    energyRegenMinutes: count(1, 24 * 60, 'Energija: minuta za 1 ⚡', 'Energy: minutes per 1 ⚡'),
    energyHardCap: count(1, 999, 'Energija: najviše ukupno (poklon, kupovina)', 'Energy: absolute cap (gifts, purchases)', [
      'Kupljena ili poklonjena ⚡ smije preći maksimum do ove granice, ali se iznad maksimuma ne puni sama.',
      'Bought or gifted ⚡ may exceed the maximum up to this cap, but does not refill above the maximum.',
    ]),
    campaignCost: count(0, 50, 'Kampanja: ⚡ po pokušaju', 'Campaign: ⚡ per attempt', [
      'Skine se na početku nivoa i vrati se kad je nivo pređen (troši se samo neuspjeh).',
      'Taken when a level starts and returned when it is passed (only failure costs).',
    ]),
    onlineCost: count(0, 50, 'Online javni meč: ⚡ po meču', 'Online public match: ⚡ per match', [
      'Skine se kad meč počne; privatne sobe, LAN i turniri su besplatni.',
      'Taken when the match starts; private rooms, LAN and tournaments are free.',
    ]),
    onlineWinnerRefund: z.boolean().meta(m('Online: pobjednik dobije ⚡ nazad', 'Online: winner gets ⚡ back')),
    shop: z
      .object({
        energy1: shopItem('Prodavnica paket ⚡', 'Shop ⚡ pack'),
        energyRefill: shopItem('Prodavnica dopuna ⚡', 'Shop energy refill'),
        hints3: shopItem('Prodavnica paket 💡', 'Shop hint pack'),
        unlimited1h: shopItem('Prodavnica neograničena ⚡', 'Shop unlimited ⚡').default({ coins: 800, energy: 0, hints: 0, refill: false, unlimitedMinutes: 60, nameChanges: 0, boosters: NO_BOOSTERS }),
        nameChange: shopItem('Prodavnica promjena imena', 'Shop name change').default({ coins: 1500, energy: 0, hints: 0, refill: false, unlimitedMinutes: 0, nameChanges: 1, boosters: NO_BOOSTERS }),
        /** boosteri (PLAN A10): po 3 za coinse */
        boostTime: shopItem('Prodavnica 3 × ⏱', 'Shop 3 × ⏱').default(DEFAULT_SHOP_BOOSTERS.boostTime),
        boostUndo: shopItem('Prodavnica 3 × ↶', 'Shop 3 × ↶').default(DEFAULT_SHOP_BOOSTERS.boostUndo),
        boostWild: shopItem('Prodavnica 3 × 🃏', 'Shop 3 × 🃏').default(DEFAULT_SHOP_BOOSTERS.boostWild),
        /** Slagalica (PLAN A17 faza 5); dodano poslije: default za stara snimljena pravila */
        boostHammer: shopItem('Prodavnica 3 × 🔨', 'Shop 3 × 🔨').default(DEFAULT_SHOP_BOOSTERS.boostHammer),
        boostShuffle: shopItem('Prodavnica 3 × 🔄', 'Shop 3 × 🔄').default(DEFAULT_SHOP_BOOSTERS.boostShuffle),
      })
      .meta(m('Prodavnica za coinse', 'Coin shop')),
    /** PLAN A9.3: reklame (AdMob); nagradu za nagrađenu reklamu upisuje server (SSV) */
    ads: z
      .object({
        enabled: z.boolean().meta(m('Reklame uključene', 'Ads enabled', { helpBs: 'Isključeno: nema ni nagrađenih reklama ni međureklama.', helpEn: 'Off: no rewarded ads and no interstitials.' })),
        /** dodano poslije (energija ×5): default za stara snimljena pravila */
        energyAmount: count(1, 50, 'Reklama za ⚡: koliko ⚡ daje', 'Ad for ⚡: how much ⚡ it gives').default(5),
        energyPerDay: count(0, 50, 'Reklama za ⚡: puta dnevno', 'Ad for ⚡: times per day'),
        hintsPerDay: count(0, 50, 'Reklama za +1 💡: puta dnevno', 'Ad for +1 💡: times per day'),
        coinsDoublePerDay: count(0, 50, 'Reklama "udvostruči coinse": puta dnevno', 'Ad "double coins": times per day', [
          'Na ekranu rezultata solo partije ili nivoa kampanje; udvostruči coinse te partije (zadnjih 15 min).',
          'On the result screen of a solo game or campaign level; doubles the coins of that game (last 15 min).',
        ]),
        /** dodano poslije (boosteri, PLAN A10): default za stara snimljena pravila */
        boostersPerDay: count(0, 50, 'Reklama za +1 booster: puta dnevno', 'Ad for +1 booster: times per day').default(3),
        interstitialEveryGames: count(1, 50, 'Međureklama: najviše jedna na ovoliko završenih partija', 'Interstitial: at most one per this many finished games'),
        interstitialMinSeconds: count(0, 3600, 'Međureklama: najmanje sekundi između dvije', 'Interstitial: minimum seconds between two'),
        interstitialGraceGames: count(0, 100, 'Međureklama: ne u prvih ovoliko partija novog igrača', 'Interstitial: not in the first games of a new player'),
      })
      .meta(m('Reklame', 'Ads'))
      .default(DEFAULT_ADS),
    /** PLAN A9.4: proizvodi u storu (RevenueCat); šta svaki daje, server upiše kad kupovina stigne (webhook) */
    store: z
      .object({
        energy10: storeProduct('Store manji paket ⚡', 'Store small ⚡ pack'),
        energy30: storeProduct('Store veći paket ⚡', 'Store large ⚡ pack'),
        hints5: storeProduct('Store 5 💡', 'Store 5 💡'),
        hints15: storeProduct('Store 15 💡', 'Store 15 💡'),
        hints40: storeProduct('Store 40 💡', 'Store 40 💡'),
        noAds: storeProduct('Store Bez reklama', 'Store No ads'),
        starter: storeProduct('Store početni paket', 'Store starter pack'),
        unlimited1h: storeProduct('Store neograničena ⚡ 1 sat', 'Store unlimited ⚡ 1 hour'),
        /** dodano poslije: default za stara snimljena pravila */
        unlimited1d: storeProduct('Store neograničena ⚡ 1 dan', 'Store unlimited ⚡ 1 day').default(DEFAULT_STORE_PRODUCTS.unlimited1d),
        unlimited30d: storeProduct('Store neograničena ⚡ 30 dana', 'Store unlimited ⚡ 30 days').default(DEFAULT_STORE_PRODUCTS.unlimited30d),
        unlimitedForever: storeProduct('Store neograničena ⚡ zauvijek', 'Store unlimited ⚡ forever').default(DEFAULT_STORE_PRODUCTS.unlimitedForever),
        coinsSmall: storeProduct('Store mali paket 🪙', 'Store small 🪙 pack').default(DEFAULT_STORE_PRODUCTS.coinsSmall),
        coinsMedium: storeProduct('Store srednji paket 🪙', 'Store medium 🪙 pack').default(DEFAULT_STORE_PRODUCTS.coinsMedium),
        coinsLarge: storeProduct('Store veliki paket 🪙', 'Store large 🪙 pack').default(DEFAULT_STORE_PRODUCTS.coinsLarge),
        themePicture: storeProduct('Store tema Slikovita', 'Store Picture theme').default(DEFAULT_STORE_PRODUCTS.themePicture),
        themeIce: storeProduct('Store tema Ledena', 'Store Frost theme').default(DEFAULT_STORE_PRODUCTS.themeIce),
        themeForge: storeProduct('Store tema Kovačnica', 'Store Forge theme').default(DEFAULT_STORE_PRODUCTS.themeForge),
        themeSpring: storeProduct('Store tema Proljetna', 'Store Spring theme').default(DEFAULT_STORE_PRODUCTS.themeSpring),
        themeSailor: storeProduct('Store tema Mornarska', 'Store Sailor theme').default(DEFAULT_STORE_PRODUCTS.themeSailor),
        themeForest: storeProduct('Store tema Šumska', 'Store Forest theme').default(DEFAULT_STORE_PRODUCTS.themeForest),
        themeGold: storeProduct('Store tema Zlatna', 'Store Golden theme').default(DEFAULT_STORE_PRODUCTS.themeGold),
        themeClock: storeProduct('Store tema Sahat-kula', 'Store Clock Tower theme').default(DEFAULT_STORE_PRODUCTS.themeClock),
        themeStorm: storeProduct('Store tema Olujna', 'Store Storm theme').default(DEFAULT_STORE_PRODUCTS.themeStorm),
        themeDesert: storeProduct('Store tema Pustinja', 'Store Desert theme').default(DEFAULT_STORE_PRODUCTS.themeDesert),
        themeFire: storeProduct('Store tema Vatrena', 'Store Fire theme').default(DEFAULT_STORE_PRODUCTS.themeFire),
        themeFestival: storeProduct('Store tema Festival', 'Store Festival theme').default(DEFAULT_STORE_PRODUCTS.themeFestival),
        themeRoyal: storeProduct('Store tema Kraljevska', 'Store Royal theme').default(DEFAULT_STORE_PRODUCTS.themeRoyal),
        themeAutumn: storeProduct('Store tema Jesenja', 'Store Autumn theme').default(DEFAULT_STORE_PRODUCTS.themeAutumn),
        themeNight: storeProduct('Store tema Noćna', 'Store Night theme').default(DEFAULT_STORE_PRODUCTS.themeNight),
        themeNeon: storeProduct('Store tema Neon', 'Store Neon theme').default(DEFAULT_STORE_PRODUCTS.themeNeon),
        themePackSeasons: storeProduct('Store paket tema Godišnja doba', 'Store theme pack Seasons').default(DEFAULT_STORE_PRODUCTS.themePackSeasons),
        themePackJourney: storeProduct('Store paket tema Putovanje', 'Store theme pack Journey').default(DEFAULT_STORE_PRODUCTS.themePackJourney),
        themePackSplendor: storeProduct('Store paket tema Sjaj', 'Store theme pack Splendor').default(DEFAULT_STORE_PRODUCTS.themePackSplendor),
        themePackAll: storeProduct('Store paket Sve teme', 'Store pack All themes').default(DEFAULT_STORE_PRODUCTS.themePackAll),
      })
      .meta(m('Proizvodi u storu', 'Store products'))
      .default(DEFAULT_STORE_PRODUCTS),
    /** PLAN A12: cijene tema (izgled igre) u coinsima; 0 = ne prodaje se */
    themes: z
      .object({
        /** PLAN A15.6: dosadašnji osnovni dizajn sa likovima, dodano poslije, pa default */
        picture: count(0, 100_000, 'Tema Slikovita: cijena (coinsi)', 'Picture theme: price (coins)').default(DEFAULT_THEME_PRICES.picture),
        ice: count(0, 100_000, 'Tema Ledena: cijena (coinsi)', 'Frost theme: price (coins)'),
        /** talas 1 (PLAN A12.6): dodano poslije, pa default */
        forge: count(0, 100_000, 'Tema Kovačnica: cijena (coinsi)', 'Forge theme: price (coins)').default(DEFAULT_THEME_PRICES.forge),
        spring: count(0, 100_000, 'Tema Proljetna: cijena (coinsi)', 'Spring theme: price (coins)').default(DEFAULT_THEME_PRICES.spring),
        sailor: count(0, 100_000, 'Tema Mornarska: cijena (coinsi)', 'Sailor theme: price (coins)').default(DEFAULT_THEME_PRICES.sailor),
        forest: count(0, 100_000, 'Tema Šumska: cijena (coinsi)', 'Forest theme: price (coins)').default(DEFAULT_THEME_PRICES.forest),
        gold: count(0, 100_000, 'Tema Zlatna: cijena (coinsi)', 'Golden theme: price (coins)').default(DEFAULT_THEME_PRICES.gold),
        clock: count(0, 100_000, 'Tema Sahat-kula: cijena (coinsi)', 'Clock Tower theme: price (coins)').default(DEFAULT_THEME_PRICES.clock),
        storm: count(0, 100_000, 'Tema Olujna: cijena (coinsi)', 'Storm theme: price (coins)').default(DEFAULT_THEME_PRICES.storm),
        desert: count(0, 100_000, 'Tema Pustinja: cijena (coinsi)', 'Desert theme: price (coins)').default(DEFAULT_THEME_PRICES.desert),
        fire: count(0, 100_000, 'Tema Vatrena: cijena (coinsi)', 'Fire theme: price (coins)').default(DEFAULT_THEME_PRICES.fire),
        festival: count(0, 100_000, 'Tema Festival: cijena (coinsi)', 'Festival theme: price (coins)').default(DEFAULT_THEME_PRICES.festival),
        royal: count(0, 100_000, 'Tema Kraljevska: cijena (coinsi)', 'Royal theme: price (coins)').default(DEFAULT_THEME_PRICES.royal),
        autumn: count(0, 100_000, 'Tema Jesenja: cijena (coinsi)', 'Autumn theme: price (coins)').default(DEFAULT_THEME_PRICES.autumn),
        night: count(0, 100_000, 'Tema Noćna: cijena (coinsi; osvaja se i završenom kampanjom)', 'Night theme: price (coins; also won by finishing a campaign)').default(DEFAULT_THEME_PRICES.night),
        neon: count(0, 100_000, 'Tema Neon: cijena (coinsi)', 'Neon theme: price (coins)').default(DEFAULT_THEME_PRICES.neon),
      })
      .meta(m('Teme (izgled igre)', 'Themes (game look)'))
      .default(DEFAULT_THEME_PRICES),
    /** teme iz kataloga: nova tema bez nove verzije aplikacije (slike na serveru, kupuje se za coinse); dodano poslije, pa default */
    catalogThemes: z
      .array(CatalogThemeSchema)
      .max(50)
      .superRefine((list, ctx) => {
        const seen = new Set<string>();
        list.forEach((t, i) => {
          if ((THEME_IDS as readonly string[]).includes(t.id)) ctx.addIssue({ code: 'custom', path: [i, 'id'], message: `${t.id} je ugrađena tema` });
          else if (seen.has(t.id)) ctx.addIssue({ code: 'custom', path: [i, 'id'], message: `${t.id} se ponavlja` });
          seen.add(t.id);
        });
      })
      .meta(m('Teme iz kataloga (bez nove verzije aplikacije)', 'Catalog themes (no new app version)', { helpBs: 'Slike prave `pnpm gen:cards` u public/themes/<id>/ na serveru; ovdje su ime, boje, čestice i cijena.', helpEn: 'Images come from `pnpm gen:cards` into public/themes/<id>/ on the server; name, colors, particles and price are here.' }))
      .default([]),
    /** PLAN A12.3: završeno poglavlje daje probu teme poglavlja (jednom po temi); dodano poslije, pa default */
    themeTrialHours: count(0, 168, 'Proba teme poslije poglavlja (sati, 0 = bez)', 'Theme trial after a chapter (hours, 0 = off)', [
      'Igrač koji završi poglavlje dobije temu tog poglavlja na probu (svaku temu jednom).',
      'A player who finishes a chapter gets that chapter theme on trial (each theme once).',
    ]).default(24),
  })
  .meta(m('Energija i prodavnica', 'Energy and shop'));
export type EconomyRules = z.infer<typeof EconomyRulesSchema>;

/**
 * Energija je ×5 (2026-11-28): ista igra, finije jedinice (25 max, 5 po pokušaju, +1 na 5 min = pokušaj za 25 min).
 * Snimljena pravila i energiju igrača preračunala je migracija `energy_x5` u backendu.
 */
export const DEFAULT_ECONOMY_RULES: EconomyRules = {
  energyMax: 25,
  energyRegenMinutes: 5,
  energyHardCap: 495,
  campaignCost: 5,
  onlineCost: 5,
  onlineWinnerRefund: true,
  shop: {
    // cijene za coinse usklađene sa storom 2026-12-09 (1 € ≈ 1.000 🪙): 5 ⚡ 80 → 100, dopuna 300 → 400, 3 💡 250 → 400, 1 sat ∞ 600 → 800
    energy1: { coins: 100, energy: 5, hints: 0, refill: false, unlimitedMinutes: 0, nameChanges: 0, boosters: NO_BOOSTERS },
    energyRefill: { coins: 400, energy: 0, hints: 0, refill: true, unlimitedMinutes: 0, nameChanges: 0, boosters: NO_BOOSTERS },
    hints3: { coins: 400, energy: 0, hints: 3, refill: false, unlimitedMinutes: 0, nameChanges: 0, boosters: NO_BOOSTERS },
    unlimited1h: { coins: 800, energy: 0, hints: 0, refill: false, unlimitedMinutes: 60, nameChanges: 0, boosters: NO_BOOSTERS },
    nameChange: { coins: 1500, energy: 0, hints: 0, refill: false, unlimitedMinutes: 0, nameChanges: 1, boosters: NO_BOOSTERS },
    ...DEFAULT_SHOP_BOOSTERS,
  },
  ads: DEFAULT_ADS,
  store: DEFAULT_STORE_PRODUCTS,
  themes: DEFAULT_THEME_PRICES,
  catalogThemes: [],
  themeTrialHours: 24,
};

export interface EnergyState {
  /** energija sada (sa punjenjem po vremenu) */
  energy: number;
  /** od kada teče punjenje (ms); kad je energija puna, to je `now` */
  at: number;
  /** ms do sljedeće ⚡ (null kad je puna) */
  nextInMs: number | null;
}

/**
 * Energija u trenutku `now` iz snimljenog stanja (`stored` u trenutku `at`): +1 na `energyRegenMinutes` dok je ispod
 * maksimuma. Iznad maksimuma (kupljeno, poklon) ostaje kako jeste. Čista funkcija: isto računaju server i telefon.
 */
export function energyNow(stored: number, at: number, now: number, rules: Pick<EconomyRules, 'energyMax' | 'energyRegenMinutes'>): EnergyState {
  const period = rules.energyRegenMinutes * 60_000;
  const s = Math.max(0, Math.floor(stored));
  if (s >= rules.energyMax) return { energy: s, at: now, nextInMs: null };
  // sat unazad (pomjeren sat): ne puni i ne ide u minus
  const since = Math.max(0, now - at);
  const ticks = Math.floor(since / period);
  const energy = Math.min(rules.energyMax, s + ticks);
  if (energy >= rules.energyMax) return { energy, at: now, nextInMs: null };
  const from = now - at < 0 ? now : at + ticks * period;
  return { energy, at: from, nextInMs: period - (now - from) };
}

/**
 * Promjena energije (− trošak, + povrat ili kupovina) poslije punjenja do `now`. Ne ide ispod 0 ni preko `energyHardCap`.
 * Kad energija padne ispod maksimuma iz punog stanja, punjenje počinje od `now`.
 */
export function energyChange(stored: number, at: number, now: number, delta: number, rules: Pick<EconomyRules, 'energyMax' | 'energyRegenMinutes' | 'energyHardCap'>) {
  const cur = energyNow(stored, at, now, rules);
  const energy = Math.max(0, Math.min(rules.energyHardCap, cur.energy + delta));
  const applied = energy - cur.energy;
  const next = energyNow(energy, cur.at, now, rules);
  return { energy, at: next.at, applied, state: next };
}

/** Store paket koji daje samo ovu temu (dugme za pravi novac u Izgledu); null = tema nema svoj paket. */
export function themeStoreKey(rules: Pick<EconomyRules, 'store'>, theme: ThemeId): StoreProductKey | null {
  return STORE_PRODUCT_KEYS.find((k) => rules.store[k].themes.length === 1 && rules.store[k].themes[0] === theme) ?? null;
}

/** Paketi više tema u storu (PLAN A12.5), redom kako ih aplikacija pokazuje. */
export const THEME_PACK_KEYS = ['themePackSeasons', 'themePackJourney', 'themePackSplendor', 'themePackAll'] as const satisfies readonly StoreProductKey[];
export type ThemePackKey = (typeof THEME_PACK_KEYS)[number];

/** Proizvod iz kataloga po id-u u storu (null = nepoznat proizvod). */
export function storeProductById(rules: Pick<EconomyRules, 'store'>, productId: string): { key: StoreProductKey; product: StoreProduct } | null {
  for (const key of STORE_PRODUCT_KEYS) if (rules.store[key].productId === productId) return { key, product: rules.store[key] };
  return null;
}

/**
 * Da li je vrijeme za međureklamu poslije završene solo partije (PLAN A9.3). `gamesSinceLast` broji i ovu partiju.
 * Čista funkcija (test); telefon je zove na prelazu sa ekrana rezultata.
 */
export function interstitialDue(
  s: { totalGames: number; gamesSinceLast: number; msSinceLast: number | null; noAds: boolean },
  ads: Pick<EconomyRules['ads'], 'enabled' | 'interstitialEveryGames' | 'interstitialMinSeconds' | 'interstitialGraceGames'>,
): boolean {
  if (!ads.enabled || s.noAds) return false;
  if (s.totalGames <= ads.interstitialGraceGames) return false;
  if (s.gamesSinceLast < ads.interstitialEveryGames) return false;
  return s.msSinceLast === null || s.msSinceLast >= ads.interstitialMinSeconds * 1000;
}
