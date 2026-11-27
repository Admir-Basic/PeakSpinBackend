import { createRng } from '@peakspin/rng';
import type { KockiceRules } from '@peakspin/rules-schema';
import { KockiceEngine, bestKeep, type KockiceAction, type KockiceResult, type KockiceState } from '@peakspin/engine-kockice';
import type { BotRun } from './peaks';

export interface KockiceBotOptions {
  /** prosječno vrijeme po bacanju (ms) */
  msPerMove?: number;
  botSeed?: string;
  /** upiši kad bodovi poteza dostignu ovoliko (više = hrabriji bot) */
  bankAt?: number;
}

/**
 * Jednostavan bot: uvijek izdvoji najbolje kocke; upiše kad ima bar `bankAt` bodova poteza ili kad bi
 * za sljedeće bacanje ostale 1–2 kocke (velik rizik pada). Svaki potez je ispravan.
 */
export function playKockice(rules: KockiceRules, seed: string, opts: KockiceBotOptions = {}): BotRun<KockiceAction, KockiceState, KockiceResult> {
  const msPerMove = opts.msPerMove ?? 1500;
  const bankAt = opts.bankAt ?? 350;
  const rng = createRng(opts.botSeed ?? seed, 'bot');
  let state = KockiceEngine.createGame({ rules, seed, setup: {} });
  const actions: KockiceAction[] = [];
  const apply = (a: KockiceAction) => {
    const r = KockiceEngine.applyAction(state, a);
    if (!r.ok) throw new Error(`Bot je napravio nedozvoljen potez: ${r.error.code}`);
    state = r.state;
    actions.push(a);
  };
  apply({ type: 'start', at: 0 });
  let at = 0;
  while (state.status === 'playing') {
    at += Math.round(msPerMove * (0.6 + rng.next() * 0.8));
    if (at >= state.timeLimitMs) {
      apply({ type: 'tick', at: state.timeLimitMs });
      break;
    }
    if (state.phase === 'awaitRoll') {
      apply({ type: 'roll', at, keep: [] });
      continue;
    }
    const best = bestKeep(state.dice, rules.scoring)!;
    const turnPoints = state.turnPoints + best.points;
    const left = state.dice.length - best.keep.length;
    const opening = state.total === 0 && turnPoints < rules.turns.openingMin;
    // sve kocke boduju (vruće kocke) = sigurno baci ponovo
    const bank = !opening && left > 0 && (turnPoints >= bankAt || left <= 2);
    apply({ type: bank ? 'bank' : 'roll', at, keep: best.keep });
  }
  return { actions, state, result: KockiceEngine.getResult(state)! };
}
