import { createRng } from '@peakspin/rng';
import { WILD_SYMBOL_ID, type SpinYambRules } from '@peakspin/rules-schema';
import { SpinYambEngine, availableCombinations, pickPoints, type SpinYambAction, type SpinYambResult, type SpinYambState } from '@peakspin/engine-spinyamb';
import type { BotRun } from './peaks';

export interface SpinYambBotOptions {
  /** trajanje animacije vrtnje + reakcija (ms) */
  msPerSpin?: number;
  /** vrijeme za odluku: hold ili upis (ms) */
  msPerDecision?: number;
  /** upiši odmah ako najbolja kombinacija vrijedi bar ovoliko (sa umanjenjem) */
  pickThreshold?: number;
  /** pauza između rundi (ms), kao u multiplayeru */
  intermissionMs?: number;
  botSeed?: string;
  /** stream rolni (utrka: 'shared', solo u aplikaciji: 'solo') */
  streamKey?: string;
}

/** Koje rolne zadržati: najčešći simbol (+ wild), ili različite ako se ide na kentu. */
function chooseHolds(s: SpinYambState): boolean[] {
  const reels = s.reels as string[];
  const counts = new Map<string, number>();
  for (const r of reels) if (r !== WILD_SYMBOL_ID) counts.set(r, (counts.get(r) ?? 0) + 1);
  const [topSym, topCount] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] ?? ['', 0];
  const straightOpen = !s.usedCombos.includes('straight') && s.rules.combinations.some((c) => c.type === 'allDifferent' && c.enabled);
  if (topCount <= 1 && straightOpen) {
    // sve različite osim jedne: zadrži po jednu od svakog
    const seen = new Set<string>();
    return reels.map((r) => (seen.has(r) ? false : (seen.add(r), true)));
  }
  return reels.map((r) => r === topSym || r === WILD_SYMBOL_ID);
}

/**
 * Jednostavan bot: vrti, zadržava najčešći simbol, upisuje kad je kombinacija
 * dovoljno vrijedna ili kad nema više vrtnji. Služi za podešavanje ciljeva rundi.
 */
export function playSpinYamb(rules: SpinYambRules, seed: string, opts: SpinYambBotOptions = {}): BotRun<SpinYambAction, SpinYambState, SpinYambResult> {
  const msPerSpin = opts.msPerSpin ?? 1800;
  const msPerDecision = opts.msPerDecision ?? 700;
  const pickThreshold = opts.pickThreshold ?? 100_000;
  const intermissionMs = opts.intermissionMs ?? 10_000;
  const rng = createRng(opts.botSeed ?? seed, 'bot');
  const jitter = (ms: number) => Math.round(ms * (0.7 + rng.next() * 0.6));

  let state = SpinYambEngine.createGame({ rules, seed, setup: { streamKey: opts.streamKey ?? 'shared' } });
  const actions: SpinYambAction[] = [];
  let at = 0;
  const apply = (a: SpinYambAction) => {
    const r = SpinYambEngine.applyAction(state, a);
    if (!r.ok) throw new Error(`Bot je napravio nedozvoljen potez: ${r.error.code}`);
    state = r.state;
    actions.push(a);
  };

  apply({ type: 'start', at: 0 });
  while (state.status === 'playing') {
    if (state.phase === 'roundOver') {
      at += intermissionMs;
      apply({ type: 'nextRound', at });
      continue;
    }
    if (state.phase === 'awaitingSpin') {
      at += jitter(msPerDecision);
      apply({ type: 'spin', at });
      continue;
    }
    // phase 'rolled'
    at += jitter(msPerSpin);
    const options = availableCombinations(state)
      .map((c) => ({ c, pts: pickPoints(rules, c, state.rollsThisTurn).points }))
      .sort((a, b) => b.pts - a.pts);
    const lastRoll = state.rollsThisTurn >= rules.rolls.maxRolls;
    const best = options[0];
    if (best && (lastRoll || best.pts >= pickThreshold)) {
      apply({ type: 'pick', at, comboId: best.c.id });
      continue;
    }
    if (lastRoll) {
      apply({ type: 'tick', at }); // nema opcija; engine bi već završio rundu
      continue;
    }
    // hold pa vrtnja
    const want = rules.hold.enabled && !state.holdLocked ? chooseHolds(state) : state.held.map(() => false);
    let heldCount = state.held.filter(Boolean).length;
    for (let i = 0; i < want.length; i++) {
      if (want[i] === state.held[i]) continue;
      if (want[i] && heldCount >= rules.hold.maxHeldReels) continue;
      apply({ type: 'toggleHold', at, reel: i });
      if (state.status !== 'playing' || state.phase !== 'rolled') break;
      heldCount += want[i] ? 1 : -1;
    }
    if (state.status !== 'playing' || state.phase !== 'rolled') continue;
    if (state.held.every(Boolean)) {
      // sve zadržano (npr. jamb u nastajanju): upiši najbolje što ima
      if (best) apply({ type: 'pick', at, comboId: best.c.id });
      else apply({ type: 'toggleHold', at, reel: 0 });
      continue;
    }
    at += jitter(msPerDecision);
    apply({ type: 'spin', at });
  }
  return { actions, state, result: SpinYambEngine.getResult(state)! };
}
