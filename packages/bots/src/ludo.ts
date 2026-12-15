import { createRng } from '@peakspin/rng';
import type { LudoRules } from '@peakspin/rules-schema';
import {
  IN_BASE,
  LudoEngine,
  absField,
  boardOf,
  ludoCaptures,
  ludoMoves,
  ludoTarget,
  type LudoAction,
  type LudoResult,
  type LudoState,
} from '@peakspin/engine-ludo';

/** Težina bota za Ne ljuti se (PLAN A16.8). */
export type LudoBotLevel = 'easy' | 'medium' | 'hard';

/**
 * Koliko tuđih figura može stati na apsolutno polje sljedećim bacanjem (1–6 polja iza njega),
 * plus izlazak iz kolibe kad je polje tuđi start. Figure koje bi tim brojem već ušle u kućicu se ne broje.
 */
export function ludoDanger(s: LudoState, seat: number, field: number): number {
  const b = boardOf(s);
  let danger = 0;
  s.pieces.forEach((ps, other) => {
    if (other === seat || s.resigned[other] || s.finished.includes(other)) return;
    const color = s.colors[other]!;
    // izlazak na šesticu: jedna prijetnja po protivniku, ma koliko figura čeka u kolibi
    if (ps.some((p) => p === IN_BASE) && absField(b, color, 0) === field) danger += 0.5;
    for (const p of ps) {
      if (p < 0 || p >= b.track) continue;
      for (let d = 1; d <= 6; d++) {
        const q = p + d;
        if (q >= b.track) break;
        if (absField(b, color, q) === field) danger += 1;
      }
    }
  });
  return danger;
}

/** Ocjena poteza za srednjeg i teškog bota (veće = bolje). */
function scoreMove(s: LudoState, seat: number, piece: number, d: number, level: LudoBotLevel): number {
  const b = boardOf(s);
  const color = s.colors[seat]!;
  const from = s.pieces[seat]![piece]!;
  const to = ludoTarget(s, seat, piece, d)!;
  const victim = ludoCaptures(s, seat, to);
  if (level === 'medium') {
    // jednostavan redoslijed: jedi, izađi, uđi u kućicu, bježi iz opasnosti, pa figura koja je najdalje
    let score = to;
    if (victim) score += 1000 + s.pieces[victim.seat]![victim.piece]!;
    if (from === IN_BASE) score += 600;
    if (to >= b.track && from < b.track) score += 500;
    if (from >= 0 && from < b.track && ludoDanger(s, seat, absField(b, color, from)) > 0) score += 200;
    return score;
  }
  // težak: dobitak napretka, vrijednost pojedene figure, rizik na novom i starom polju
  let score = (from === IN_BASE ? 8 : to - from) * 1.0;
  if (victim) score += 30 + s.pieces[victim.seat]![victim.piece]! * 1.2;
  if (from === IN_BASE) score += 18;
  if (to >= b.track) score += from < b.track ? 26 + from * 0.4 : 2;
  else {
    const risk = ludoDanger(s, seat, absField(b, color, to));
    score -= risk * (6 + to * 0.45);
  }
  if (from >= 0 && from < b.track) {
    const riskNow = ludoDanger(s, seat, absField(b, color, from));
    score += riskNow * (5 + from * 0.45);
  }
  // ne ostavljaj figuru na svom startu dok čekaju druge u kolibi
  if (from === 0 && s.pieces[seat]!.some((p) => p === IN_BASE)) score += 4;
  return score;
}

/** Figura koju bot pomjera za tekuće bacanje (faza move). Lak bot bira slučajno, ali deterministički. */
export function ludoBotMove(s: LudoState, level: LudoBotLevel, botSeed = s.seed): number {
  const seat = s.current;
  const d = s.dice!;
  const moves = ludoMoves(s, seat, d);
  if (moves.length === 0) throw new Error('bot: nema poteza');
  if (moves.length === 1) return moves[0]!;
  if (level === 'easy') return createRng(botSeed, 'ludo-bot', s.rollCount, seat).pick(moves);
  let best = moves[0]!;
  let bestScore = -Infinity;
  for (const piece of moves) {
    const sc = scoreMove(s, seat, piece, d, level);
    if (sc > bestScore) {
      bestScore = sc;
      best = piece;
    }
  }
  return best;
}

/** Sljedeća akcija bota na potezu (baci ili pomjeri). */
export function ludoBotAction(s: LudoState, level: LudoBotLevel, at: number, botSeed?: string): LudoAction {
  const seat = s.current;
  if (s.phase === 'roll') return { type: 'roll', at, seat };
  return { type: 'move', at, seat, piece: ludoBotMove(s, level, botSeed) };
}

export interface LudoBotGame {
  state: LudoState;
  actions: LudoAction[];
  result: LudoResult;
}

/** Cijela partija u kojoj sva mjesta igraju botovi (testovi, simulacija, pragovi kampanje). */
export function playLudoBots(rules: LudoRules, seed: string, colors: number[], levels: LudoBotLevel[], msPerAction = 800): LudoBotGame {
  let state = LudoEngine.createGame({ rules, seed, setup: { colors } });
  const actions: LudoAction[] = [];
  const apply = (a: LudoAction) => {
    const r = LudoEngine.applyAction(state, a);
    if (!r.ok) throw new Error(`Bot je napravio nedozvoljen potez: ${r.error.code}`);
    state = r.state;
    actions.push(a);
  };
  apply({ type: 'start', at: 0 });
  let at = 0;
  for (let guard = 0; state.status === 'playing'; guard++) {
    if (guard > 20_000) throw new Error('bot: partija ne završava');
    at += msPerAction;
    apply(ludoBotAction(state, levels[state.current] ?? 'medium', at));
  }
  return { state, actions, result: LudoEngine.getResult(state)! };
}
