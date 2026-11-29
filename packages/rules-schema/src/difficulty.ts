import { z } from 'zod';
import type { FreeCellRules } from './freecell';
import type { BoardId } from './peaks-layout';
import type { SpiderRules } from './spider';
import type { SpinYambRules } from './spinyamb';

/**
 * Težina brze igre (Spider i FreeCell): igrač je bira prije partije, svaka ima svoju rang listu i sezonu.
 * Mijenja samo jedno pravilo brze igre: Spider broj boja (1 / 2 / 4), FreeCell slobodne ćelije (5 / 4 / 3).
 * Izazov dana, turnir, utrka i kampanja igraju pravila kakva jesu.
 */
export const DIFFICULTIES = ['easy', 'medium', 'hard'] as const;
export const DifficultySchema = z.enum(DIFFICULTIES);
export type Difficulty = z.infer<typeof DifficultySchema>;

export const DIFFICULTY_GAMES = ['spider', 'freecell'] as const;
export type DifficultyGame = (typeof DIFFICULTY_GAMES)[number];

/** Rang lista po težini: srednja zadržava staro ime igre, pa stari rezultati ostaju na njoj. */
export const difficultyBoard = (game: DifficultyGame, d: Difficulty): BoardId => (d === 'medium' ? game : `${game}-${d}`);

export const SPIDER_DIFFICULTY_SUITS: Record<Difficulty, 1 | 2 | 4> = { easy: 1, medium: 2, hard: 4 };
/** 5 ćelija (ne 6), da red ćelija i kuća stane u širinu 8 kolona bez sitnijih karata */
export const FREECELL_DIFFICULTY_CELLS: Record<Difficulty, number> = { easy: 5, medium: 4, hard: 3 };

export const withSpiderDifficulty = (rules: SpiderRules, d: Difficulty): SpiderRules => ({ ...rules, deal: { ...rules.deal, suits: SPIDER_DIFFICULTY_SUITS[d] } });
export const withFreeCellDifficulty = (rules: FreeCellRules, d: Difficulty): FreeCellRules => ({ ...rules, deal: { ...rules.deal, cells: FREECELL_DIFFICULTY_CELLS[d] } });

/**
 * Način Spin Yamba u brzoj igri (igrač bira, pamti se):
 * - `sprint`: runda se završi čim se dostigne cilj, preostale sekunde daju bonus (brzina);
 * - `classic`: igra se do kraja vremena (ili dok ima kombinacija), cilj je minimum za uspješnu rundu (zbir).
 * Mijenja samo `rounds.goalEndsRound`. Izazov dana, utrka, turnir i kampanja igraju pravila kakva jesu.
 */
export const SPINYAMB_PLAY_MODES = ['sprint', 'classic'] as const;
export const SpinYambPlayModeSchema = z.enum(SPINYAMB_PLAY_MODES);
export type SpinYambPlayMode = z.infer<typeof SpinYambPlayModeSchema>;
export const withSpinYambMode = (rules: SpinYambRules, mode: SpinYambPlayMode): SpinYambRules => ({ ...rules, rounds: { ...rules.rounds, goalEndsRound: mode === 'sprint' } });
/** Rang lista po načinu: Sprint zadržava staro ime, pa stari rezultati ostaju na njoj. */
export const spinYambBoard = (mode: SpinYambPlayMode): BoardId => (mode === 'classic' ? 'spinyamb-classic' : 'spinyamb');
