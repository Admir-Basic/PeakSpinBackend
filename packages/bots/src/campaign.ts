import { FreeCellEngine } from '@peakspin/engine-freecell';
import type { CampaignGoal, FreeCellRules, KockiceRules, PeaksLayout, PeaksRules, SpiderRules, SpinYambRules } from '@peakspin/rules-schema';
import { planFreeCell } from './freecell';
import { playKockice } from './kockice';
import { playPeaks } from './peaks';
import { playSpider } from './spider';
import { playSpinYamb } from './spinyamb';

/**
 * Prijedlog ciljeva nivoa kampanje (PLAN A8.4): bot odigra nivo i predloži tri cilja (1★, 2★, 3★).
 * Isto koriste generator (`pnpm gen:campaign`) i dugme "Simuliraj" u dashboardu.
 */
export interface GoalSuggestion {
  goals: CampaignGoal[];
  /** kratko objašnjenje za admina ("bot očisti 53 %…") */
  summary: string[];
  /** % partija u kojima bot pređe glavni cilj (0–1), ako ima smisla */
  winRate?: number;
}

const q = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(p * s.length)))] ?? 0;
};
const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
const down = (n: number, step: number) => Math.max(step, Math.floor(n / step) * step);
const gte = (metric: string, value: number): CampaignGoal => ({ metric, op: 'gte', value });
const lte = (metric: string, value: number): CampaignGoal => ({ metric, op: 'lte', value });
const pct = (x: number) => `${Math.round(x * 100)} %`;

/**
 * Peaks i Mahjong: bodovi p35 / p65 / p88. Ljudski tempo: karte ~2 s po potezu, Mahjong ~5,5 s po paru
 * (tako se poklapaju sa ručno postavljenim pragovima postojećih nivoa).
 */
export function suggestPeaksGoals(rules: PeaksRules, layout: PeaksLayout, runs = 200, seedPrefix = `cal-${layout.id}`): GoalSuggestion & { stars: [number, number, number] } {
  const mahjong = layout.variant === 'mahjong';
  const res = Array.from({ length: runs }, (_, i) => playPeaks(rules, layout, `${seedPrefix}-${i}`, { mistakeRate: 0.05, msPerMove: mahjong ? 5500 : 2000 }).result);
  const scores = res.map((r) => r.score);
  const winRate = avg(res.map((r) => (r.cleared ? 1 : 0)));
  const step = mahjong ? 1000 : 500;
  const a = down(q(scores, 0.35), step);
  let b = down(q(scores, 0.65), step);
  let c = down(q(scores, 0.88), step);
  if (b <= a) b = a + step;
  if (c <= b) c = b + step;
  const stars: [number, number, number] = [a, b, c];
  return { stars, winRate, goals: stars.map((v) => gte('score', v)), summary: [`bot očisti sto u ${pct(winRate)} partija (${runs})`, `bodovi: p35 ${a}, p65 ${b}, p88 ${c}`] };
}

/** FreeCell: bot traži rješenje fiksnog dijeljenja; ★★★ ≈ 1,6 × poteza bota, ★★ = 35 % vremena preostalo. */
export function suggestFreeCellGoals(rules: FreeCellRules, seed: string, budget = 25_000): GoalSuggestion & { solutionMoves: number | null } {
  const st = FreeCellEngine.applyAction(FreeCellEngine.createGame({ rules, seed, setup: {} }), { type: 'start', at: 0 });
  const plan = st.ok ? planFreeCell(st.state, budget) : null;
  const limit = rules.time.limitSec * 1000;
  const time = Math.round((limit * 0.35) / 10_000) * 10_000;
  if (!plan) return { solutionMoves: null, goals: [gte('solved', 1), gte('timeLeftMs', time), gte('homeCards', 52)], summary: ['bot nije našao rješenje (dijeljenje je teško ili nerješivo); probaj drugi seed'] };
  const moves = Math.max(60, Math.round((plan.length * 1.6) / 5) * 5);
  return { solutionMoves: plan.length, winRate: 1, goals: [gte('solved', 1), gte('timeLeftMs', time), lte('moves', moves)], summary: [`rješenje bota: ${plan.length} poteza`, `★★★ do ${moves} poteza, ★★ bar ${time / 1000} s na satu`] };
}

/** Spider: bot slabo rješava, pa su ciljevi broj složenih nizova (p50 / p90 bota), ★★★ = riješeno. */
export function suggestSpiderGoals(rules: SpiderRules, seed: string, runs = 30): GoalSuggestion {
  const res = Array.from({ length: runs }, (_, i) => playSpider(rules, seed, { botSeed: `cal-${seed}-${i}` }).result);
  const r = res.map((x) => x.runs);
  const a = Math.max(1, q(r, 0.5));
  const b = Math.min(7, Math.max(a + 1, q(r, 0.9) + 1));
  const solved = avg(res.map((x) => (x.solved ? 1 : 0)));
  return { winRate: solved, goals: [gte('runs', a), gte('runs', b), gte('solved', 1)], summary: [`bot složi prosječno ${avg(r).toFixed(1)} nizova, riješi ${pct(solved)}`, 'bot je slabiji od čovjeka: ciljeve po potrebi podigni'] };
}

/** Kockice: glavni cilj = dostignut cilj; ★★ = potez manje od p50 bota; ★★★ = najviše 1 pad. */
export function suggestKockiceGoals(rules: KockiceRules, runs = 200, seedPrefix = 'cal-kockice'): GoalSuggestion {
  const res = Array.from({ length: runs }, (_, i) => playKockice(rules, `${seedPrefix}-${i}`).result);
  const winRate = avg(res.map((x) => (x.targetReached ? 1 : 0)));
  const turns = q(res.filter((x) => x.targetReached).map((x) => x.turnsPlayed), 0.5) || rules.turns.count;
  const maxTurns = Math.max(3, Math.min(rules.turns.count - 1, turns - 1));
  return { winRate, goals: [gte('targetReached', 1), lte('turnsPlayed', maxTurns), lte('busts', 1)], summary: [`bot dostigne ${rules.target.points} u ${pct(winRate)} partija (${runs})`, `p50 poteza do cilja: ${turns}`] };
}

/** Spin Yamb: broj dostignutih ciljeva rundi (p40 / p75 / p92 bota, najviše broj rundi). */
export function suggestSpinYambGoals(rules: SpinYambRules, runs = 200, seedPrefix = 'cal-spinyamb'): GoalSuggestion {
  const g = Array.from({ length: runs }, (_, i) => playSpinYamb(rules, `${seedPrefix}-${i}`).result.goalsReached);
  const n = rules.rounds.count;
  let a = Math.max(1, q(g, 0.4));
  let b = Math.max(a + 1, q(g, 0.75));
  let c = Math.max(b + 1, q(g, 0.92));
  c = Math.min(n, c);
  b = Math.min(c - 1, b);
  a = Math.max(1, Math.min(b - 1, a));
  return { goals: [gte('goalsReached', a), gte('goalsReached', b), gte('goalsReached', c)], summary: [`bot prosječno dostigne ${avg(g).toFixed(1)} od ${n} ciljeva rundi`] };
}
