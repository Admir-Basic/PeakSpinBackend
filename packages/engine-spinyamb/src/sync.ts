/**
 * Sinhronizovane runde (utrka, turnir): svi igraju istovremeno, runda počinje
 * u isto vrijeme za sve, između rundi je pauza sa tabelom.
 *
 * Svaki igrač ima svoj SpinYambState (isti seed, streamKey 'shared').
 * Server/host poziva ove čiste funkcije da odluči kad je runda gotova za sve,
 * kad kreće sljedeća i ko vodi. Zatim svima šalje `nextRound` sa istim `at`.
 */
import type { SpinYambRules } from '@peakspin/rules-schema';
import type { RacePlayer, RaceRanking, RoundStanding, SpinYambState } from './types';

/** Igrač je završio rundu `round` ako ima njen sažetak ili je igra za njega gotova. */
export function hasFinishedRound(state: SpinYambState, round: number): boolean {
  return state.rounds.length >= round || state.status === 'ended';
}

/**
 * Runda je gotova za sve kad su je završili svi.
 * Diskonektovanom igraču host šalje `tick` na isteku tajmera, pa i on završi rundu
 * sa onim što je skupio; ako se vrati prije sljedeće runde, nastavlja normalno.
 */
export function isRoundFinishedForAll(players: readonly RacePlayer[], round: number): boolean {
  return players.every((p) => hasFinishedRound(p.state, round));
}

/**
 * Kad počinje sljedeća runda (ms od starta meča).
 * - Svi spremni i startWhenAllReady: sad + odbrojavanje.
 * - Inače: kraj runde za sve + pauza + odbrojavanje.
 */
export function nextRoundStartAt(rules: SpinYambRules, input: { allFinishedAtMs: number; nowMs: number; players: readonly RacePlayer[] }): number {
  const { countdownSec, intermissionSec, startWhenAllReady } = rules.sync;
  const countdown = countdownSec * 1000;
  const connected = input.players.filter((p) => p.connected);
  if (startWhenAllReady && connected.length > 0 && connected.every((p) => p.ready)) return input.nowMs + countdown;
  return input.allFinishedAtMs + intermissionSec * 1000 + countdown;
}

function roundTotal(state: SpinYambState, round: number) {
  const r = state.rounds[round - 1];
  return { score: r ? r.score + r.timeBonus : 0, goalReached: r?.goalReached ?? false, durationMs: r?.durationMs ?? Infinity };
}

/** Mjesta: isti rezultat = isto mjesto (1, 1, 3 …). */
function places<T>(items: T[], key: (t: T) => number[]): number[] {
  const cmp = (a: number[], b: number[]) => {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return b[i]! - a[i]!;
    return 0;
  };
  return items.map((it) => 1 + items.filter((o) => cmp(key(o), key(it)) < 0).length);
}

/**
 * Tabela poretka poslije runde `round`.
 * Mjesto u rundi: bodovi runde (sa time bonusom), pa dostignut cilj, pa kraće trajanje.
 */
export function roundStandings(rules: SpinYambRules, players: readonly RacePlayer[], round: number): RoundStanding[] {
  const pts = rules.sync.placementPoints;
  const placementFor = (p: RacePlayer, r: number) => {
    const list = [...players];
    const pl = places(list, (x) => {
      const t = roundTotal(x.state, r);
      return [t.score, t.goalReached ? 1 : 0, -t.durationMs];
    });
    return pts[pl[list.indexOf(p)]! - 1] ?? 0;
  };

  const rows = players.map((p) => {
    const t = roundTotal(p.state, round);
    let totalPlacementPoints = 0;
    for (let r = 1; r <= round; r++) totalPlacementPoints += placementFor(p, r);
    return {
      playerId: p.playerId,
      roundScore: t.score,
      goalReached: t.goalReached,
      durationMs: t.durationMs,
      placementPoints: placementFor(p, round),
      totalScore: p.state.totalScore,
      totalPlacementPoints,
    };
  });
  const pl = places(rows, (x) => [x.roundScore, x.goalReached ? 1 : 0, -x.durationMs]);
  return rows
    .map((r, i) => ({ playerId: r.playerId, place: pl[i]!, roundScore: r.roundScore, goalReached: r.goalReached, placementPoints: r.placementPoints, totalScore: r.totalScore, totalPlacementPoints: r.totalPlacementPoints }))
    .sort((a, b) => a.place - b.place);
}

/**
 * Konačni poredak utrke.
 * placementPointsEnabled: zbir bodova za plasman, pa ukupni bodovi. Inače: ukupni bodovi, pa broj dostignutih ciljeva.
 */
export function raceRanking(rules: SpinYambRules, players: readonly RacePlayer[]): RaceRanking[] {
  const lastRound = Math.max(0, ...players.map((p) => p.state.rounds.length));
  const standings = lastRound > 0 ? roundStandings(rules, players, lastRound) : [];
  const rows = players.map((p) => ({
    playerId: p.playerId,
    totalScore: p.state.totalScore,
    totalPlacementPoints: standings.find((s) => s.playerId === p.playerId)?.totalPlacementPoints ?? 0,
    goalsReached: p.state.rounds.filter((r) => r.goalReached).length,
  }));
  const key = (r: (typeof rows)[number]) =>
    rules.sync.placementPointsEnabled ? [r.totalPlacementPoints, r.totalScore] : [r.totalScore, r.goalsReached];
  const pl = places(rows, key);
  return rows.map((r, i) => ({ ...r, place: pl[i]! })).sort((a, b) => a.place - b.place);
}
