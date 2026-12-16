import { FreeCellEngine } from '@peakspin/engine-freecell';
import { ludoColors, type BlockFitRules, type HexaRules, type BlocksRules, type CampaignGoal, type FreeCellRules, type KockiceRules, type FiveRules, type TictacRules, type LudoRules, type PeaksLayout, type PeaksRules, type SpiderRules, type SpinYambRules } from '@peakspin/rules-schema';
import { playBlockFitBot } from './blockfit';
import { playBlocks } from './blocks';
import { playHexaBot } from './hexa';
import { planFreeCell } from './freecell';
import { playKockice } from './kockice';
import { playLudoBots, type LudoBotLevel } from './ludo';
import { playFiveBots, type FiveBotLevel } from './five';
import { playTictacBots } from './tictac';
import { playPeaks } from './peaks';
import { playSpider } from './spider';
import { playSpinYamb } from './spinyamb';

/**
 * Prijedlog uslova pobjede i ciljeva nivoa kampanje (PLAN A8.4, model od 2026-12-01): bot odigra nivo,
 * pa se iz njegovih rezultata uzmu pragovi za mješavinu ciljeva (bodovi, niz, vrijeme, potezi, greške ...),
 * poredani od lakšeg ka težem (1★, 2★, 3★). Svaki cilj daje jednu zvjezdicu.
 * Isto koriste generator (`pnpm gen:campaign`) i dugme "Simuliraj" u dashboardu.
 */
export interface GoalSuggestion {
  /** uslov pobjede kad nije zadani za igru (npr. obrnut: ostavi tačno 2 karte) */
  win?: CampaignGoal[];
  goals: CampaignGoal[];
  /** kratko objašnjenje za admina ("bot očisti 53 %…") */
  summary: string[];
  /** % partija u kojima bot pobijedi (0–1), ako ima smisla */
  winRate?: number;
}

/**
 * `pick` bira mješavinu ciljeva (generator ga mijenja od nivoa do nivoa, da nisu svi isti),
 * `twist` traži obrnut cilj: `star` = jedan od ciljeva za zvjezdicu, `win` = obrnut uslov pobjede,
 * `level` je mjesto nivoa u kampanji (0 = prvi, 1 = zadnji): prvi nivoi su lagani, pa ciljevi postepeno rastu.
 */
export interface GoalMixOptions {
  pick?: number;
  twist?: 'win' | 'star';
  /** 0–1, mjesto nivoa u kampanji; bez njega = sredina kampanje (dashboard "Simuliraj") */
  level?: number;
}

const q = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(p * s.length)))] ?? 0;
};
const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
const down = (n: number, step: number) => Math.max(step, Math.floor(n / step) * step);
const gte = (metric: string, value: number): CampaignGoal => ({ metric, op: 'gte', value });
const lte = (metric: string, value: number): CampaignGoal => ({ metric, op: 'lte', value });
const eq = (metric: string, value: number): CampaignGoal => ({ metric, op: 'eq', value });
const pct = (x: number) => `${Math.round(x * 100)} %`;
/**
 * Težina zvjezdice po mjestu (percentil bota): 1★ lako, 2★ srednje, 3★ teško. Bot je brži i precizniji od
 * čovjeka, pa su pragovi niži nego što izgleda, a rastu kroz kampanju (od 2026-12-02):
 * prvi nivo 1★ 8 % / 2★ 20 % / 3★ 40 %, zadnji nivo 30 % / 55 % / 80 %.
 */
const P_FIRST = [0.08, 0.2, 0.4] as const;
const P_LAST = [0.3, 0.55, 0.8] as const;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const levelOf = (opts: GoalMixOptions) => Math.min(1, Math.max(0, opts.level ?? 0.5));
const starsP = (opts: GoalMixOptions) => {
  const t = levelOf(opts);
  return [0, 1, 2].map((i) => lerp(P_FIRST[i]!, P_LAST[i]!, t)) as [number, number, number];
};
/** posebni ciljevi (bez greške, bez vraćanja, vruće kocke) tek od ove težine */
const HARD = 0.5;

/** Kandidat cilja: pravi cilj za datu težinu (percentil), ili null kad nema smisla na ovom nivou. */
type Maker = (p: number) => CampaignGoal | null;

/**
 * Iz liste mješavina (svaka je niz od tri naziva kandidata) uzme `pick`-tu koja se može napraviti
 * i sastavi ciljeve od lakšeg ka težem. Isti kandidat se ne ponavlja.
 */
function mix(makers: Record<string, Maker>, combos: string[][], opts: GoalMixOptions): CampaignGoal[] {
  const P = starsP(opts);
  const pick = opts.pick ?? 0;
  for (let k = 0; k < combos.length; k++) {
    const combo = combos[(pick + k) % combos.length]!;
    const goals = combo.map((name, i) => makers[name]?.(P[i]!) ?? null);
    if (goals.every((g): g is CampaignGoal => g !== null)) return goals;
  }
  // rezerva: bodovi na tri praga
  return P.map((p) => makers.score?.(p)).filter((g): g is CampaignGoal => !!g);
}

/** Zamijeni drugi cilj obrnutim (crveni cilj u sredini, da ostanu lakši i teži obični). */
const withTwist = (goals: CampaignGoal[], twist: CampaignGoal | null) => (twist && goals.length === 3 ? [goals[0]!, twist, goals[2]!] : goals);

/**
 * Peaks i Mahjong: pobjeda = očišćen sto; ciljevi iz bodova, najdužeg niza, preostalog vremena,
 * karata u špilu i grešaka. Obrnuta pobjeda: ostavi tačno 2 karte (Mahjong: jedan par) na stolu.
 * Ljudski tempo: karte ~2 s po potezu, Mahjong ~5,5 s po paru.
 */
export function suggestPeaksGoals(
  rules: PeaksRules,
  layout: PeaksLayout,
  runs = 200,
  seedPrefix = `cal-${layout.id}`,
  opts: GoalMixOptions = {},
): GoalSuggestion & { stars: [number, number, number] } {
  const mahjong = layout.variant === 'mahjong';
  const res = Array.from({ length: runs }, (_, i) => playPeaks(rules, layout, `${seedPrefix}-${i}`, { mistakeRate: 0.05, msPerMove: mahjong ? 5500 : 2000 }).result);
  const scores = res.map((r) => r.score);
  const won = res.filter((r) => r.cleared);
  const winRate = won.length / Math.max(1, res.length);
  const step = mahjong ? 1000 : 500;
  const P = starsP(opts);
  const a = down(q(scores, P[0]), step);
  let b = down(q(scores, P[1]), step);
  let c = down(q(scores, P[2]), step);
  if (b <= a) b = a + step;
  if (c <= b) c = b + step;
  const stars: [number, number, number] = [a, b, c];
  const total = layout.tiles.length;
  const left = res.map((r) => r.tilesTotal - r.tilesCleared);
  const within = (k: number) => avg(left.map((x) => (x <= k ? 1 : 0)));
  // obrnuta pobjeda: ostavi tačno k na stolu (2, a na teškom stolu 4 ili 6; Mahjong u parovima)
  const twistK = [2, 4, 6].find((k) => within(k) >= 0.35);
  const twistWin = opts.twist === 'win' && twistK !== undefined;
  const nearRate = twistK !== undefined ? within(twistK) : 0;
  // težak sto: pobjeda = ostavi najviše k karata, da nivo bude prolazan. Koliko bot mora uspjeti raste kroz
  // kampanju: na prvom nivou 80 % partija, na zadnjem 40 %.
  const need = lerp(0.8, 0.4, levelOf(opts));
  const easyK = winRate >= need ? 0 : [1, 2, 3, 4, 5, 6, 8, 10, 12].find((k) => within(k) >= need) ?? 12;

  const makers: Record<string, Maker> = {
    score: (p) => gte('score', down(q(scores, p), step)),
    streak: (p) => {
      // bot vidi sve karte i ne žuri, pa slaže duže nizove od čovjeka: traži se 70 % njegovog niza
      const v = Math.round(q(res.map((r) => r.maxStreak), p) * 0.7);
      return v >= 3 ? gte('maxStreak', v) : null;
    },
    time: (p) => {
      if (twistWin || won.length < runs * 0.25) return null;
      const v = Math.floor(q(won.map((r) => r.timeLeftMs), p) / 5000) * 5000;
      return v >= 10_000 ? gte('timeLeftMs', v) : null;
    },
    deck: (p) => {
      if (mahjong || twistWin || won.length < runs * 0.25) return null;
      const v = q(won.map((r) => r.deckLeft), p);
      return v >= 1 ? gte('deckLeft', v) : null;
    },
    clean: (p) => (p >= HARD && avg(res.map((r) => (r.wrongTaps === 0 ? 1 : 0))) >= 0.25 ? lte('wrongTaps', 0) : null),
    tiles: (p) => {
      const v = q(res.map((r) => r.tilesCleared), p);
      return v >= 4 && v < total ? gte('tilesCleared', v) : null;
    },
  };
  // mješavine (prve dvije liste kad bot često očisti sto, ostale i za teške stolove)
  const combos = [
    ['score', 'streak', 'time'],
    ['streak', 'score', 'deck'],
    ['score', 'time', 'clean'],
    ['time', 'streak', 'score'],
    ['deck', 'score', 'streak'],
    ['streak', 'time', 'clean'],
    ['score', 'streak', 'tiles'],
    ['tiles', 'score', 'streak'],
    ['streak', 'tiles', 'clean'],
  ];
  let goals = mix(makers, combos, opts);
  if (opts.twist === 'star' && !twistWin) goals = withTwist(goals, gte('wrongTaps', 2));
  const summary = [`bot očisti sto u ${pct(winRate)} partija (${runs})`, `bodovi: ${P.map((p, i) => `p${Math.round(p * 100)} ${[a, b, c][i]}`).join(', ')}`];
  if (twistWin) {
    summary.push(`obrnuto: ostavi tačno ${twistK}, bot ostavi najviše toliko u ${pct(nearRate)} partija`);
    return { stars, winRate: nearRate, win: [eq('tilesLeft', twistK!)], goals, summary };
  }
  if (easyK > 0) {
    summary.push(`težak sto: pobjeda = ostavi najviše ${easyK} (bot ${pct(within(easyK))})`);
    return { stars, winRate: within(easyK), win: [lte('tilesLeft', easyK)], goals, summary };
  }
  return { stars, winRate, goals, summary };
}

/**
 * FreeCell: pobjeda = riješeno; ciljevi iz rješenja bota (potezi), vremena i vraćanja poteza.
 * Obrnut cilj: vrati potez bar 2 puta (samo kad nivo dozvoljava vraćanje).
 */
export function suggestFreeCellGoals(rules: FreeCellRules, seed: string, budget = 25_000, opts: GoalMixOptions = {}): GoalSuggestion & { solutionMoves: number | null } {
  const st = FreeCellEngine.applyAction(FreeCellEngine.createGame({ rules, seed, setup: {} }), { type: 'start', at: 0 });
  const plan = st.ok ? planFreeCell(st.state, budget) : null;
  const limit = rules.time.limitSec * 1000;
  const time = (share: number) => Math.round((limit * share) / 10_000) * 10_000;
  const undo = rules.play.undos > 0;
  if (!plan) return { solutionMoves: null, goals: [gte('timeLeftMs', time(0.2)), gte('timeLeftMs', time(0.35)), gte('timeLeftMs', time(0.5))], summary: ['bot nije našao rješenje (dijeljenje je teško ili nerješivo); probaj drugi seed'] };
  const moves = (k: number) => Math.max(40, Math.round((plan.length * k) / 5) * 5);
  // težina p (0,08–0,8) → udio vremena koji mora ostati i koliko puta više poteza od bota smije
  const share = (p: number) => Math.max(0.05, 0.2 + (p - 0.35) * 0.6);
  const factor = (p: number) => (p <= 0.6 ? 2.2 - (p - 0.35) * 2.4 : 1.6 - (p - 0.6) * 1.2);
  const makers: Record<string, Maker> = {
    time: (p) => gte('timeLeftMs', Math.max(10_000, time(share(p)))),
    moves: (p) => lte('moves', moves(factor(p))),
    noUndo: (p) => (undo && p >= HARD ? lte('undosUsed', 0) : null),
    combo: (p) => (p <= 0.6 ? gte('maxCombo', p < 0.25 ? 3 : p < 0.45 ? 4 : 6) : null),
  };
  const combos = [
    ['time', 'moves', 'noUndo'],
    ['combo', 'time', 'moves'],
    ['moves', 'noUndo', 'time'],
    ['time', 'combo', 'moves'],
  ];
  let goals = mix(makers, combos, opts);
  if (opts.twist && undo) goals = withTwist(goals, gte('undosUsed', 2));
  return { solutionMoves: plan.length, winRate: 1, goals, summary: [`rješenje bota: ${plan.length} poteza`] };
}

/**
 * Spider: bot slabo rješava. Jedna boja: pobjeda = riješeno; dvije i četiri boje: pobjeda = bar N nizova
 * (p50 bota), a riješeno je cilj za zvjezdicu. Obrnut cilj: vrati potez bar 2 puta (kad je dozvoljeno).
 */
export function suggestSpiderGoals(rules: SpiderRules, seed: string, runs = 30, opts: GoalMixOptions = {}): GoalSuggestion {
  const res = Array.from({ length: runs }, (_, i) => playSpider(rules, seed, { botSeed: `cal-${seed}-${i}` }).result);
  const r = res.map((x) => x.runs);
  const solved = avg(res.map((x) => (x.solved ? 1 : 0)));
  const limit = rules.time.limitSec * 1000;
  const time = (share: number) => Math.round((limit * share) / 10_000) * 10_000;
  const undo = rules.play.undos > 0;
  const one = rules.deal.suits === 1;
  const t = levelOf(opts);
  const ease = lerp(0.6, 1, t); // udio vremena koji mora ostati raste kroz kampanju
  const spiderTime = (sh: number) => Math.max(10_000, time(sh * ease));
  const a = Math.max(2, Math.min(6, q(r, lerp(0.3, 0.5, t))));
  const b = Math.min(7, Math.max(a + 1, q(r, lerp(0.7, 0.9, t)) + (t >= 0.5 ? 1 : 0)));
  let win: CampaignGoal[] | undefined;
  let goals: CampaignGoal[];
  if (one) {
    goals = undo && (opts.pick ?? 0) % 2 === 0 ? [gte('timeLeftMs', spiderTime(0.15)), lte('undosUsed', 0), gte('timeLeftMs', spiderTime(0.4))] : [gte('timeLeftMs', spiderTime(0.15)), gte('timeLeftMs', spiderTime(0.3)), gte('timeLeftMs', spiderTime(0.45))];
  } else {
    win = [gte('runs', a)];
    goals = undo && (opts.pick ?? 0) % 2 === 0 ? [gte('runs', b), lte('undosUsed', 0), gte('solved', 1)] : [gte('runs', b), gte('runs', Math.min(8, b + 1)), gte('solved', 1)];
    if (goals[1]!.metric === 'runs' && goals[1]!.value === goals[0]!.value) goals = [goals[0]!, gte('timeLeftMs', spiderTime(0.1)), goals[2]!];
  }
  if (opts.twist && undo) goals = withTwist(goals, gte('undosUsed', 2));
  return { winRate: one ? solved : avg(r.map((x) => (x >= a ? 1 : 0))), ...(win ? { win } : {}), goals, summary: [`bot složi prosječno ${avg(r).toFixed(1)} nizova, riješi ${pct(solved)}`, 'bot je slabiji od čovjeka: ciljeve po potrebi podigni'] };
}

/**
 * Kockice: pobjeda = dostignut cilj; ciljevi iz poteza do cilja, padova, najboljeg poteza i vrućih kocki.
 * Obrnut cilj: padni bar 2 puta; obrnuta pobjeda: ne dostigni cilj, ali skupi bar 60 % njega.
 */
export function suggestKockiceGoals(rules: KockiceRules, runs = 200, seedPrefix = 'cal-kockice', opts: GoalMixOptions = {}): GoalSuggestion {
  const res = Array.from({ length: runs }, (_, i) => playKockice(rules, `${seedPrefix}-${i}`).result);
  const winRate = avg(res.map((x) => (x.targetReached ? 1 : 0)));
  const won = res.filter((x) => x.targetReached);
  const makers: Record<string, Maker> = {
    turns: (p) => {
      const v = q(won.map((x) => x.turnsPlayed), 1 - p) || rules.turns.count;
      return won.length >= runs * 0.2 ? lte('turnsPlayed', Math.max(2, Math.min(rules.turns.count - 1, v))) : null;
    },
    busts: (p) => {
      const v = q(res.map((x) => x.busts), 1 - p);
      return lte('busts', Math.max(0, v));
    },
    best: (p) => {
      const v = Math.floor(q(res.map((x) => x.bestTurn), p) / 50) * 50;
      return v >= 300 ? gte('bestTurn', v) : null;
    },
    hot: (p) => (p >= HARD && avg(res.map((x) => (x.hotDice >= 1 ? 1 : 0))) >= 0.3 ? gte('hotDice', 1) : null),
    total: (p) => gte('total', Math.max(500, Math.floor(q(res.map((x) => x.total), p) / 250) * 250)),
  };
  const combos = [
    ['busts', 'turns', 'best'],
    ['best', 'busts', 'hot'],
    ['turns', 'best', 'busts'],
    ['busts', 'hot', 'turns'],
  ];
  if (opts.twist === 'win') {
    const total = Math.round((rules.target.points * 0.6) / 250) * 250;
    const goals = mix({ ...makers, turns: () => null }, [['busts', 'best', 'hot'], ['best', 'busts', 'total']], opts);
    return { win: [eq('targetReached', 0), gte('total', total)], winRate: avg(res.map((x) => (x.total >= total ? 1 : 0))), goals, summary: [`obrnuto: ne dostigni ${rules.target.points}, skupi bar ${total}`] };
  }
  let goals = mix(makers, combos, opts);
  if (opts.twist === 'star') goals = withTwist(goals, gte('busts', 2));
  const turns = q(won.map((x) => x.turnsPlayed), 0.5) || rules.turns.count;
  return { winRate, goals, summary: [`bot dostigne ${rules.target.points} u ${pct(winRate)} partija (${runs})`, `p50 poteza do cilja: ${turns}`] };
}

/** Spin Yamb: pobjeda = bar N ciljeva rundi (p40 bota); ciljevi: više ciljeva rundi i ukupni bodovi. */
export function suggestSpinYambGoals(rules: SpinYambRules, runs = 200, seedPrefix = 'cal-spinyamb', opts: GoalMixOptions = {}): GoalSuggestion {
  const res = Array.from({ length: runs }, (_, i) => playSpinYamb(rules, `${seedPrefix}-${i}`).result);
  const g = res.map((x) => x.goalsReached);
  const scores = res.map((x) => x.totalScore);
  const n = rules.rounds.count;
  const t = levelOf(opts);
  const P = starsP(opts);
  const a = Math.max(1, Math.min(n, q(g, lerp(0.2, 0.4, t))));
  const b = Math.min(n, Math.max(a, q(g, lerp(0.5, 0.75, t))));
  const c = Math.min(n, Math.max(b, q(g, lerp(0.7, 0.92, t))));
  const s60 = down(q(scores, P[1]), 1000);
  const s88 = down(q(scores, P[2]), 1000);
  const pick = opts.pick ?? 0;
  const goals: CampaignGoal[] =
    pick % 2 === 0
      ? [b > a ? gte('goalsReached', b) : gte('totalScore', down(q(scores, P[0]), 1000)), gte('totalScore', s60), c > b ? gte('goalsReached', c) : gte('totalScore', Math.max(s60 + 1000, s88))]
      : [gte('totalScore', down(q(scores, P[0]), 1000)), b > a ? gte('goalsReached', b) : gte('totalScore', s60), gte('totalScore', Math.max(s60 + 1000, s88))];
  return { win: [gte('goalsReached', a)], winRate: avg(g.map((x) => (x >= a ? 1 : 0))), goals, summary: [`bot prosječno dostigne ${avg(g).toFixed(1)} od ${n} ciljeva rundi`] };
}

/**
 * Padajući blokovi (PLAN A16 faza 4): bot odigra nivo (novi seed svaki put, kao u aplikaciji).
 * Pobjeda je zadana (cilj redova) ili `cleared` (nivo sa preprekama); ciljevi: preostalo vrijeme, bodovi,
 * redovi, niz brisanja, zlato i broj komada.
 */
export function suggestBlocksGoals(rules: BlocksRules, runs = 40, seedPrefix = 'cal-blocks', opts: GoalMixOptions = {}): GoalSuggestion {
  // ljudski tempo ~1,8 s po komadu (bot sa 1100 ms je davao ciljeve vremena koje igrač teško stigne)
  const res = Array.from({ length: runs }, (_, i) => playBlocks(rules, `${seedPrefix}-${i}`, { msPerPiece: 1800 }).result);
  const obstacles = rules.obstacles.clearToWin;
  const won = res.filter((x) => (obstacles ? x.cleared : rules.target.lines > 0 ? x.targetReached : x.endReason === 'timeUp'));
  const winRate = won.length / Math.max(1, runs);
  const enough = won.length >= runs * 0.2;
  const makers: Record<string, Maker> = {
    time: (p) => {
      if (!enough || rules.time.limitSec <= 0) return null;
      const v = Math.floor(q(won.map((x) => x.timeLeftMs), p) / 5000) * 5000;
      return v >= 10_000 ? gte('timeLeftMs', v) : null;
    },
    score: (p) => gte('score', down(q(res.map((x) => x.score), p), 500)),
    pieces: (p) => {
      if (!enough) return null;
      const v = q(won.map((x) => x.pieces), 1 - p);
      return v > 5 ? lte('pieces', v) : null;
    },
    combo: (p) => {
      const v = q(res.map((x) => x.maxCombo), p);
      return v >= 2 ? gte('maxCombo', v) : null;
    },
    lines: (p) => (rules.target.lines > 0 ? null : gte('lines', Math.max(2, q(res.map((x) => x.lines), p)))),
    gold: (p) => {
      const total = res[0]?.goldTotal ?? 0;
      if (total < 2) return null;
      const v = q(res.map((x) => x.goldCollected), p);
      return v >= 1 ? gte('goldCollected', Math.min(total, v)) : null;
    },
  };
  const combos = [
    ['score', 'time', 'pieces'],
    ['lines', 'combo', 'time'],
    ['gold', 'score', 'time'],
    ['score', 'pieces', 'combo'],
    ['time', 'score', 'combo'],
    ['score', 'time', 'lines'],
    ['lines', 'score', 'time'],
  ];
  let goals = mix(makers, combos, opts);
  // kratki nivoi (prepreke nestanu za par komada): mix padne na bodove, pa pragovi moraju rasti
  for (let i = 1; i < goals.length; i++) {
    const a = goals[i - 1]!;
    const b = goals[i]!;
    if (a.metric === b.metric && a.op === b.op && b.value <= a.value && a.op === 'gte') goals[i] = { ...b, value: a.value + (a.metric === 'score' ? 500 : 1) };
  }
  // obrnuti cilj "bar N komada" se ne slaže sa "najviše N komada"
  if (opts.twist === 'star' && !goals.some((g, i) => i !== 1 && g.metric === 'pieces')) {
    const many = Math.ceil(q(res.map((x) => x.pieces), 0.5) * 1.1);
    goals = withTwist(goals, gte('pieces', Math.max(10, many)));
  }
  // uslov pobjede: ukloni sve prepreke, ili obriši bar N redova (tekst kaže koliko, kraj partije je isti)
  const win = obstacles ? [gte('cleared', 1)] : rules.target.lines > 0 ? [gte('lines', rules.target.lines)] : undefined;
  return {
    ...(win ? { win } : {}),
    winRate,
    goals,
    summary: [`bot pobijedi u ${pct(winRate)} partija (${runs})`, `p50 komada: ${q(res.map((x) => x.pieces), 0.5)}, p50 redova: ${q(res.map((x) => x.lines), 0.5)}`],
  };
}

/**
 * Slagalica (PLAN A17 faza 5): uslov pobjede je cilj nivoa (`target`: bodovi, linije, prepreke), a ciljevi za
 * zvjezdice su bodovi, malo komada (samo uz ispunjen cilj), niz, zlato i prazna tabla iz bot partija.
 */
export function suggestBlockFitGoals(rules: BlockFitRules, runs = 40, seedPrefix = 'cal-blockfit', opts: GoalMixOptions = {}): GoalSuggestion {
  const res = Array.from({ length: runs }, (_, i) => playBlockFitBot(rules, `${seedPrefix}-${i}`, { maxMoves: 400 }).result).filter((x): x is NonNullable<typeof x> => !!x);
  const won = res.filter((x) => x.targetReached);
  const winRate = won.length / Math.max(1, runs);
  const enough = won.length >= runs * 0.2;
  const t = rules.target;
  const makers: Record<string, Maker> = {
    score: (p) => (t.score > 0 ? null : gte('score', down(q(res.map((x) => x.score), p), 50))),
    pieces: (p) => {
      if (!enough) return null;
      const v = q(won.map((x) => x.placed), 1 - p);
      return v > 3 ? lte('placed', v) : null;
    },
    combo: (p) => {
      const v = q(res.map((x) => x.maxCombo), p);
      return v >= 2 ? gte('maxCombo', v) : null;
    },
    lines: (p) => (t.lines > 0 ? null : gte('lines', Math.max(2, q(res.map((x) => x.lines), p)))),
    gold: (p) => {
      const v = q(res.map((x) => x.goldCollected), p);
      return v >= 2 ? gte('goldCollected', v) : null;
    },
  };
  const combos = [
    ['score', 'pieces', 'combo'],
    ['lines', 'combo', 'pieces'],
    ['gold', 'score', 'pieces'],
    ['score', 'combo', 'lines'],
    ['pieces', 'score', 'combo'],
    ['combo', 'pieces', 'score'],
  ];
  let goals = mix(makers, combos, opts);
  for (let i = 1; i < goals.length; i++) {
    const a = goals[i - 1]!;
    const b = goals[i]!;
    if (a.metric === b.metric && a.op === b.op && b.value <= a.value && a.op === 'gte') goals[i] = { ...b, value: a.value + (a.metric === 'score' ? 50 : 1) };
  }
  if (opts.twist === 'star' && !goals.some((g, i) => i !== 1 && g.metric === 'placed')) {
    const many = Math.ceil(q(res.map((x) => x.placed), 0.5) * 1.1);
    goals = withTwist(goals, gte('placed', Math.max(8, many)));
  }
  const win: CampaignGoal[] = [];
  if (t.obstacles) win.push(lte('obstaclesLeft', 0));
  if (t.lines > 0) win.push(gte('lines', t.lines));
  if (t.score > 0) win.push(gte('score', t.score));
  return {
    ...(win.length ? { win } : {}),
    winRate,
    goals,
    summary: [`bot pobijedi u ${pct(winRate)} partija (${runs})`, `p50 komada: ${q(res.map((x) => x.placed), 0.5)}, p50 linija: ${q(res.map((x) => x.lines), 0.5)}`],
  };
}

/**
 * Ne ljuti se, Planinska staza (PLAN A16.8 faza 6): "igrač" je težak bot na mjestu 0, protiv botova nivoa
 * (`rules.opponents`). 1★ pobjeda sa malo pojedenih figura, 2★ malo bacanja (60 % pobjeda), 3★ svi kristali
 * (bez kristala: pobjeda bez ijedne pojedene figure).
 */
export function suggestLudoGoals(rules: LudoRules, runs = 40, seedPrefix = 'cal-ludo'): GoalSuggestion {
  const n = rules.opponents.count + 1;
  const levels: LudoBotLevel[] = ['hard', ...Array.from({ length: n - 1 }, () => rules.opponents.level)];
  const crystals = rules.trail.fields.filter((f) => f.kind === 'crystal').length;
  const wins: { rolls: number; captured: number; crystals: number }[] = [];
  for (let i = 0; i < runs; i++) {
    const g = playLudoBots(rules, `${seedPrefix}-${i}`, ludoColors(n), levels);
    const me = g.result.stats[0]!;
    if (g.result.places[0] === 1) wins.push({ rolls: me.rolls, captured: me.captured, crystals: me.crystals });
  }
  const q = (xs: number[], p: number) => {
    if (!xs.length) return 0;
    const s = [...xs].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))]!;
  };
  const captured = Math.max(0, q(wins.map((w) => w.captured), 0.5));
  const rolls = Math.max(10, q(wins.map((w) => w.rolls), 0.6));
  const third: CampaignGoal = crystals ? { metric: 'crystals', op: 'gte', value: crystals } : { metric: 'captured', op: 'lte', value: 0 };
  const goals: CampaignGoal[] = [{ metric: 'captured', op: 'lte', value: crystals ? captured : Math.max(1, captured) }, { metric: 'rolls', op: 'lte', value: rolls }, third];
  const winRate = wins.length / Math.max(1, runs);
  return {
    goals,
    winRate,
    summary: [`težak bot pobijedi ${Math.round(winRate * 100)} %`, `bacanja ${q(wins.map((w) => w.rolls), 0.2)}–${q(wins.map((w) => w.rolls), 0.8)}`, `pojeden ≤ ${captured}`, crystals ? `kristali ${q(wins.map((w) => w.crystals), 0.5)}/${crystals}` : 'bez kristala'],
  };
}

/**
 * Pet u nizu (PLAN A18.3): uslov pobjede je zadani (pobjeda). "Igrač" je srednji bot na mjestu 0 (čovjek igra
 * otprilike tako), protivnici iz pravila nivoa. Ciljevi: pobjeda u malo poteza (blaže i strože), pa zvijezde
 * (kad ih ima) ili dug niz. Potezi se broje samo uz pobjedu.
 */
export function suggestFiveGoals(rules: FiveRules, runs = 30, seedPrefix = 'cal-five'): GoalSuggestion {
  const n = rules.opponents.count + 1;
  const levels: FiveBotLevel[] = ['medium', ...Array.from({ length: n - 1 }, () => rules.opponents.level)];
  const stars = rules.obstacles.stars.length;
  const wins: { moves: number; stars: number; longest: number }[] = [];
  for (let i = 0; i < runs; i++) {
    const g = playFiveBots(rules, `${seedPrefix}-${i}`, levels);
    if (!g.result.draw && g.result.winner === 0) wins.push({ moves: g.result.moves[0] ?? 0, stars: g.result.stars[0] ?? 0, longest: g.result.longest[0] ?? 0 });
  }
  const q = (xs: number[], p: number) => {
    if (!xs.length) return 0;
    const s = [...xs].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))]!;
  };
  const moves = wins.map((w) => w.moves);
  // Čovjek igra sporije od bota (bot vidi svaku prijetnju odmah), pa pragovi idu iznad bot poteza:
  // ★ pobjeda, ★ pobjeda sa najviše A kamenčića, ★ zvijezde (ako ih nivo ima) ili najviše B kamenčića.
  const line = n > 2 ? 4 : 5;
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const someWins = wins.length >= Math.max(3, runs * 0.15);
  const a = someWins ? clamp(Math.round(q(moves, 0.6) * 1.6) + 3, line * 2 + 4, 40) : line * 3 + 4;
  const b = someWins ? clamp(Math.round(q(moves, 0.3) * 1.3) + 1, line * 2, a - 3) : line * 2 + 2;
  const third: CampaignGoal = stars ? { metric: 'starsTaken', op: 'gte', value: Math.min(stars, Math.max(1, q(wins.map((w) => w.stars), 0.6))) } : { metric: 'moves', op: 'lte', value: b };
  const goals: CampaignGoal[] = [{ metric: 'won', op: 'gte', value: 1 }, { metric: 'moves', op: 'lte', value: a }, third];
  const winRate = wins.length / Math.max(1, runs);
  return {
    goals,
    winRate,
    summary: [`srednji bot pobijedi ${Math.round(winRate * 100)} %`, `potezi ${q(moves, 0.2)}–${q(moves, 0.8)}`, stars ? `zvijezde ${q(wins.map((w) => w.stars), 0.5)}/${stars}` : 'bez zvijezda'],
  };
}

/**
 * Saće (PLAN A18.2): uslov pobjede je cilj nivoa (bodovi, redovi, med, cvijeće, prepreke), a ciljevi za
 * zvjezdice su bodovi, malo komada (samo uz ispunjen cilj), niz, med i prazna tabla iz bot partija.
 */
export function suggestHexaGoals(rules: HexaRules, runs = 40, seedPrefix = 'cal-hexa', opts: GoalMixOptions = {}): GoalSuggestion {
  const res = Array.from({ length: runs }, (_, i) => playHexaBot(rules, `${seedPrefix}-${i}`, { maxMoves: 400 }).result).filter((x): x is NonNullable<typeof x> => !!x);
  const won = res.filter((x) => x.targetReached);
  const winRate = won.length / Math.max(1, runs);
  const enough = won.length >= runs * 0.2;
  // za "najviše N komada" dovoljno je i manje pobjeda (teži nivoi sa preprekama)
  const someWins = won.length >= Math.max(3, runs * 0.1);
  const t = rules.target;
  const makers: Record<string, Maker> = {
    score: (p) => (t.score > 0 ? null : gte('score', down(q(res.map((x) => x.score), p), 50))),
    pieces: (p) => {
      if (!enough && !someWins) return null;
      const v = q(won.map((x) => x.placed), 1 - p);
      return v > 3 ? lte('placed', v) : null;
    },
    combo: (p) => {
      const v = q(res.map((x) => x.maxCombo), p);
      return v >= 2 ? gte('maxCombo', v) : null;
    },
    // jači niz: bar 3 zaredom (zadnja zvjezdica), kad ga bot dostigne u bar četvrtini partija
    combo3: () => (q(res.map((x) => x.maxCombo), 0.75) >= 3 ? gte('maxCombo', 3) : null),
    lines: (p) => (t.lines > 0 ? null : gte('lines', Math.max(2, q(res.map((x) => x.lines), p)))),
    honey: (p) => {
      if (t.honey > 0) return null;
      const v = q(res.map((x) => x.honeyCollected), p);
      return v >= 2 ? gte('honeyCollected', v) : null;
    },
  };
  const combos = [
    ['score', 'pieces', 'combo'],
    ['lines', 'combo', 'pieces'],
    ['honey', 'score', 'pieces'],
    ['score', 'combo', 'lines'],
    ['pieces', 'score', 'combo'],
    ['combo', 'pieces', 'score'],
    ['score', 'combo', 'combo3'],
    ['honey', 'combo', 'score'],
  ];
  let goals = mix(makers, combos, opts);
  // rezerva bez tri ista cilja: bodovi, niz, viši bodovi
  if (goals.length === 3 && goals.every((g) => g.metric === 'score')) {
    const c = makers.combo!(0.5);
    if (c) goals = [goals[0]!, c, goals[2]!];
  }
  for (let i = 1; i < goals.length; i++) {
    const a = goals[i - 1]!;
    const b = goals[i]!;
    if (a.metric === b.metric && a.op === b.op && b.value <= a.value && a.op === 'gte') goals[i] = { ...b, value: a.value + (a.metric === 'score' ? 50 : 1) };
  }
  if (opts.twist === 'star' && !goals.some((g, i) => i !== 1 && g.metric === 'placed')) {
    const many = Math.ceil(q(res.map((x) => x.placed), 0.5) * 1.1);
    goals = withTwist(goals, gte('placed', Math.max(8, many)));
  }
  const win: CampaignGoal[] = [];
  if (t.obstacles) win.push(lte('obstaclesLeft', 0));
  if (t.flowers) win.push(lte('flowersLeft', 0));
  if (t.honey > 0) win.push(gte('honeyCollected', t.honey));
  if (t.lines > 0) win.push(gte('lines', t.lines));
  if (t.score > 0) win.push(gte('score', t.score));
  return {
    ...(win.length ? { win } : {}),
    winRate,
    goals,
    summary: [`bot pobijedi u ${pct(winRate)} partija (${runs})`, `p50 komada: ${q(res.map((x) => x.placed), 0.5)}, p50 redova: ${q(res.map((x) => x.lines), 0.5)}`],
  };
}

/**
 * Iks-oks (PLAN A18.4): "igrač" je srednji bot na mjestu 0 (X), protivnik bot nivoa. Klasik bez spužve se protiv
 * pametnog bota često završi neriješeno, pa je tada uslov pobjede "ne izgubi", a pobjeda je zvjezdica.
 * Zagonetka (početne figure) traži pobjedu u n poteza (`puzzle`). Ostali načini: pobjeda, malo poteza, pa
 * osvojene male table (Tabla u tabli), pokrivene figure (Babuške) ili još manje poteza.
 */
export function suggestTictacGoals(rules: TictacRules, runs = 16, seedPrefix = 'cal-tictac', puzzle?: number): GoalSuggestion & { win?: CampaignGoal[] } {
  if (puzzle) return { goals: [{ metric: 'won', op: 'gte', value: 1 }, { metric: 'moves', op: 'lte', value: puzzle + 1 }, { metric: 'moves', op: 'lte', value: puzzle }], winRate: 1, summary: [`zagonetka u ${puzzle}`] };
  const wins: { moves: number; boards: number; covers: number }[] = [];
  let draws = 0;
  for (let i = 0; i < runs; i++) {
    const g = playTictacBots(rules, `${seedPrefix}-${i}`, ['medium', rules.opponents.level]);
    if (g.result.draw) draws++;
    else if (g.result.winner === 0) wins.push({ moves: g.result.moves[0] ?? 0, boards: g.result.boards[0] ?? 0, covers: g.result.covers[0] ?? 0 });
  }
  const q = (xs: number[], p: number) => {
    if (!xs.length) return 0;
    const s = [...xs].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))]!;
  };
  const moves = wins.map((w) => w.moves);
  const winRate = wins.length / Math.max(1, runs);
  const summary = [`srednji bot pobijedi ${Math.round(winRate * 100)} %, neriješeno ${Math.round((draws / Math.max(1, runs)) * 100)} %`, `potezi ${q(moves, 0.2)}–${q(moves, 0.8)}`];
  const won: CampaignGoal = { metric: 'won', op: 'gte', value: 1 };
  if (rules.mode === 'classic' && !rules.fade) {
    // ★ pobjeda, ★ pobjeda u najviše 4 poteza, ★ u najviše 3 (najkraće moguće)
    return { win: [{ metric: 'lost', op: 'lte', value: 0 }], goals: [won, { metric: 'moves', op: 'lte', value: 4 }, { metric: 'moves', op: 'lte', value: 3 }], winRate, summary };
  }
  // čovjek treba više poteza od bota; pragovi iznad bot poteza
  const minMoves = rules.mode === 'ultimate' ? 12 : 3;
  const some = wins.length >= 3;
  const a = some ? Math.max(minMoves + 3, Math.round(q(moves, 0.7) * 1.4) + 2) : rules.mode === 'ultimate' ? 40 : 10;
  const b = some ? Math.max(minMoves + 1, Math.min(a - 2, Math.round(q(moves, 0.35) * 1.15) + 1)) : rules.mode === 'ultimate' ? 30 : 7;
  let third: CampaignGoal = { metric: 'moves', op: 'lte', value: b };
  if (rules.mode === 'ultimate') third = { metric: 'boards', op: 'gte', value: Math.max(3, Math.min(5, q(wins.map((w) => w.boards), 0.5) || 3)) };
  else if (rules.mode === 'nesting' && some && q(wins.map((w) => w.covers), 0.5) > 0) third = { metric: 'covers', op: 'gte', value: Math.max(1, Math.min(3, q(wins.map((w) => w.covers), 0.5))) };
  return { goals: [won, { metric: 'moves', op: 'lte', value: a }, third], winRate, summary };
}
