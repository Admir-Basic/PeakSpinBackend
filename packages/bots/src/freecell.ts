import { createRng } from '@peakspin/rng';
import type { FreeCellRules } from '@peakspin/rules-schema';
import { FreeCellEngine, legalMoves, rankOf, suitOf, type FreeCellAction, type FreeCellResult, type FreeCellState } from '@peakspin/engine-freecell';
import type { BotRun } from './peaks';

export interface FreeCellBotOptions {
  /** prosječno vrijeme po potezu (ms) */
  msPerMove?: number;
  botSeed?: string;
  /** najviše poteza prije odustajanja (bot ne smije vrtiti u krug) */
  maxMoves?: number;
  /** pretraga rješenja prije igre (default uključena) i njen budžet čvorova */
  search?: boolean;
  searchBudget?: number;
}

const key = (s: FreeCellState) => `${s.cols.map((c) => c.join('.')).join('|')}#${[...s.cells].sort().join('.')}`;

/** Sljedeća karta koju kuća čeka za taj znak. */
const needed = (s: FreeCellState, card: number) => rankOf(card) === s.home[suitOf(card)]! + 1;

/**
 * Bot: prvo traži rješenje (`planFreeCell`); ako ga ne nađe, igra pohlepno: kuća prvo, pa potez koji otkriva kartu za kuću, pa slaganje nizova; ćelija i prazna kolona
 * su skupe. Ne ponavlja stanje koje je već vidio. Ne rješava svaku partiju, ali svaki potez je ispravan.
 */
/**
 * Pretraga rješenja (best-first): stanja se rangiraju po karata van kuće, zauzetim ćelijama i kartama koje
 * leže preko manjih (blokade), plus mala cijena dubine. Vrijeme se ne pomjera (`at` isti), jer tabla ne zavisi
 * od vremena; pronađeni potezi se poslije odigraju sa pravim `at`. Vraća poteze ili null (nema rješenja u budžetu).
 */
export function planFreeCell(start: FreeCellState, budget = 25_000): Extract<FreeCellAction, { type: 'move' }>[] | null {
  type Node = { s: FreeCellState; path: Extract<FreeCellAction, { type: 'move' }>[]; f: number };
  const h = (s: FreeCellState) => {
    let blocked = 0;
    for (const col of s.cols) {
      let min = 14;
      for (const c of col) {
        const r = rankOf(c);
        if (r > min) blocked++;
        min = Math.min(min, r);
      }
    }
    const home = s.home.reduce((a, b) => a + b, 0);
    return (52 - home) * 6 + blocked * 3 + s.cells.filter((c) => c !== null).length * 2;
  };
  // binarni heap po f
  const heap: Node[] = [];
  const push = (n: Node) => {
    heap.push(n);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p]!.f <= heap[i]!.f) break;
      [heap[p], heap[i]] = [heap[i]!, heap[p]!];
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0]!;
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < heap.length && heap[l]!.f < heap[m]!.f) m = l;
        if (r < heap.length && heap[r]!.f < heap[m]!.f) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i]!, heap[m]!];
        i = m;
      }
    }
    return top;
  };
  const seen = new Set<string>([key(start)]);
  push({ s: start, path: [], f: h(start) });
  for (let n = 0; n < budget && heap.length; n++) {
    const cur = pop();
    if (cur.s.status === 'ended') {
      if (cur.s.endReason === 'solved') return cur.path;
      continue;
    }
    for (const m of legalMoves(cur.s)) {
      const r = FreeCellEngine.applyAction(cur.s, { ...m, at: cur.s.nowMs });
      if (!r.ok) continue;
      if (r.state.status === 'ended' && r.state.endReason === 'solved') return [...cur.path, m];
      const k = key(r.state);
      if (seen.has(k)) continue;
      seen.add(k);
      push({ s: r.state, path: [...cur.path, m], f: h(r.state) + (cur.path.length + 1) * 0.5 });
    }
  }
  return null;
}

export function playFreeCell(rules: FreeCellRules, seed: string, opts: FreeCellBotOptions = {}): BotRun<FreeCellAction, FreeCellState, FreeCellResult> {
  const msPerMove = opts.msPerMove ?? 2500;
  const maxMoves = opts.maxMoves ?? 400;
  const rng = createRng(opts.botSeed ?? seed, 'bot');
  let state = FreeCellEngine.createGame({ rules, seed, setup: {} });
  const actions: FreeCellAction[] = [];
  const apply = (a: FreeCellAction) => {
    const r = FreeCellEngine.applyAction(state, a);
    if (!r.ok) throw new Error(`Bot je napravio nedozvoljen potez: ${r.error.code}`);
    state = r.state;
    actions.push(a);
  };
  const seen = new Set<string>();

  apply({ type: 'start', at: 0 });
  let at = 0;
  // prvo pokušaj naći cijelo rješenje; ako ga ima, odigraj ga sa ljudskim tempom
  const plan = opts.search === false ? null : planFreeCell(state, opts.searchBudget);
  if (plan) {
    for (const m of plan) {
      at += Math.round(msPerMove * (0.6 + rng.next() * 0.8));
      if (at >= state.timeLimitMs || state.status !== 'playing') break;
      apply({ ...m, at });
    }
  }
  while (state.status === 'playing') {
    at += Math.round(msPerMove * (0.6 + rng.next() * 0.8));
    if (at >= state.timeLimitMs || actions.length > maxMoves) {
      apply(at >= state.timeLimitMs ? { type: 'tick', at: state.timeLimitMs } : { type: 'forfeit', at });
      break;
    }
    seen.add(key(state));
    let best: FreeCellAction | null = null;
    let bestScore = -Infinity;
    for (const m of legalMoves({ ...state, nowMs: at })) {
      const r = FreeCellEngine.applyAction(state, { ...m, at });
      if (!r.ok || seen.has(key(r.state))) continue;
      const count = m.count ?? 1;
      let score = rng.next();
      if (m.to.kind === 'home') score += 100;
      score += r.events.filter((e) => e.type === 'homed').length * 60;
      if (m.from.kind === 'col') {
        const col = state.cols[m.from.i]!;
        const below = col[col.length - count - 1];
        if (below !== undefined && needed(state, below)) score += 40;
        if (count === col.length) score += m.to.kind === 'col' && state.cols[m.to.i]!.length === 0 ? -80 : 15;
      }
      if (m.from.kind === 'cell' && m.to.kind === 'col') score += 30;
      if (m.to.kind === 'cell') score -= 25;
      if (m.to.kind === 'col' && state.cols[m.to.i]!.length === 0) score -= 15;
      if (m.to.kind === 'col' && state.cols[m.to.i]!.length > 0) score += count * 3;
      if (score > bestScore) [best, bestScore] = [{ ...m, at }, score];
    }
    if (!best) {
      apply({ type: 'forfeit', at });
      break;
    }
    apply(best);
  }
  return { actions, state, result: FreeCellEngine.getResult(state)! };
}
