import { createRng } from '@peakspin/rng';
import type { BlocksRules } from '@peakspin/rules-schema';
import { BlocksEngine, activeCells, dropDistance, fits, type ActivePiece, type BlocksAction, type BlocksResult, type BlocksState } from '@peakspin/engine-blocks';
import type { BotRun } from './peaks';

/** Potez bota bez vremena (vrijeme dodaje onaj ko ga izvršava). */
export type BlocksBotInput = { type: 'move'; dx: -1 | 1 } | { type: 'rotate'; dir: 1 } | { type: 'hardDrop' };

export interface BlocksPlacement {
  rot: number;
  x: number;
  score: number;
  /** okreti, pa pomaci, pa bacanje */
  inputs: BlocksBotInput[];
}

/** Težine heuristike (PLAN A16.3: visina, rupe, neravnina); veća vrijednost = bolje. */
const W = { lines: 0.76, height: -0.51, holes: -0.36, bump: -0.18 };

function evaluate(board: number[], cols: number, rows: number, cleared: number): number {
  const heights = new Array<number>(cols).fill(0);
  let holes = 0;
  for (let x = 0; x < cols; x++) {
    let top = -1;
    for (let y = 0; y < rows; y++) {
      if (board[y * cols + x] !== 0) {
        if (top < 0) top = y;
      } else if (top >= 0) holes++;
    }
    heights[x] = top < 0 ? 0 : rows - top;
  }
  let bump = 0;
  for (let x = 0; x + 1 < cols; x++) bump += Math.abs(heights[x]! - heights[x + 1]!);
  const agg = heights.reduce((a, b) => a + b, 0);
  return W.lines * cleared + W.height * agg + W.holes * holes + W.bump * bump;
}

/** Tabla poslije spuštanja komada (bez bodova i sivih redova) i broj obrisanih redova; null = ne staje. */
function dropOn(s: BlocksState, p: ActivePiece): { board: number[]; cleared: number } | null {
  if (!fits(s, p)) return null;
  const landed = { ...p, y: p.y + dropDistance(s, p) };
  const board = [...s.board];
  for (const [x, y] of activeCells(landed)) {
    if (y < 0) return null;
    board[y * s.cols + x] = 1;
  }
  const keep: number[] = [];
  let cleared = 0;
  for (let y = 0; y < s.rows; y++) {
    const row = board.slice(y * s.cols, (y + 1) * s.cols);
    if (row.every((c) => c !== 0)) cleared++;
    else keep.push(...row);
  }
  return { board: [...new Array<number>(cleared * s.cols).fill(0), ...keep], cleared };
}

/**
 * Najbolje mjesto za komad u igri: svaki okret (0–3) i svaka kolona; put je okret na mjestu pa pomak
 * (provjereno korak po korak, da bot ne planira potez koji engine odbije). null = nema komada.
 */
export function bestBlocksPlacement(s: BlocksState): BlocksPlacement | null {
  const p = s.active;
  if (!p) return null;
  let best: BlocksPlacement | null = null;
  const rots = p.kind === 'O' ? 1 : 4;
  for (let r = 0; r < rots; r++) {
    // okret na mjestu (bez pomaka zida): ako ne stane, ovaj okret se preskače
    const rotated: ActivePiece = { ...p, rot: (p.rot + r) % 4 };
    if (!fits(s, rotated)) continue;
    for (const dir of [-1, 1] as const) {
      let q = rotated;
      for (let steps = 0; ; steps++) {
        if (steps > 0 || dir === -1) {
          const res = dropOn(s, q);
          if (res) {
            const score = evaluate(res.board, s.cols, s.rows, res.cleared);
            if (!best || score > best.score) {
              const inputs: BlocksBotInput[] = [];
              for (let i = 0; i < r; i++) inputs.push({ type: 'rotate', dir: 1 });
              for (let i = 0; i < steps; i++) inputs.push({ type: 'move', dx: dir });
              inputs.push({ type: 'hardDrop' });
              best = { rot: q.rot, x: q.x, score, inputs };
            }
          }
        }
        const next = { ...q, x: q.x + dir };
        if (!fits(s, next)) break;
        q = next;
      }
    }
  }
  return best;
}

export interface BlocksBotOptions {
  /** prosječno vrijeme po komadu (ms); bot je sporiji od pravog igrača da se može pobijediti */
  msPerPiece?: number;
  botSeed?: string;
}

/** Cijela partija bota (simulator, testovi): za svaki komad najbolje mjesto, pa okreti, pomaci i bacanje. */
export function playBlocks(rules: BlocksRules, seed: string, opts: BlocksBotOptions = {}): BotRun<BlocksAction, BlocksState, BlocksResult> {
  const msPerPiece = opts.msPerPiece ?? 1400;
  const rng = createRng(opts.botSeed ?? seed, 'bot');
  let state = BlocksEngine.createGame({ rules, seed, setup: {} });
  const actions: BlocksAction[] = [];
  const apply = (a: BlocksAction) => {
    const r = BlocksEngine.applyAction(state, a);
    if (!r.ok) throw new Error(`Bot je napravio nedozvoljen potez: ${r.error.code}`);
    state = r.state;
    actions.push(a);
  };
  apply({ type: 'start', at: 0 });
  let at = 0;
  while (state.status === 'playing') {
    at += Math.round(msPerPiece * (0.6 + rng.next() * 0.8));
    const limit = state.timeLimitMs > 0 ? state.timeLimitMs : Infinity;
    if (at >= limit) {
      apply({ type: 'tick', at: limit });
      break;
    }
    // vrijeme do poteza (komad je možda već pao niže ili se zaključao)
    apply({ type: 'tick', at });
    if (state.status !== 'playing') break;
    const plan = bestBlocksPlacement(state);
    if (!plan) break;
    for (const input of plan.inputs) apply({ ...input, at } as BlocksAction);
  }
  return { actions, state, result: BlocksEngine.getResult(state)! };
}
