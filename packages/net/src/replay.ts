import { verifyReplay, type Replay, type ReplayVerdict, type TimedAction } from '@peakspin/engine-core';
import { FreeCellEngine } from '@peakspin/engine-freecell';
import { BlocksEngine } from '@peakspin/engine-blocks';
import { KockiceEngine } from '@peakspin/engine-kockice';
import { SpiderEngine } from '@peakspin/engine-spider';
import { BlockFitEngine } from '@peakspin/engine-blockfit';
import { HexaEngine } from '@peakspin/engine-hexa';
import { LudoEngine } from '@peakspin/engine-ludo';
import { FiveEngine } from '@peakspin/engine-five';
import { TictacEngine } from '@peakspin/engine-tictac';
import { PeaksEngine } from '@peakspin/engine-peaks';
import { SpinYambEngine } from '@peakspin/engine-spinyamb';
import type { MatchSetup, WireAction } from '@peakspin/protocol';
import { hashString } from '@peakspin/rng';
import { playerSeed } from '@peakspin/rules-schema';

/** JSON sa sortiranim ključevima (isti objekat = isti tekst, bez obzira na redoslijed polja). */
export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`)
    .join(',')}}`;
}

/** Kratak hash pravila ili setupa (cyrb128 iz @peakspin/rng). Za otkrivanje izmjena, nije kriptografski. */
export const hashJson = (v: unknown): string => hashString(stableStringify(v));

export interface MatchInfo {
  matchId: string;
  seed: string;
  rulesVersion: number;
  ruleSetId?: string;
  match: MatchSetup;
}

export function buildReplay(info: MatchInfo, p: { playerId: string; actions: WireAction[]; claimedResult: unknown; seed?: string }): Replay<TimedAction, unknown> {
  const g = info.match.gameId;
  const engine = g === 'peaks' ? PeaksEngine : g === 'freecell' ? FreeCellEngine : g === 'kockice' ? KockiceEngine : g === 'spider' ? SpiderEngine : g === 'blocks' ? BlocksEngine : g === 'blockfit' ? BlockFitEngine : g === 'ludo' ? LudoEngine : g === 'five' ? FiveEngine : g === 'tictac' ? TictacEngine : g === 'hexa' ? HexaEngine : SpinYambEngine;
  return {
    gameId: info.match.gameId,
    engineVersion: engine.engineVersion,
    matchId: info.matchId,
    playerId: p.playerId,
    ruleSetId: info.ruleSetId ?? 'default',
    rulesVersion: info.rulesVersion,
    rulesHash: hashJson(info.match.rules),
    // postavka sobe "svako svoje dijeljenje": igrač ima svoj seed (seed meča + id igrača)
    // (seed se izvodi iz seeda meča, ne uzima se od klijenta)
    seed: p.seed !== undefined ? playerSeed(info.seed, p.playerId, false) : info.seed,
    setup: info.match.setup,
    setupHash: hashJson(info.match.setup),
    actions: p.actions,
    claimedResult: p.claimedResult,
  };
}

/** Akcije koje igrač pravi rukom (tick, nextRound, raceEnd šalje sat ili host). */
const HUMAN = new Set(['playTile', 'playPair', 'playPile', 'redeal', 'shuffle', 'draw', 'move', 'undo', 'useBooster', 'spin', 'toggleHold', 'pick', 'roll', 'bank', 'deal', 'rotate', 'softDrop', 'hardDrop', 'hold']);

export interface TimingReport {
  humanActions: number;
  /** najduži niz uzastopnih ljudskih akcija sa razmakom ispod minGapMs */
  fastestRun: number;
  suspicious: boolean;
}

/**
 * Provjera "ljudskog" tempa: niz od `runLimit` akcija zaredom brže od `minGapMs` je sumnjiv
 * (bot ili izmijenjen klijent). Ide u admin red "sumnjivo", ne odbija meč sama.
 */
export function timingReport(actions: readonly WireAction[], minGapMs = 80, runLimit = 5): TimingReport {
  const human = actions.filter((a) => HUMAN.has(a.type));
  let run = 0;
  let fastestRun = 0;
  for (let i = 1; i < human.length; i++) {
    if (human[i]!.at - human[i - 1]!.at < minGapMs) run += 1;
    else run = 0;
    fastestRun = Math.max(fastestRun, run);
  }
  return { humanActions: human.length, fastestRun, suspicious: fastestRun >= runLimit };
}

export type MatchVerdict = {
  playerId: string;
  verdict: ReplayVerdict<unknown> | { valid: false; reason: 'HASH_MISMATCH'; detail?: string };
  timing: TimingReport;
};

const same = (a: unknown, b: unknown) => stableStringify(a) === stableStringify(b);

/**
 * Ponovo odigra replay svakog igrača i uporedi rezultat (+ hash pravila/setupa i tempo).
 * Server ovo radi na kraju online meča i za LAN rezultate koji se pošalju naknadno.
 */
export function verifyMatch(info: MatchInfo, players: readonly { playerId: string; actions: WireAction[]; claimedResult: unknown; seed?: string }[], hashes?: { rulesHash: string; setupHash: string }): MatchVerdict[] {
  const rulesHash = hashJson(info.match.rules);
  const setupHash = hashJson(info.match.setup);
  return players.map((p) => {
    // blokovi: držano dugme (◀ ▶ ▼) ponavlja potez brže od 80 ms, pa se tempo mjeri samo na dodirima koji se ne ponavljaju
    // Ne ljuti se: zajednički replay sadrži i poteze botova i sata (tempo postavlja domaćin), pa se ne mjeri
    const timing = info.match.gameId === 'ludo' || info.match.gameId === 'five' || info.match.gameId === 'tictac' ? { humanActions: 0, fastestRun: 0, suspicious: false } : timingReport(info.match.gameId === 'blocks' ? p.actions.filter((a) => a.type === 'rotate' || a.type === 'hold' || a.type === 'hardDrop') : p.actions);
    if (hashes && (hashes.rulesHash !== rulesHash || hashes.setupHash !== setupHash)) {
      return { playerId: p.playerId, verdict: { valid: false, reason: 'HASH_MISMATCH' }, timing };
    }
    const replay = buildReplay(info, p);
    const verdict =
      info.match.gameId === 'peaks'
        ? verifyReplay(PeaksEngine as never, replay as never, info.match.rules, same)
        : info.match.gameId === 'freecell'
          ? verifyReplay(FreeCellEngine as never, replay as never, info.match.rules, same)
          : info.match.gameId === 'kockice'
            ? verifyReplay(KockiceEngine as never, replay as never, info.match.rules, same)
            : info.match.gameId === 'spider'
              ? verifyReplay(SpiderEngine as never, replay as never, info.match.rules, same)
              : info.match.gameId === 'blocks'
                ? verifyReplay(BlocksEngine as never, replay as never, info.match.rules, same)
                : info.match.gameId === 'blockfit'
                  ? verifyReplay(BlockFitEngine as never, replay as never, info.match.rules, same)
                  : info.match.gameId === 'ludo'
                    ? verifyReplay(LudoEngine as never, replay as never, info.match.rules, same)
                    : info.match.gameId === 'five'
                      ? verifyReplay(FiveEngine as never, replay as never, info.match.rules, same)
                    : info.match.gameId === 'tictac'
                      ? verifyReplay(TictacEngine as never, replay as never, info.match.rules, same)
                    : info.match.gameId === 'hexa'
                      ? verifyReplay(HexaEngine as never, replay as never, info.match.rules, same)
                      : verifyReplay(SpinYambEngine as never, replay as never, info.match.rules, same);
    return { playerId: p.playerId, verdict: verdict as ReplayVerdict<unknown>, timing };
  });
}
