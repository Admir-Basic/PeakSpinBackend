import { HEX_SHAPES, HexaEngine, HOLE, ICE, geometryOf, hexCanPlaceAnywhere, hexPlacements, isHexObstacle, type HexaAction, type HexaResult, type HexaState } from '@peakspin/engine-hexa';
import type { HexaRules } from '@peakspin/rules-schema';

export interface HexaPlacement {
  slot: number;
  cell: number;
  score: number;
}

const BIG = ['i4e', 'i4se', 'i4sw', 'rh1', 'rh2', 'rh3'].map((id) => HEX_SHAPES.findIndex((s) => s.id === id)).filter((i) => i >= 0);

/**
 * Ocjena table poslije postavljanja: bodovi, kazna za usamljena prazna polja (okružena sa 5–6 zauzetih),
 * neravne ivice i manjak mjesta za velike komade; u kampanji prepreke i cvijeće koje čeka.
 */
function evaluate(state: HexaState, gained: number): number {
  const g = geometryOf(state.rules);
  const { board } = state;
  let lonely = 0;
  let edges = 0;
  let empty = 0;
  const filled = (i: number) => i < 0 || board[i] !== 0;
  for (let i = 0; i < board.length; i++) {
    const c = board[i]!;
    if (c === HOLE) continue;
    const nb = g.neighbors[i]!;
    if (c === 0) {
      empty++;
      const n = nb.filter(filled).length;
      if (n >= 5) lonely += n === 6 ? 2 : 1;
    }
    // ivice: samo prema E, SE, SW (svaki par jednom)
    for (let d = 0; d < 3; d++) {
      const j = nb[d]!;
      if (j >= 0 && (c === 0) !== (board[j] === 0)) edges++;
    }
  }
  const bigRoom = BIG.filter((s) => hexCanPlaceAnywhere(g, board, s)).length;
  let obstacles = 0;
  let near = 0;
  for (let i = 0; i < board.length; i++) {
    if (!isHexObstacle(board[i]!)) continue;
    obstacles += board[i] === ICE ? 2 : 1;
    for (const li of g.linesOf[i]!) for (const j of g.lines[li]!.cells) if (board[j] !== 0) near++;
  }
  return gained + empty * 0.6 - lonely * 6 - edges * 0.7 + bigRoom * 4 - obstacles * 22 + near * 0.6 - state.flowers.length * 8;
}

/** Najbolje postavljanje jednog komada iz ladice (pohlepno, jedan potez unaprijed). */
export function bestHexaPlacement(state: HexaState): HexaPlacement | null {
  if (state.status !== 'playing') return null;
  const g = geometryOf(state.rules);
  let best: HexaPlacement | null = null;
  state.tray.forEach((p, slot) => {
    if (!p) return;
    for (const cell of hexPlacements(g, state.board, p.shape)) {
      const r = HexaEngine.applyAction(state, { type: 'place', at: state.nowMs, slot, cell });
      if (!r.ok) continue;
      const ended = r.state.status !== 'ended' ? 0 : r.state.endReason === 'target' ? 100_000 : -1000;
      const score = evaluate(r.state, r.state.score - state.score) + ended;
      if (!best || score > best.score) best = { slot, cell, score };
    }
  });
  return best;
}

/** Bot odigra partiju do kraja (najviše `maxMoves` postavljanja); vrijeme ide `stepMs` po potezu. */
export function playHexaBot(rules: HexaRules, seed: string, opts: { maxMoves?: number; stepMs?: number } = {}): { actions: HexaAction[]; state: HexaState; result: HexaResult | null } {
  const maxMoves = opts.maxMoves ?? 2000;
  const step = opts.stepMs ?? 800;
  let state = HexaEngine.createGame({ rules, seed, setup: {} });
  const actions: HexaAction[] = [{ type: 'start', at: 0 }];
  let r = HexaEngine.applyAction(state, actions[0]!);
  if (!r.ok) throw new Error(r.error.code);
  state = r.state;
  let at = 0;
  for (let n = 0; n < maxMoves && state.status === 'playing'; n++) {
    const p = bestHexaPlacement(state);
    if (!p) {
      if (state.stuck) {
        const a: HexaAction = { type: 'finish', at: at + 1 };
        r = HexaEngine.applyAction(state, a);
        if (r.ok) {
          actions.push(a);
          state = r.state;
        }
      }
      break;
    }
    at += step;
    const a: HexaAction = { type: 'place', at, slot: p.slot, cell: p.cell };
    r = HexaEngine.applyAction(state, a);
    if (!r.ok) throw new Error(r.error.code);
    actions.push(a);
    state = r.state;
  }
  if (state.status === 'playing') {
    const a: HexaAction = { type: 'forfeit', at: at + 1 };
    r = HexaEngine.applyAction(state, a);
    if (r.ok) {
      actions.push(a);
      state = r.state;
    }
  }
  return { actions, state, result: HexaEngine.getResult(state) };
}
