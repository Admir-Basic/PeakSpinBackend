import { z } from 'zod';
import { THEME_KEY_RE } from './cosmetics';
import { DifficultySchema, withFreeCellDifficulty, withSpiderDifficulty, withSpinYambMode, type SpinYambPlayMode } from './difficulty';
import { BLOCKFIT_DEFAULT_RULES, type BlockFitRules } from './blockfit';
import { HEXA_DEFAULT_RULES, type HexaRules } from './hexa';
import type { BlocksRules } from './blocks';
import type { FreeCellRules } from './freecell';
import type { KockiceRules } from './kockice';
import { LUDO_DEFAULT_RULES, withLudoPowers, type LudoRules } from './ludo';
import type { FiveRules } from './five';
import { TICTAC_MODES, withTictacMode, type TictacMode, type TictacRules } from './tictac';
import type { PeaksRules } from './peaks';
import type { SpiderRules } from './spider';
import type { SpinYambRules } from './spinyamb';

/**
 * Postavke sobe (LAN i privatna online soba): vlasnik ih bira u lobiju, svi u sobi ih vide.
 * Mijenjaju pravila utrke (`applyRoomSettings`) i to da li svi igraju isto dijeljenje (isti seed)
 * ili svako svoje (seed po igraču, `playerSeed`). Javni brzi meč igra zadane postavke.
 *
 * `sub` je način ili težina igre: Peaks `tripeaks` | `golf` | `pyramid` | `mahjong`,
 * Spider i FreeCell `easy` | `medium` | `hard`, Spin Yamb `sprint` | `classic`, Kockice bez njega.
 */
/**
 * Prepreke u seriji partija (PLAN A13.2), redom od lakše ka težoj: serija ih uvodi tim redom,
 * prva partija je bez prepreka (ili sa najlakšom), zadnja ima sve izabrane.
 */
export const SERIES_OBSTACLES = ['wild', 'ice', 'gold', 'clock', 'keys', 'suitLock', 'group', 'bombs'] as const;
export type SeriesObstacle = (typeof SERIES_OBSTACLES)[number];

/**
 * Broj ključeva u seriji (Admir 2026-12-19): 1, 2 ili 3 = najviše toliko u zadnjoj partiji (prve partije sa ključem
 * imaju manje, od 1 naviše), `random` = svaka partija sa ključem slučajno od 1 do granice za tu partiju (najviše 3).
 * Bez polja = 2.
 */
export const SERIES_KEY_OPTIONS = [1, 2, 3, 'random'] as const;
export type SeriesKeys = (typeof SERIES_KEY_OPTIONS)[number];
export const SERIES_KEYS_DEFAULT: SeriesKeys = 2;

/**
 * Serija partija (PLAN A13.2; sve igre od 2026-12-15): više partija zaredom, bodovi se sabiraju.
 * Solitaire: sto raste (`seriesLayout`), Mahjong: raspored po veličini, FreeCell i Spider: `ramp` = težina raste,
 * ostale igre: novo dijeljenje u svakoj partiji.
 */
export const RoomSeriesSchema = z.object({
  /** broj partija (1 = obična utrka) */
  games: z.number().int().min(1).max(10),
  /** svaka sljedeća partija je kraća za ovoliko sekundi (nikad ispod 30 s) */
  timeStepSec: z.number().int().min(0).max(30),
  /** izabrane prepreke (prazno = samo karte) */
  obstacles: z.array(z.enum(SERIES_OBSTACLES)).max(SERIES_OBSTACLES.length),
  /** broj ključeva kad je prepreka `keys` izabrana (`SERIES_KEY_OPTIONS`; bez polja = 2) */
  keys: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal('random')]).optional(),
  /**
   * Kad se katanac pojavljuje (Admir 2026-12-22, takmičenje): prije partije `maybe` nikad, od nje slučajno,
   * a od partije `always` uvijek (partije se broje od 1). Bez polja = po rasporedu prepreka (od druge partije).
   */
  keyFrom: z.object({ maybe: z.number().int().min(1).max(10), always: z.number().int().min(1).max(10) }).optional(),
  /** FreeCell i Spider: svaka sljedeća partija teža (od izabrane težine do Teško u zadnjoj) */
  ramp: z.boolean().optional(),
});
export type RoomSeries = z.infer<typeof RoomSeriesSchema>;

export const RoomSettingsSchema = z.object({
  sub: z.string().min(1).max(16).optional(),
  /** true = svi isti raspored / spinove / kocke; false = svako svoje (isti oblik stola) */
  sameDeal: z.boolean(),
  /** trajanje partije, a u Spin Yambu trajanje runde (s) */
  timeSec: z.number().int().min(10).max(1800),
  /** prvi koji završi (očisti sto, riješi, dostigne cilj) zaustavlja partiju; Spin Yamb ga nema */
  firstEnds: z.boolean(),
  /** Spin Yamb: broj rundi */
  rounds: z.number().int().min(1).max(10).optional(),
  /** Spin Yamb: poslije svake runde ispada zadnji */
  elimination: z.boolean().optional(),
  /** Kockice: cilj (bodovi) */
  target: z.number().int().min(1000).max(100_000).optional(),
  /** Blokovi: dvoboj (obrisani redovi šalju protivnicima sive redove, PLAN A16.3) */
  versus: z.boolean().optional(),
  /**
   * Ko vidi sobu (PLAN A13.1): `code` = samo sa kodom ili QR-om (bez polja isto), `open` = na listi soba,
   * `locked` = na listi sa katancem, ulaz samo sa šifrom. Šifra nije u postavkama (ne ide drugim igračima).
   */
  visibility: z.enum(['code', 'open', 'locked']).optional(),
  /** serija partija (PLAN A13.2); bez polja = jedna partija */
  series: RoomSeriesSchema.optional(),
  /** tema domaćina za sve u sobi (PLAN A13.3): ključ teme (ugrađena ili iz kataloga); samo izgled */
  hostTheme: z.string().regex(THEME_KEY_RE).optional(),
  /**
   * zabavni mod (PLAN A13.5): ko završi partiju smeta ostalima (smajliji, drmanje, zvuk, mrlja). Samo crtež i zvuk,
   * nikad ne ulazi u stanje ni replay; samo privatna i LAN soba (`RoomHost` ga u javnom meču ignoriše).
   */
  fun: z.boolean().optional(),
  /** Ne ljuti se (PLAN A16.8): broj mjesta za stolom (2–4) */
  seats: z.number().int().min(2).max(4).optional(),
  /** Ne ljuti se: prazna mjesta popune botovi ove težine (bez polja = igraju samo ljudi) */
  bots: z.enum(['easy', 'medium', 'hard']).optional(),
  /** Ne ljuti se, Zabava (faza 4): "?" polja i pojačanja (bez polja = kako kažu pravila) */
  powers: z.boolean().optional(),
  /** Ne ljuti se: zamke na stazi, bomba i krevet (bez polja = kako kažu pravila; zadano uključeno) */
  traps: z.boolean().optional(),
  /**
   * takmičenje (2026-12-21): zaključane postavke `competitionSettings` (Solitaire: 10 rundi, samo katanac sa 1 ključem, svaka runda teža,
   * isti raspored za cijelu grupu); zbir rundi ide na rang listu. Bez polja = za zabavu, ne ide na listu.
   */
  ranked: z.boolean().optional(),
});
export type RoomSettings = z.infer<typeof RoomSettingsSchema>;
export type RoomVisibility = NonNullable<RoomSettings['visibility']>;

/** Šifra zaključane sobe (PLAN A13.1): 4–12 znakova, bez razmaka na krajevima. */
export const RoomPasswordSchema = z.string().trim().min(4).max(12);

export type RoomGame = 'peaks' | 'spinyamb' | 'freecell' | 'kockice' | 'spider' | 'blocks' | 'blockfit' | 'ludo' | 'hexa' | 'five' | 'tictac';

/** Ponuđene vrijednosti u lobiju (trenutna vrijednost se doda ako je nema, npr. admin je postavio drugačije). */
export const ROOM_TIME_OPTIONS: Record<RoomGame | 'mahjong', number[]> = {
  peaks: [60, 120, 180, 300, 480],
  mahjong: [180, 300, 360, 480, 600],
  freecell: [180, 300, 480, 600, 900],
  spider: [300, 480, 600, 900, 1200],
  kockice: [120, 180, 300, 480, 600],
  spinyamb: [20, 30, 40, 60, 90],
  blocks: [60, 120, 180, 300, 600],
  blockfit: [60, 120, 180, 300, 600],
  hexa: [60, 120, 180, 300, 600],
  /** Ne ljuti se: sat poteza (s) */
  ludo: [10, 15, 20, 30, 60],
  /** Pet u nizu: sat poteza (s) */
  five: [5, 10, 15, 20, 30],
  /** Iks-oks: sat poteza (s) */
  tictac: [5, 10, 15, 20, 30],
};
export const ROOM_ROUND_OPTIONS = [1, 3, 5, 7, 10];
/** serija (A13.2): broj partija i skraćivanje vremena po partiji */
export const ROOM_SERIES_OPTIONS = [1, 3, 5, 10];
export const ROOM_SERIES_STEP_OPTIONS = [0, 5, 10, 15];
/** najkraća partija u seriji (s) */
export const SERIES_MIN_TIME_SEC = 30;

/** Koliko partija ima serija (1 = obična utrka); sve igre (od 2026-12-15). */
export function seriesGames(_game: string, s: RoomSettings | undefined): number {
  if (!s?.series) return 1;
  return Math.max(1, Math.min(10, s.series.games));
}

/**
 * Mahjong u seriji: rasporedi od manjeg ka većem (broj pločica, pa id), partije ravnomjerno po listi;
 * prva partija najmanji, zadnja najveći. Isto na serveru i na LAN-u (lista rasporeda može biti različita).
 */
export function seriesMahjongLayout<L extends { id: string; tiles: readonly unknown[] }>(layouts: readonly L[], index: number, of: number): L {
  const sorted = [...layouts].sort((a, b) => a.tiles.length - b.tiles.length || a.id.localeCompare(b.id));
  const n = sorted.length;
  return sorted[of <= 1 ? 0 : Math.min(n - 1, Math.round((index * (n - 1)) / (of - 1)))]!;
}

/** Igre u kojima serija može rasti po težini (`series.ramp`). */
export const seriesRampGame = (game: string) => game === 'freecell' || game === 'spider';

const SERIES_DIFFS = ['easy', 'medium', 'hard'] as const;
/** Težina partije `index` od `of` kad raste: od izabrane do Teško u zadnjoj partiji (ravnomjerno). */
export function seriesDifficulty(sub: string | undefined, index: number, of: number): string | undefined {
  const start = SERIES_DIFFS.indexOf(sub as (typeof SERIES_DIFFS)[number]);
  if (start < 0 || of <= 1) return sub;
  return SERIES_DIFFS[Math.min(2, start + Math.round(((2 - start) * index) / (of - 1)))];
}

/**
 * Postavke za partiju `index` (od 0) u seriji: vrijeme kraće za `timeStepSec` po partiji, ne ispod 30 s (ni ispod polaznog);
 * FreeCell i Spider sa `ramp`: težina raste (`seriesDifficulty`). Spin Yamb vrijeme runde ne skraćuje.
 */
export function seriesGameSettings(s: RoomSettings, index: number, game?: string, of?: number): RoomSettings {
  let out = s;
  const step = game === 'spinyamb' ? 0 : (s.series?.timeStepSec ?? 0);
  if (step && index > 0) out = { ...out, timeSec: Math.max(Math.min(SERIES_MIN_TIME_SEC, s.timeSec), s.timeSec - step * index) };
  if (game && seriesRampGame(game) && s.series?.ramp && of) out = { ...out, sub: seriesDifficulty(s.sub, index, of) };
  return out;
}
export const ROOM_TARGET_OPTIONS = [3000, 5000, 7500, 10_000, 15_000];

const PEAKS_SUBS: readonly string[] = ['tripeaks', 'golf', 'pyramid', 'mahjong'];

/** Spin Yamb: po zadanom svako ima svoje spinove (zabavnije), ostale igre isto dijeljenje (fer utrka). */
export const defaultSameDeal = (game: RoomGame) => game !== 'spinyamb';

/** Postavke koje odgovaraju pravilima utrke (polazna tačka u lobiju). */
export function defaultRoomSettings(game: RoomGame, rules: unknown, sub?: string): RoomSettings {
  const base = { sameDeal: defaultSameDeal(game), ...(sub ? { sub } : {}) };
  switch (game) {
    case 'peaks': {
      const r = rules as PeaksRules;
      return { ...base, timeSec: sub === 'mahjong' ? r.mahjong.limitSec : r.time.limitSec, firstEnds: r.race.endMode === 'firstClear' };
    }
    case 'freecell': {
      const r = rules as FreeCellRules;
      return { ...base, timeSec: r.time.limitSec, firstEnds: r.race.endMode === 'firstSolve' };
    }
    case 'spider': {
      const r = rules as SpiderRules;
      return { ...base, timeSec: r.time.limitSec, firstEnds: r.race.endMode === 'firstSolve' };
    }
    case 'kockice': {
      const r = rules as KockiceRules;
      return { ...base, timeSec: r.time.limitSec, firstEnds: r.race.endMode === 'firstTarget', target: r.target.points };
    }
    case 'spinyamb': {
      const r = rules as SpinYambRules;
      return { ...base, timeSec: r.timer.roundSec, firstEnds: false, rounds: r.rounds.count, elimination: r.sync.elimination };
    }
    case 'blocks': {
      const r = rules as BlocksRules;
      return { ...base, timeSec: r.time.limitSec || 120, firstEnds: r.race.endMode === 'lastStanding', versus: r.versus.enabled };
    }
    case 'blockfit': {
      // Slagalica (PLAN A17): utrka traje do kraja sata; ko ostane bez mjesta čeka ostale sa svojim bodovima
      const r = rules as BlockFitRules;
      return { ...base, timeSec: r.time.limitSec || 180, firstEnds: false, versus: !!r.versus?.enabled };
    }
    case 'hexa': {
      // Saće (PLAN A18.2): kao Slagalica, utrka do kraja sata
      const r = rules as HexaRules;
      return { ...base, timeSec: r.time.limitSec || 180, firstEnds: false, versus: !!r.versus?.enabled };
    }
    case 'ludo': {
      // Ne ljuti se: vrijeme = sat poteza, "prvi završi" = prvi koji dovede sve figure pobjeđuje; 4 mjesta, prazna popune botovi
      const r = rules as LudoRules;
      return { ...base, timeSec: r.turn.timeSec || 15, firstEnds: r.end.mode === 'firstFinish', seats: 4, bots: 'medium', powers: !!r.powers?.enabled, traps: r.traps?.enabled ?? true };
    }
    case 'five': {
      // Pet u nizu (PLAN A18.3): vrijeme = sat poteza; dva mjesta, prazno mjesto popuni bot
      const r = rules as FiveRules;
      return { ...base, timeSec: r.turn.timeSec || 10, firstEnds: true, seats: 2, bots: 'medium' };
    }
    case 'tictac': {
      // Iks-oks (PLAN A18.4): vrijeme = sat poteza, način = sub; dva mjesta, prazno popuni bot
      const r = rules as TictacRules;
      return { ...base, sub: sub ?? r.mode, timeSec: r.turn.timeSec || 15, firstEnds: true, seats: 2, bots: 'medium' };
    }
  }
}

/** Povećanje cilja po rundi za `n` rundi: skrati listu ili je nastavi istim korakom kao zadnje dvije runde. */
export function stretchGoals(list: readonly number[], n: number): number[] {
  if (list.length >= n) return list.slice(0, n);
  const out = list.length ? [...list] : [0];
  const step = out.length >= 2 ? out[out.length - 1]! - out[out.length - 2]! : 20;
  while (out.length < n) out.push(Math.min(10_000, out[out.length - 1]! + Math.max(0, step)));
  return out;
}

const clampTime = (sec: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(sec)));

/**
 * Pravila utrke sa postavkama sobe. Mijenja samo ono što postavke nose (vrijeme, kraj, težina, način,
 * runde, cilj); sve ostalo ostaje kako je admin objavio. Vrijednosti se drže u granicama šeme.
 */
export function applyRoomSettings<R>(game: RoomGame, rules: R, s: RoomSettings): R {
  switch (game) {
    case 'peaks': {
      const r = rules as unknown as PeaksRules;
      const endMode = s.firstEnds ? 'firstClear' : 'timer';
      const out: PeaksRules =
        s.sub === 'mahjong'
          ? { ...r, mahjong: { ...r.mahjong, limitSec: clampTime(s.timeSec, 30, 1800) }, race: { ...r.race, endMode } }
          : { ...r, time: { ...r.time, limitSec: clampTime(s.timeSec, 10, 1800) }, race: { ...r.race, endMode } };
      return out as unknown as R;
    }
    case 'freecell': {
      let r = rules as unknown as FreeCellRules;
      const d = DifficultySchema.safeParse(s.sub);
      if (d.success) r = withFreeCellDifficulty(r, d.data);
      return { ...r, time: { ...r.time, limitSec: clampTime(s.timeSec, 30, 1800) }, race: { ...r.race, endMode: s.firstEnds ? 'firstSolve' : 'timer' } } as unknown as R;
    }
    case 'spider': {
      let r = rules as unknown as SpiderRules;
      const d = DifficultySchema.safeParse(s.sub);
      if (d.success) r = withSpiderDifficulty(r, d.data);
      return { ...r, time: { ...r.time, limitSec: clampTime(s.timeSec, 60, 1800) }, race: { ...r.race, endMode: s.firstEnds ? 'firstSolve' : 'timer' } } as unknown as R;
    }
    case 'kockice': {
      const r = rules as unknown as KockiceRules;
      return {
        ...r,
        time: { ...r.time, limitSec: clampTime(s.timeSec, 30, 1800) },
        target: { ...r.target, points: s.target ?? r.target.points },
        race: { ...r.race, endMode: s.firstEnds ? 'firstTarget' : 'timer' },
      } as unknown as R;
    }
    case 'spinyamb': {
      let r = rules as unknown as SpinYambRules;
      if (s.sub === 'sprint' || s.sub === 'classic') r = withSpinYambMode(r, s.sub as SpinYambPlayMode);
      const n = s.rounds ?? r.rounds.count;
      return {
        ...r,
        timer: { ...r.timer, roundSec: clampTime(s.timeSec, 10, 600) },
        rounds: { ...r.rounds, count: n, goalIncreasePercent: stretchGoals(r.rounds.goalIncreasePercent, n) },
        sync: { ...r.sync, elimination: s.elimination ?? r.sync.elimination },
      } as unknown as R;
    }
    case 'blocks': {
      const r = rules as unknown as BlocksRules;
      return {
        ...r,
        time: { ...r.time, limitSec: clampTime(s.timeSec, 30, 1800) },
        versus: { ...r.versus, enabled: s.versus ?? r.versus.enabled },
        race: { ...r.race, endMode: s.firstEnds ? 'lastStanding' : 'timer' },
      } as unknown as R;
    }
    case 'blockfit': {
      const r = rules as unknown as BlockFitRules;
      const versus = r.versus ?? BLOCKFIT_DEFAULT_RULES.versus;
      return { ...r, time: { ...r.time, limitSec: clampTime(s.timeSec, 30, 1800) }, versus: { ...versus, enabled: s.versus ?? versus.enabled } } as unknown as R;
    }
    case 'hexa': {
      const r = rules as unknown as HexaRules;
      const versus = r.versus ?? HEXA_DEFAULT_RULES.versus;
      return { ...r, time: { ...r.time, limitSec: clampTime(s.timeSec, 30, 1800) }, versus: { ...versus, enabled: s.versus ?? versus.enabled } } as unknown as R;
    }
    case 'ludo': {
      const r = rules as unknown as LudoRules;
      const merged = { ...LUDO_DEFAULT_RULES.powers, ...r.powers, ...(s.powers !== undefined ? { enabled: s.powers } : {}) };
      // Zabava u sobi: i kartice bomba i krevet (v6), i kad su pravila iz baze snimljena sa starom listom
      const powers = merged.enabled ? withLudoPowers({ ...r, powers: merged }).powers : merged;
      const traps = { ...LUDO_DEFAULT_RULES.traps, ...r.traps, ...(s.traps !== undefined ? { enabled: s.traps } : {}) };
      return { ...r, turn: { ...r.turn, timeSec: clampTime(s.timeSec, 5, 120) }, end: { ...r.end, mode: s.firstEnds ? 'firstFinish' : 'ranking' }, powers, traps } as unknown as R;
    }
    case 'five': {
      const r = rules as unknown as FiveRules;
      return { ...r, turn: { ...r.turn, timeSec: clampTime(s.timeSec, 5, 120) } } as unknown as R;
    }
    case 'tictac': {
      let r = rules as unknown as TictacRules;
      if (TICTAC_MODES.includes(s.sub as TictacMode)) r = withTictacMode(r, s.sub as TictacMode);
      return { ...r, turn: { ...r.turn, timeSec: clampTime(s.timeSec, 5, 120) } } as unknown as R;
    }
  }
}

/** Seed jednog igrača: isto dijeljenje = seed meča, inače seed meča + id igrača (deterministično, replay ga ponovi). */
export const playerSeed = (seed: string, playerId: string, sameDeal: boolean | undefined) => (sameDeal === false ? `${seed}~${playerId}` : seed);

/** Da li je `sub` poznat način ili težina za igru (server ne vjeruje klijentu). */
export function validRoomSub(game: RoomGame, sub: string | undefined): boolean {
  if (sub === undefined) return game === 'kockice' || game === 'blocks' || game === 'blockfit' || game === 'ludo' || game === 'hexa' || game === 'five';
  if (game === 'tictac') return TICTAC_MODES.includes(sub as TictacMode);
  if (game === 'peaks') return PEAKS_SUBS.includes(sub);
  if (game === 'freecell' || game === 'spider') return DifficultySchema.safeParse(sub).success;
  if (game === 'spinyamb') return sub === 'sprint' || sub === 'classic';
  return false;
}

// ─────────────────────────── takmičenje (Admir 2026-12-21) ───────────────────────────

/**
 * Takmičenje u Solitaireu: 10 rundi, prva runda 90 s, svaka sljedeća 5 s kraća (ukupno oko 11 min). Jedina prepreka je
 * katanac sa jednim ključem (Admir 2026-12-22): runde 1–2 bez njega, 3–6 slučajno, od 7. uvijek.
 */
export const COMPETITION = { games: 10, obstacles: ['keys'], keys: 1, keyFrom: { maybe: 3, always: 7 }, timeSec: 90, timeStepSec: 5 } as const;
export const COMPETITION_SUBS = ['tripeaks', 'golf', 'pyramid'] as const;
export type CompetitionSub = (typeof COMPETITION_SUBS)[number];

/** Igre čija rang lista prima samo takmičenje od 10 rundi (Solitaire bez Mahjonga). */
export const isCompetitionGame = (game: string, sub: string | undefined): sub is CompetitionSub => game === 'peaks' && (COMPETITION_SUBS as readonly string[]).includes(sub ?? '');

/** Postavke takmičenja; `ranked: false` = iste polazne postavke za zabavu (igrač ih može mijenjati). */
export function competitionSettings(sub: CompetitionSub, ranked = true): RoomSettings {
  return {
    sub,
    sameDeal: true,
    timeSec: COMPETITION.timeSec,
    firstEnds: false,
    series: { games: COMPETITION.games, timeStepSec: COMPETITION.timeStepSec, obstacles: [...COMPETITION.obstacles], keys: COMPETITION.keys, keyFrom: { ...COMPETITION.keyFrom } },
    ...(ranked ? { ranked: true } : {}),
  };
}

/** Takmičenje: sve što utiče na igru vraća se na zadano (domaćin bira samo način, vidljivost sobe i temu). */
export function lockCompetition(game: string, s: RoomSettings): RoomSettings {
  if (!s.ranked) return s;
  if (!isCompetitionGame(game, s.sub)) {
    const { ranked: _drop, ...rest } = s;
    return rest;
  }
  return { ...competitionSettings(s.sub), ...(s.visibility ? { visibility: s.visibility } : {}), ...(s.hostTheme ? { hostTheme: s.hostTheme } : {}) };
}

/** Polazne postavke nove sobe: Solitaire kreće kao takmičenje, ostale igre kako kažu pravila utrke. */
export const startRoomSettings = (game: RoomGame, rules: unknown, sub?: string): RoomSettings => (isCompetitionGame(game, sub) ? competitionSettings(sub) : defaultRoomSettings(game, rules, sub));

/** Seed runde `index` (od 0) u seriji sa kartom: izvodi se iz seeda karte, pa ga server ponovi. */
export const seriesSeed = (seed: string, index: number) => (index === 0 ? seed : `${seed}~${index}`);
