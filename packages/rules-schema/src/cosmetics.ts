import type { LocalizedText } from './meta';

/**
 * Izgled igre (PLAN A12): tema = dizajn karata (i pločica) + sto. Samo kozmetika: ne mijenja pravila,
 * pa važi svuda (i rangirano). Katalog je ovdje da ga dijele aplikacija, server (kupovina) i dashboard.
 */
export const THEME_IDS = ['classic', 'ice', 'forge', 'spring', 'sailor', 'forest'] as const;
export type ThemeId = (typeof THEME_IDS)[number];

/** čestice na stolu (PLAN A12.6): snijeg, varnice, latice, mjehurići, krijesnice */
export type ThemeParticles = 'snow' | 'sparks' | 'petals' | 'bubbles' | 'fireflies';

export interface ThemeDef {
  id: ThemeId;
  name: LocalizedText;
  /** dizajn karata i pločica iz `pnpm gen:cards` (isti id kao `CardSkin` u aplikaciji) */
  cardSkin: ThemeId;
  /** sto u partiji: gradijent, svjetlo i čestice (null = bez) */
  table: { top: string; bottom: string; glow: string; particles: ThemeParticles | null };
  /** besplatna (osnovna) tema; ostale se kupuju ili osvajaju (faza 3) */
  free: boolean;
}

export const THEMES: Record<ThemeId, ThemeDef> = {
  classic: {
    id: 'classic',
    name: { bs: 'PeakSpin', en: 'PeakSpin' },
    cardSkin: 'classic',
    // osnovna tema zadržava boju stola svake igre (zeleni Peaks, plavi FreeCell ...)
    table: { top: '', bottom: '', glow: '', particles: null },
    free: true,
  },
  ice: {
    id: 'ice',
    name: { bs: 'Ledena', en: 'Frost' },
    cardSkin: 'ice',
    table: { top: '#1d5a8f', bottom: '#061424', glow: '#9fd8ff55', particles: 'snow' },
    free: false,
  },
  // PLAN A12.6, talas 1 (Admir odobrio 2026-12-02)
  forge: {
    id: 'forge',
    name: { bs: 'Kovačnica', en: 'Forge' },
    cardSkin: 'forge',
    table: { top: '#5a3424', bottom: '#140c08', glow: '#ff8a3d44', particles: 'sparks' },
    free: false,
  },
  spring: {
    id: 'spring',
    name: { bs: 'Proljetna', en: 'Spring' },
    cardSkin: 'spring',
    table: { top: '#5fae6e', bottom: '#1d4a2c', glow: '#ffd6e255', particles: 'petals' },
    free: false,
  },
  sailor: {
    id: 'sailor',
    name: { bs: 'Mornarska', en: 'Sailor' },
    cardSkin: 'sailor',
    table: { top: '#1d5f8f', bottom: '#06192e', glow: '#7fd3ff44', particles: 'bubbles' },
    free: false,
  },
  forest: {
    id: 'forest',
    name: { bs: 'Šumska', en: 'Forest' },
    cardSkin: 'forest',
    table: { top: '#2f5a33', bottom: '#0b1a0e', glow: '#c5e86c33', particles: 'fireflies' },
    free: false,
  },
};

export const isThemeId = (x: unknown): x is ThemeId => typeof x === 'string' && (THEME_IDS as readonly string[]).includes(x);
