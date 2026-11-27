import { createRng } from '@peakspin/rng';
import type { SpiderRules } from '@peakspin/rules-schema';
import { SpiderEngine, canDeal, legalMoves, runLength, type SpiderAction, type SpiderResult, type SpiderState } from '@peakspin/engine-spider';
import type { BotRun } from './peaks';

export interface SpiderBotOptions {
  msPerMove?: number;
  botSeed?: string;
  maxMoves?: number;
}

const key = (s: SpiderState) => s.cols.map((c, i) => `${s.hidden[i]}:${c.join('.')}`).join('|') + `#${s.stock.length}`;

/**
 * Pohlepni bot: potez koji otkriva kartu ili gradi niz iste boje je najbolji, pa ostali potezi na kartu;
 * prazna kolona samo kad nešto otkriva; dijeli kad nema dobrog poteza. Ne ponavlja viđeno stanje.
 */
export function playSpider(rules: SpiderRules, seed: string, opts: SpiderBotOptions = {}): BotRun<SpiderAction, SpiderState, SpiderResult> {
  const msPerMove = opts.msPerMove ?? 2000;
  const maxMoves = opts.maxMoves ?? 500;
  const rng = createRng(opts.botSeed ?? seed, 'bot');
  let state = SpiderEngine.createGame({ rules, seed, setup: {} });
  const actions: SpiderAction[] = [];
  const seen = new Set<string>();
  const apply = (a: SpiderAction) => {
    const r = SpiderEngine.applyAction(state, a);
    if (!r.ok) throw new Error(`Bot je napravio nedozvoljen potez: ${r.error.code}`);
    state = r.state;
    actions.push(a);
  };
  apply({ type: 'start', at: 0 });
  let at = 0;
  for (let n = 0; n < maxMoves && state.status === 'playing'; n++) {
    at += Math.round(msPerMove * (0.6 + rng.next() * 0.8));
    if (at >= state.timeLimitMs) {
      apply({ type: 'tick', at: state.timeLimitMs });
      break;
    }
    seen.add(key(state));
    let best: { a: SpiderAction; score: number } | null = null;
    for (const m of legalMoves(state)) {
      const r = SpiderEngine.applyAction(state, { ...m, at });
      if (!r.ok || seen.has(key(r.state))) continue;
      const src = state.cols[m.from]!;
      const dst = state.cols[m.to]!;
      const count = m.count ?? 1;
      let score = 0;
      if (r.events.some((e) => e.type === 'runCompleted')) score += 1000;
      if (r.events.some((e) => e.type === 'revealed')) score += 100;
      if (dst.length > 0) {
        const sameSuit = state.suit[dst[dst.length - 1]!] === state.suit[src[src.length - count]!];
        score += sameSuit ? 60 : 20;
        // cijeli niz koji već leži na istoj boji nema smisla seliti
        if (count === runLength(state, src, state.hidden[m.from]!) && src.length - count > state.hidden[m.from]!) score -= 15;
      } else if (count === src.length - state.hidden[m.from]! && state.hidden[m.from] === 0) continue; // cijela kolona u praznu
      else score += 5;
      score += count;
      if (!best || score > best.score) best = { a: { ...m, at }, score };
    }
    if (best && best.score >= 20) apply(best.a);
    else if (!canDeal(state)) apply({ type: 'deal', at });
    else if (best) apply(best.a);
    else break;
  }
  if (state.status === 'playing') apply({ type: 'forfeit', at: Math.min(at + 1, state.timeLimitMs - 1) });
  return { actions, state, result: SpiderEngine.getResult(state)! };
}
