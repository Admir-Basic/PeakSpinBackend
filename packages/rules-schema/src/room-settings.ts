import { z } from 'zod';
import { DifficultySchema, withFreeCellDifficulty, withSpiderDifficulty, withSpinYambMode, type SpinYambPlayMode } from './difficulty';
import type { FreeCellRules } from './freecell';
import type { KockiceRules } from './kockice';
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
});
export type RoomSettings = z.infer<typeof RoomSettingsSchema>;

type RoomGame = 'peaks' | 'spinyamb' | 'freecell' | 'kockice' | 'spider';

/** Ponuđene vrijednosti u lobiju (trenutna vrijednost se doda ako je nema, npr. admin je postavio drugačije). */
export const ROOM_TIME_OPTIONS: Record<RoomGame | 'mahjong', number[]> = {
  peaks: [60, 120, 180, 300, 480],
  mahjong: [180, 300, 360, 480, 600],
  freecell: [180, 300, 480, 600, 900],
  spider: [300, 480, 600, 900, 1200],
  kockice: [120, 180, 300, 480, 600],
  spinyamb: [20, 30, 40, 60, 90],
};
export const ROOM_ROUND_OPTIONS = [1, 3, 5, 7, 10];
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
  }
}

/** Seed jednog igrača: isto dijeljenje = seed meča, inače seed meča + id igrača (deterministično, replay ga ponovi). */
export const playerSeed = (seed: string, playerId: string, sameDeal: boolean | undefined) => (sameDeal === false ? `${seed}~${playerId}` : seed);

/** Da li je `sub` poznat način ili težina za igru (server ne vjeruje klijentu). */
export function validRoomSub(game: RoomGame, sub: string | undefined): boolean {
  if (sub === undefined) return game === 'kockice';
  if (game === 'peaks') return PEAKS_SUBS.includes(sub);
  if (game === 'freecell' || game === 'spider') return DifficultySchema.safeParse(sub).success;
  if (game === 'spinyamb') return sub === 'sprint' || sub === 'classic';
  return false;
}
