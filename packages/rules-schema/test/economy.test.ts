import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_ECONOMY_RULES as E, DEFAULT_ECONOMY_RULES, DEFAULT_REWARD_RULES, EconomyRulesSchema, RewardRulesSchema, energyChange, energyNow, storeProductById, themeStoreKey, setThemeCatalog, themeDef, isThemeKey, themeKeys, themePrice } from '../src/index';

const MIN = 60_000;

test('ekonomija: default prolazi šemu; stara pravila nagrada dobiju default ekonomije', () => {
  assert.equal(EconomyRulesSchema.safeParse(E).success, true);
  const { economy: _, ...old } = DEFAULT_REWARD_RULES;
  assert.deepEqual(RewardRulesSchema.parse(old).economy, E);
});

/** mehanika punjenja na staroj skali (5 max, 1 na 30 min, granica 99); brojevi u testu su lakši za čitanje */
const O = { ...E, energyMax: 5, energyRegenMinutes: 30, energyHardCap: 99 };

test('energija ×5: 25 max, +1 na 5 min, 5 po pokušaju (pokušaj za 25 min); paketi i reklama ×5', () => {
  assert.deepEqual([E.energyMax, E.energyRegenMinutes, E.campaignCost, E.onlineCost, E.energyHardCap], [25, 5, 5, 5, 495]);
  assert.equal(E.campaignCost * E.energyRegenMinutes, 25, 'pokušaj se vrati za 25 min');
  assert.deepEqual([E.shop.energy1.energy, E.store.energy10.energy, E.store.energy30.energy, E.store.starter.energy, E.ads.energyAmount], [5, 50, 150, 150, 5]);
  assert.equal(energyNow(0, 0, 25 * MIN, E).energy, 5);
  assert.equal(energyNow(0, 0, 999 * MIN, E).energy, 25);
});

test('energija se puni 1 na 30 min do maksimuma, iznad maksimuma ne', () => {
  assert.deepEqual(energyNow(5, 0, 999 * MIN, O), { energy: 5, at: 999 * MIN, nextInMs: null });
  assert.deepEqual(energyNow(2, 0, 29 * MIN, O), { energy: 2, at: 0, nextInMs: MIN });
  assert.deepEqual(energyNow(2, 0, 61 * MIN, O), { energy: 4, at: 60 * MIN, nextInMs: 29 * MIN });
  assert.equal(energyNow(2, 0, 500 * MIN, O).energy, 5);
  assert.equal(energyNow(12, 0, 500 * MIN, O).energy, 12);
  // sat pomjeren unazad: ništa ne dobija
  assert.deepEqual(energyNow(2, 100 * MIN, 50 * MIN, O), { energy: 2, at: 50 * MIN, nextInMs: 30 * MIN });
});

test('trošak iz punog stanja pokreće punjenje od sada; ne ide ispod 0 ni preko granice', () => {
  const a = energyChange(5, 0, 100 * MIN, -1, O);
  assert.deepEqual([a.energy, a.at, a.applied, a.state.nextInMs], [4, 100 * MIN, -1, 30 * MIN]);
  // trošak usred punjenja čuva započeto punjenje
  const b = energyChange(3, 0, 10 * MIN, -1, O);
  assert.deepEqual([b.energy, b.at, b.state.nextInMs], [2, 0, 20 * MIN]);
  assert.equal(energyChange(0, 0, 0, -1, O).applied, 0);
  assert.equal(energyChange(98, 0, 0, 5, O).energy, 99);
  // povrat do maksimuma: puna, nema odbrojavanja
  assert.equal(energyChange(4, 0, 10 * MIN, 1, O).state.nextInMs, null);
});

test('katalog storea i međureklame (PLAN A9.3, A9.4)', async () => {
  const { interstitialDue, storeProductById, DEFAULT_ADS } = await import('../src/index');
  assert.deepEqual(storeProductById(E, 'peakspin_no_ads')?.key, 'noAds');
  assert.equal(storeProductById(E, 'nepoznat'), null);
  const s = { totalGames: 10, gamesSinceLast: 3, msSinceLast: 200_000, noAds: false };
  assert.equal(interstitialDue(s, DEFAULT_ADS), true);
  assert.equal(interstitialDue({ ...s, noAds: true }, DEFAULT_ADS), false, 'Bez reklama');
  assert.equal(interstitialDue({ ...s, totalGames: 5 }, DEFAULT_ADS), false, 'prvih 5 partija');
  assert.equal(interstitialDue({ ...s, gamesSinceLast: 2 }, DEFAULT_ADS), false, 'svaka 3.');
  assert.equal(interstitialDue({ ...s, msSinceLast: 60_000 }, DEFAULT_ADS), false, 'najmanje 3 min');
  assert.equal(interstitialDue({ ...s, msSinceLast: null }, DEFAULT_ADS), true);
  assert.equal(interstitialDue(s, { ...DEFAULT_ADS, enabled: false }), false);
  // stara snimljena ekonomija (bez reklama i storea) dobije defaulte
  const { ads: _a, store: _s, ...old } = E;
  const parsed = EconomyRulesSchema.parse({ ...old, shop: { energy1: { coins: 1, energy: 1, hints: 0, refill: false }, energyRefill: E.shop.energyRefill, hints3: E.shop.hints3 } });
  assert.equal(parsed.ads.energyPerDay, DEFAULT_ADS.energyPerDay);
  assert.equal(parsed.ads.energyAmount, 5, 'stara snimljena pravila: reklama daje 5 ⚡');
  assert.equal(parsed.store.starter.oncePerAccount, true);
  assert.equal(parsed.shop.unlimited1h.unlimitedMinutes, 60);
  assert.equal(parsed.shop.energy1.unlimitedMinutes, 0);
});

test('store paket teme (A12): stari katalog bez tema dobije [], themeStoreKey nađe paket teme', () => {
  const { themeIce: _t, ...oldStore } = DEFAULT_ECONOMY_RULES.store;
  const old = { ...DEFAULT_ECONOMY_RULES, store: Object.fromEntries(Object.entries(oldStore).map(([k, v]) => { const { themes: _x, ...rest } = v; return [k, rest]; })) };
  const parsed = EconomyRulesSchema.parse(old);
  assert.deepEqual(parsed.store.coinsSmall.themes, []);
  assert.deepEqual(parsed.store.themeIce.themes, ['ice']);
  assert.equal(themeStoreKey(parsed, 'ice'), 'themeIce');
  assert.equal(themeStoreKey(parsed, 'classic'), null);
  assert.equal(storeProductById(parsed, 'peakspin_theme_ice')?.key, 'themeIce');
});

test('proba teme (A12.3): stara pravila bez themeTrialHours dobiju 24 h, 0 isključuje', () => {
  const { themeTrialHours: _h, ...old } = DEFAULT_ECONOMY_RULES;
  assert.equal(EconomyRulesSchema.parse(old).themeTrialHours, 24);
  assert.equal(EconomyRulesSchema.parse({ ...DEFAULT_ECONOMY_RULES, themeTrialHours: 0 }).themeTrialHours, 0);
  assert.throws(() => EconomyRulesSchema.parse({ ...DEFAULT_ECONOMY_RULES, themeTrialHours: 200 }));
});

test('teme talasa 1 (PLAN A12.6): svaka kupovna tema ima cijenu i store paket; stara pravila samo sa Ledenom dobiju zadane cijene', async () => {
  const { THEMES, THEME_IDS } = await import('../src/cosmetics');
  for (const id of THEME_IDS) {
    if (THEMES[id].free) continue;
    assert.ok((DEFAULT_ECONOMY_RULES.themes as Record<string, number>)[id]! > 0, `cijena ${id}`);
    assert.ok(themeStoreKey(DEFAULT_ECONOMY_RULES, id), `store paket ${id}`);
  }
  const parsed = EconomyRulesSchema.parse({ ...DEFAULT_ECONOMY_RULES, themes: { ice: 5000 } });
  assert.deepEqual(parsed.themes, { picture: 3000, ice: 5000, forge: 3500, spring: 3500, sailor: 4000, forest: 4000, gold: 4500, clock: 4000, storm: 4000, desert: 4000, fire: 4000, festival: 4500, royal: 4500, autumn: 3500, night: 6000, neon: 4500 });
});

const CAT = {
  id: 'meadow',
  name: { bs: 'Livada', en: 'Meadow' },
  price: 3000,
  table: { top: '#3f7a46', bottom: '#122317', glow: '#9ccc6544', particles: 'petals' },
  dice: { body: '#ffffff', edge: '#3f7a46', pip: '#1b1b1b', pipRed: '#d32f2f', sel: '#eefbe8' },
  reel: { bg: '#183020', border: '#9ccc65' },
  tile: { body: '#6f8f4e', face: '#faf7ec', edge: '#d9d3b5' },
};

test('teme iz kataloga: stara pravila dobiju [], katalog ne smije imati ugrađenu temu ni isti id dvaput', () => {
  assert.deepEqual(EconomyRulesSchema.parse({ ...DEFAULT_ECONOMY_RULES, catalogThemes: undefined }).catalogThemes, []);
  const ok = EconomyRulesSchema.parse({ ...DEFAULT_ECONOMY_RULES, catalogThemes: [CAT] });
  assert.equal(ok.catalogThemes[0]!.enabled, true);
  assert.equal(EconomyRulesSchema.safeParse({ ...DEFAULT_ECONOMY_RULES, catalogThemes: [{ ...CAT, id: 'ice' }] }).success, false);
  assert.equal(EconomyRulesSchema.safeParse({ ...DEFAULT_ECONOMY_RULES, catalogThemes: [CAT, CAT] }).success, false);
  assert.equal(EconomyRulesSchema.safeParse({ ...DEFAULT_ECONOMY_RULES, catalogThemes: [{ ...CAT, table: { ...CAT.table, particles: 'lasers' } }] }).success, false);
});

test('teme iz kataloga: themeDef, isThemeKey, themeKeys i themePrice znaju ugrađene i katalog; isključena tema ne važi', () => {
  const cat = EconomyRulesSchema.parse({ ...DEFAULT_ECONOMY_RULES, catalogThemes: [CAT, { ...CAT, id: 'hidden', enabled: false }] }).catalogThemes;
  setThemeCatalog(cat);
  try {
    assert.equal(themeDef('meadow')?.name.bs, 'Livada');
    assert.equal(themeDef('meadow')?.cardSkin, 'meadow');
    assert.equal(themeDef('meadow')?.free, false);
    assert.equal(themeDef('ice')?.id, 'ice');
    assert.equal(themeDef('hidden'), null);
    assert.equal(isThemeKey('meadow'), true);
    assert.equal(isThemeKey('nope'), false);
    assert.deepEqual(themeKeys().slice(-1), ['meadow']);
    assert.equal(themePrice(DEFAULT_ECONOMY_RULES.themes, 'meadow'), 3000);
    assert.equal(themePrice(DEFAULT_ECONOMY_RULES.themes, 'ice'), DEFAULT_ECONOMY_RULES.themes.ice);
    assert.equal(themePrice(DEFAULT_ECONOMY_RULES.themes, 'nope'), 0);
  } finally {
    setThemeCatalog([]);
  }
  assert.equal(themeDef('meadow'), null);
});
