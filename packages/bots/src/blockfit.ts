import { BlockFitEngine, ICE, SHAPES, canPlaceAnywhere, isObstacle, placements, type BlockFitAction, type BlockFitResult, type BlockFitState } from '@peakspin/engine-blockfit';
import type { BlockFitRules } from '@peakspin/rules-schema';

export interface BlockFitPlacement {
  slot: number;
  x: number;
  y: number;
  score: number;
}

/**
 * Ocjena table poslije postavljanja (PLAN A17.4): bodovi i očišćene linije, a kazna za usamljena prazna polja
 * (nijedan komad ih ne puni lako), neravne ivice i manjak mjesta za velike komade (3 × 3, linija od 5).
 */
function evaluate(state: BlockFitState, gained: number): number {
  const { board, size } = state;
  let lonely = 0;
  let edges = 0;
  let empty = 0;
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= size || y >= size ? 1 : board[y * size + x]!);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const c = at(x, y);
      if (c === 0) {
        empty++;
        const n = (at(x - 1, y) ? 1 : 0) + (at(x + 1, y) ? 1 : 0) + (at(x, y - 1) ? 1 : 0) + (at(x, y + 1) ? 1 : 0);
        if (n >= 3) lonely += n === 4 ? 2 : 1;
      }
      if (x + 1 < size && (c === 0) !== (at(x + 1, y) === 0)) edges++;
      if (y + 1 < size && (c === 0) !== (at(x, y + 1) === 0)) edges++;
    }
  // mjesto za velike komade
  const big = ['o3', 'i5h', 'i5v'].map((id) => SHAPES.findIndex((s) => s.id === id)).filter((i) => i >= 0);
  const bigRoom = big.filter((i) => canPlaceAnywhere(board, size, i)).length;
  // kampanja: svaka prepreka manje vrijedi (led, zlato, ključ, bomba), a bomba koja otkucava još više
  // led treba dva čišćenja, pa vrijedi duplo; svaka kocka u liniji sa preprekom malo pomaže (linija se puni)
  let obstacles = 0;
  for (let i = 0; i < board.length; i++) if (isObstacle(board[i]!)) obstacles += board[i] === ICE ? 2 : 1;
  let near = 0;
  if (obstacles > 0)
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        if (!isObstacle(board[y * size + x]!)) continue;
        for (let k = 0; k < size; k++) near += (board[y * size + k] ? 1 : 0) + (board[k * size + x] ? 1 : 0);
      }
  const obstaclePenalty = obstacles * 25 - near * 0.8 + (state.bombLeft !== null ? 60 / Math.max(1, state.bombLeft) : 0);
  return gained * 1.0 + empty * 0.6 - lonely * 6 - edges * 0.8 + bigRoom * 6 - obstaclePenalty;
}

/** Najbolje postavljanje jednog komada iz ladice (pohlepno, jedan potez unaprijed). */
export function bestBlockFitPlacement(state: BlockFitState): BlockFitPlacement | null {
  if (state.status !== 'playing') return null;
  let best: BlockFitPlacement | null = null;
  state.tray.forEach((p, slot) => {
    if (!p) return;
    for (const { x, y } of placements(state.board, state.size, p.shape)) {
      const r = BlockFitEngine.applyAction(state, { type: 'place', at: state.nowMs, slot, x, y });
      if (!r.ok) continue;
      const ended = r.state.status !== 'ended' ? 0 : r.state.endReason === 'target' ? 100_000 : -1000;
      const score = evaluate(r.state, r.state.score - state.score) + ended;
      if (!best || score > best.score) best = { slot, x, y, score };
    }
  });
  return best;
}

/** Bot odigra partiju do kraja (najviše `maxMoves` postavljanja); vrijeme ide `stepMs` po potezu. */
export function playBlockFitBot(rules: BlockFitRules, seed: string, opts: { maxMoves?: number; stepMs?: number } = {}): { actions: BlockFitAction[]; state: BlockFitState; result: BlockFitResult | null } {
  const maxMoves = opts.maxMoves ?? 2000;
  const step = opts.stepMs ?? 800;
  let state = BlockFitEngine.createGame({ rules, seed, setup: {} });
  const actions: BlockFitAction[] = [{ type: 'start', at: 0 }];
  let r = BlockFitEngine.applyAction(state, actions[0]!);
  if (!r.ok) throw new Error(r.error.code);
  state = r.state;
  let at = 0;
  for (let n = 0; n < maxMoves && state.status === 'playing'; n++) {
    const p = bestBlockFitPlacement(state);
    if (!p) {
      // zaglavljeno (boosteri uključeni): bot ne troši boostere, završi partiju
      if (state.stuck) {
        const a: BlockFitAction = { type: 'finish', at: at + 1 };
        r = BlockFitEngine.applyAction(state, a);
        if (r.ok) {
          actions.push(a);
          state = r.state;
        }
      }
      break;
    }
    at += step;
    const a: BlockFitAction = { type: 'place', at, slot: p.slot, x: p.x, y: p.y };
    r = BlockFitEngine.applyAction(state, a);
    if (!r.ok) throw new Error(r.error.code);
    actions.push(a);
    state = r.state;
  }
  if (state.status === 'playing') {
    const a: BlockFitAction = { type: 'forfeit', at: at + 1 };
    r = BlockFitEngine.applyAction(state, a);
    if (r.ok) {
      actions.push(a);
      state = r.state;
    }
  }
  return { actions, state, result: BlockFitEngine.getResult(state) };
}
