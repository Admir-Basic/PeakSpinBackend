import { z } from 'zod';
import { m, type LocalizedText } from './meta';

/**
 * Izgled igre (PLAN A12): tema = dizajn karata (i pločica) + sto. Samo kozmetika: ne mijenja pravila,
 * pa važi svuda (i rangirano). Katalog je ovdje da ga dijele aplikacija, server (kupovina) i dashboard.
 */
export const THEME_IDS = ['classic', 'picture', 'ice', 'forge', 'spring', 'sailor', 'forest', 'gold', 'clock', 'storm', 'desert', 'fire', 'festival', 'royal', 'autumn', 'night', 'neon'] as const;
export type ThemeId = (typeof THEME_IDS)[number];

/**
 * Čestice na stolu (PLAN A12.6): snijeg, varnice, latice, mjehurići, krijesnice, zlatni odsjaji, zupčanici, kiša (i munja),
 * pijesak, žar, konfete, svjetlucanje, lišće, zvijezde. Crta ih aplikacija, pa nova vrsta traži novu verziju aplikacije.
 */
export const THEME_PARTICLES = ['snow', 'sparks', 'petals', 'bubbles', 'fireflies', 'glints', 'gears', 'rain', 'sand', 'embers', 'confetti', 'twinkle', 'leaves', 'stars'] as const;
export type ThemeParticles = (typeof THEME_PARTICLES)[number];

/** kocke u Kockicama (PLAN A12.6): tijelo, obrub, tačkice, tačkice na 1 i 4, tijelo izdvojene kocke */
export interface ThemeDice {
  body: string;
  edge: string;
  pip: string;
  pipRed: string;
  sel: string;
}
/** rolna u Spin Yambu: pozadina i okvir */
export interface ThemeReel {
  bg: string;
  border: string;
}

/** Mahjong pločica: tijelo (debljina), lice i obrub lica */
export interface ThemeTile {
  body: string;
  face: string;
  edge: string;
}

export interface ThemeDef {
  /** ugrađena tema (`ThemeId`) ili tema iz kataloga sa servera (`economy.catalogThemes`) */
  id: string;
  name: LocalizedText;
  /** dizajn karata i pločica iz `pnpm gen:cards` (isti id kao `CardSkin` u aplikaciji, ili folder slika na serveru) */
  cardSkin: string;
  /** sto u partiji: gradijent, svjetlo i čestice (null = bez) */
  table: { top: string; bottom: string; glow: string; particles: ThemeParticles | null };
  dice: ThemeDice;
  reel: ThemeReel;
  /** besplatna (osnovna) tema; ostale se kupuju ili osvajaju (faza 3) */
  free: boolean;
  /** boje Mahjong pločice (tema iz kataloga; ugrađene ih imaju u aplikaciji, `TILE_COLORS`) */
  tile?: ThemeTile;
  /** verzija slika na serveru (tema iz kataloga: iz `manifest.json` koji piše `pnpm gen:cards`) */
  version?: string;
}

export const THEMES: Record<ThemeId, ThemeDef> = {
  classic: {
    id: 'classic',
    name: { bs: 'PeakSpin', en: 'PeakSpin' },
    cardSkin: 'classic',
    // osnovna tema zadržava boju stola svake igre (zeleni Peaks, plavi FreeCell ...)
    table: { top: '', bottom: '', glow: '', particles: null },
    dice: { body: '#fbf7ee', edge: '#d9cdb4', pip: '#1b1b1b', pipRed: '#d32f2f', sel: '#fff6d6' },
    reel: { bg: '#1d1d1d', border: '#1d1d1d' },
    free: true,
  },
  // PLAN A15.6 (2026-12-12): osnovne karte su jednostavne (velik rang u sredini), a dosadašnje sa likovima J/Q/K su kupovna tema
  picture: {
    id: 'picture',
    name: { bs: 'Slikovita', en: 'Picture' },
    cardSkin: 'picture',
    // kao osnovna: sto zadržava boju svake igre, mijenjaju se samo karte
    table: { top: '', bottom: '', glow: '', particles: null },
    dice: { body: '#fbf7ee', edge: '#d9cdb4', pip: '#1b1b1b', pipRed: '#d32f2f', sel: '#fff6d6' },
    reel: { bg: '#1d1d1d', border: '#1d1d1d' },
    free: false,
  },
  ice: {
    id: 'ice',
    name: { bs: 'Ledena', en: 'Frost' },
    cardSkin: 'ice',
    table: { top: '#1d5a8f', bottom: '#061424', glow: '#9fd8ff55', particles: 'snow' },
    dice: { body: '#eef7ff', edge: '#8fb8dc', pip: '#163454', pipRed: '#c8283c', sel: '#ffffff' },
    reel: { bg: '#0f2a44', border: '#6cc0f0' },
    free: false,
  },
  // PLAN A12.6, talas 1 (Admir odobrio 2026-12-02)
  forge: {
    id: 'forge',
    name: { bs: 'Kovačnica', en: 'Forge' },
    cardSkin: 'forge',
    table: { top: '#5a3424', bottom: '#140c08', glow: '#ff8a3d44', particles: 'sparks' },
    dice: { body: '#3a3d42', edge: '#d9822b', pip: '#f3e3c8', pipRed: '#ff8a3d', sel: '#4b4f56' },
    reel: { bg: '#24170f', border: '#b8692a' },
    free: false,
  },
  spring: {
    id: 'spring',
    name: { bs: 'Proljetna', en: 'Spring' },
    cardSkin: 'spring',
    table: { top: '#5fae6e', bottom: '#1d4a2c', glow: '#ffd6e255', particles: 'petals' },
    dice: { body: '#fffaf2', edge: '#f3c3d1', pip: '#2f4a5c', pipRed: '#d94f6c', sel: '#fff0f4' },
    reel: { bg: '#2f6e57', border: '#f7c6d4' },
    free: false,
  },
  sailor: {
    id: 'sailor',
    name: { bs: 'Mornarska', en: 'Sailor' },
    cardSkin: 'sailor',
    table: { top: '#1d5f8f', bottom: '#06192e', glow: '#7fd3ff44', particles: 'bubbles' },
    dice: { body: '#ffffff', edge: '#16325c', pip: '#16325c', pipRed: '#c62f3a', sel: '#eaf2fb' },
    reel: { bg: '#0e2a52', border: '#e8b64a' },
    free: false,
  },
  forest: {
    id: 'forest',
    name: { bs: 'Šumska', en: 'Forest' },
    cardSkin: 'forest',
    table: { top: '#2f5a33', bottom: '#0b1a0e', glow: '#c5e86c33', particles: 'fireflies' },
    dice: { body: '#c9a26b', edge: '#6b4423', pip: '#2d1c0e', pipRed: '#b23a2e', sel: '#d8b47e' },
    reel: { bg: '#183020', border: '#9ccc65' },
    free: false,
  },
  // PLAN A12.6, talas 2 (Admir odobrio 2026-12-02); slike se preuzimaju sa servera
  gold: {
    id: 'gold',
    name: { bs: 'Zlatna', en: 'Golden' },
    cardSkin: 'gold',
    table: { top: '#1f5e45', bottom: '#071a12', glow: '#f2c94c44', particles: 'glints' },
    dice: { body: '#f2cf63', edge: '#a8801f', pip: '#183a2c', pipRed: '#9e1b2a', sel: '#ffe08a' },
    reel: { bg: '#0c2a20', border: '#d9a62e' },
    free: false,
  },
  clock: {
    id: 'clock',
    name: { bs: 'Sahat-kula', en: 'Clock Tower' },
    cardSkin: 'clock',
    table: { top: '#5a4632', bottom: '#140e09', glow: '#e0b85a40', particles: 'gears' },
    dice: { body: '#ece0bf', edge: '#9a7a3a', pip: '#2a2622', pipRed: '#a8322d', sel: '#f6eccf' },
    reel: { bg: '#2a1f15', border: '#c9a24a' },
    free: false,
  },
  storm: {
    id: 'storm',
    name: { bs: 'Olujna', en: 'Storm' },
    cardSkin: 'storm',
    table: { top: '#3e4f66', bottom: '#0b121c', glow: '#9fb8d833', particles: 'rain' },
    dice: { body: '#dfe6ee', edge: '#5f7287', pip: '#24344a', pipRed: '#b8323e', sel: '#f2f6fa' },
    reel: { bg: '#1a2534', border: '#9fb8d8' },
    free: false,
  },
  desert: {
    id: 'desert',
    name: { bs: 'Pustinja', en: 'Desert' },
    cardSkin: 'desert',
    table: { top: '#c98f4a', bottom: '#5a3214', glow: '#ffe0a055', particles: 'sand' },
    dice: { body: '#f3e2c0', edge: '#c08a4a', pip: '#1f4e5a', pipRed: '#1fa898', sel: '#fbefd6' },
    reel: { bg: '#5e3816', border: '#40c9b8' },
    free: false,
  },
  // PLAN A12.6, talas 3 (Admir odobrio 2026-12-02): sve se preuzimaju sa servera
  fire: {
    id: 'fire',
    name: { bs: 'Vatrena', en: 'Fire' },
    cardSkin: 'fire',
    table: { top: '#5a1f12', bottom: '#160604', glow: '#ff7a2a44', particles: 'embers' },
    dice: { body: '#2a1410', edge: '#ff7a2a', pip: '#ffd9a8', pipRed: '#ff5a2a', sel: '#40201a' },
    reel: { bg: '#2a0e08', border: '#ff7a2a' },
    free: false,
  },
  festival: {
    id: 'festival',
    name: { bs: 'Festival', en: 'Festival' },
    cardSkin: 'festival',
    table: { top: '#4b2a8a', bottom: '#140a30', glow: '#ff6fb540', particles: 'confetti' },
    dice: { body: '#ffffff', edge: '#7b3fc4', pip: '#3b2a7a', pipRed: '#e0306a', sel: '#fff0f8' },
    reel: { bg: '#2a1660', border: '#ffc23a' },
    free: false,
  },
  royal: {
    id: 'royal',
    name: { bs: 'Kraljevska', en: 'Royal' },
    cardSkin: 'royal',
    table: { top: '#8a1c2c', bottom: '#2a060c', glow: '#ffd27a40', particles: 'twinkle' },
    dice: { body: '#fffaf2', edge: '#e0b23c', pip: '#3a1f5c', pipRed: '#b0203a', sel: '#f6ecff' },
    reel: { bg: '#2a1040', border: '#e0b23c' },
    free: false,
  },
  autumn: {
    id: 'autumn',
    name: { bs: 'Jesenja', en: 'Autumn' },
    cardSkin: 'autumn',
    table: { top: '#6a4024', bottom: '#1e1008', glow: '#ffa64d38', particles: 'leaves' },
    dice: { body: '#f6e6cc', edge: '#a8642a', pip: '#4a3220', pipRed: '#c2451e', sel: '#fff1dc' },
    reel: { bg: '#3a1f0f', border: '#e8a23a' },
    free: false,
  },
  // Noćna se osvaja završenom kampanjom bilo koje igre (nagrada zadnjeg poglavlja), ili kupuje
  night: {
    id: 'night',
    name: { bs: 'Noćna', en: 'Night' },
    cardSkin: 'night',
    table: { top: '#16224a', bottom: '#03050f', glow: '#5fe0b833', particles: 'stars' },
    dice: { body: '#1c2a5a', edge: '#f5d76e', pip: '#f6f7ff', pipRed: '#ff7a90', sel: '#2c3c7a' },
    reel: { bg: '#0c1434', border: '#7fd8ff' },
    free: false,
  },
  // Neon (Admir, 2026-12-14): tamne karte sa svijetlećim rangom, ljubičasti sto sa ružičastim i tirkiznim svjetlom
  neon: {
    id: 'neon',
    name: { bs: 'Neon', en: 'Neon' },
    cardSkin: 'neon',
    table: { top: '#3a0f7a', bottom: '#08021c', glow: '#ff3ea566', particles: 'twinkle' },
    dice: { body: '#160a34', edge: '#ff3ea5', pip: '#35e7ff', pipRed: '#ff3ea5', sel: '#2c1660' },
    reel: { bg: '#0d0626', border: '#ff3ea5' },
    free: false,
  },
};

export const isThemeId = (x: unknown): x is ThemeId => typeof x === 'string' && (THEME_IDS as readonly string[]).includes(x);

// ─────────────────────────── teme iz kataloga (bez nove verzije aplikacije) ───────────────────────────

const hex = (bs: string, en: string) =>
  z
    .string()
    .regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/)
    .meta(m(bs, en));

/** id teme: ugrađena ili iz kataloga (isto kao folder slika na serveru) */
export const THEME_KEY_RE = /^[a-z][a-z0-9-]{1,31}$/;
/** polje sa temom (poglavlje, nagrada): dashboard nudi ugrađene teme i teme iz kataloga (`themeKey`) */
export const themeKeySchema = (bs: string, en: string, extra: Parameters<typeof m>[2] = {}) =>
  z
    .string()
    .regex(THEME_KEY_RE)
    .meta({ ...m(bs, en, extra), themeKey: true });

/**
 * Tema iz kataloga (PLAN A12, "teme sa servera"): nova tema bez nove verzije aplikacije. Slike pravi `pnpm gen:cards`
 * u `public/themes/<id>/` na serveru (sa `manifest.json`), a ovdje su ime, boje, čestice (postojeće vrste) i cijena.
 * Uređuje se u dashboardu (Nagrade → Energija i prodavnica → Teme iz kataloga). Kupuje se za coinse.
 */
export const CatalogThemeSchema = z
  .object({
    id: z
      .string()
      .regex(THEME_KEY_RE)
      .meta(m('Id (folder slika na serveru)', 'Id (image folder on the server)', { helpBs: 'Mala slova, brojevi i crtica; ne smije biti id ugrađene teme.', helpEn: 'Lowercase letters, digits and dashes; must not be a built-in theme id.' })),
    enabled: z.boolean().default(true).meta(m('Uključena', 'Enabled')),
    name: z
      .object({ bs: z.string().min(1).max(30).meta(m('Ime (bs)', 'Name (bs)')), en: z.string().min(1).max(30).meta(m('Ime (en)', 'Name (en)')) })
      .meta(m('Ime', 'Name')),
    price: z.number().int().min(0).max(100_000).default(4000).meta(m('Cijena (coinsi, 0 = ne prodaje se)', 'Price (coins, 0 = not for sale)')),
    table: z
      .object({
        top: hex('Sto: gore', 'Table: top'),
        bottom: hex('Sto: dolje', 'Table: bottom'),
        glow: hex('Sto: svjetlo (može sa providnošću, #rrggbbaa)', 'Table: glow (may have alpha, #rrggbbaa)'),
        particles: z.enum([...THEME_PARTICLES, 'none']).default('none').meta(m('Čestice na stolu (postojeće vrste)', 'Table particles (existing kinds)')),
      })
      .meta(m('Sto', 'Table')),
    dice: z
      .object({ body: hex('Tijelo', 'Body'), edge: hex('Obrub', 'Edge'), pip: hex('Tačkice', 'Pips'), pipRed: hex('Tačkice 1 i 4', 'Pips on 1 and 4'), sel: hex('Izdvojena kocka', 'Held die') })
      .meta(m('Kocke (Kockice)', 'Dice (Kockice)')),
    reel: z.object({ bg: hex('Pozadina', 'Background'), border: hex('Okvir', 'Border') }).meta(m('Rolne (Pickup)', 'Reels (Pickup)')),
    tile: z.object({ body: hex('Tijelo', 'Body'), face: hex('Lice', 'Face'), edge: hex('Obrub lica', 'Face edge') }).meta(m('Mahjong pločica', 'Mahjong tile')),
    /** verzija slika: server je upiše iz `public/themes/<id>/manifest.json` kad šalje sadržaj */
    version: z.string().max(40).optional().meta(m('Verzija slika (server je popuni sam)', 'Image version (filled in by the server)')),
  })
  .meta(m('Tema iz kataloga', 'Catalog theme'));
export type CatalogTheme = z.infer<typeof CatalogThemeSchema>;

/** Katalog koji važi (aplikacija: iz sadržaja servera; server: iz pravila nagrada). Uključene, bez sudara sa ugrađenim. */
let catalog: readonly CatalogTheme[] = [];
export function setThemeCatalog(list: readonly CatalogTheme[] | undefined) {
  const seen = new Set<string>();
  catalog = (list ?? []).filter((t) => t.enabled && !isThemeId(t.id) && !seen.has(t.id) && !!seen.add(t.id));
}
export const themeCatalog = (): readonly CatalogTheme[] => catalog;

const fromCatalog = (t: CatalogTheme): ThemeDef => ({ id: t.id, name: t.name, cardSkin: t.id, table: { ...t.table, particles: t.table.particles === 'none' ? null : t.table.particles }, dice: t.dice, reel: t.reel, tile: t.tile, free: false, ...(t.version ? { version: t.version } : {}) });

/** Tema po id-u: ugrađena ili iz kataloga; null = nepoznata (npr. tema uklonjena iz kataloga). */
export function themeDef(id: string | null | undefined): ThemeDef | null {
  if (!id) return null;
  if (isThemeId(id)) return THEMES[id];
  const t = catalog.find((x) => x.id === id);
  return t ? fromCatalog(t) : null;
}

/** Poznata tema (ugrađena ili iz kataloga). */
export const isThemeKey = (x: unknown): x is string => typeof x === 'string' && themeDef(x) !== null;

/** Sve teme redom: ugrađene, pa katalog. */
export const themeKeys = (): string[] => [...THEME_IDS, ...catalog.map((t) => t.id)];

/** Cijena teme u coinsima (0 = ne prodaje se): ugrađena iz `economy.themes`, iz kataloga njena cijena. */
export function themePrice(prices: Partial<Record<string, number>> | undefined, id: string): number {
  if (isThemeId(id)) return prices?.[id] ?? 0;
  return catalog.find((x) => x.id === id)?.price ?? 0;
}
