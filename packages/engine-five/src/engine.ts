import type { ActionResult } from '@peakspin/engine-core';
import { fiveLineLength, type FiveRules } from '@peakspin/rules-schema';
import { EMPTY, ROCK, type FiveAction, type FiveBounds, type FiveEvent, type FiveResult, type FiveSetup, type FiveState } from './types';

/** četiri smjera niza: vodoravno, uspravno, dvije dijagonale */
export const FIVE_DIRS: readonly (readonly [number, number])[] = [
  [1, 0],
  [0, 1],
  [1, 1],
  [1, -1],
];

/** strana najveće table: neparna, da sredina bude polje */
export function fiveSize(rules: FiveRules): number {
  return rules.board.max % 2 === 1 ? rules.board.max : rules.board.max + 1;
}

export function fiveCenter(size: number): number {
  return (size - 1) / 2;
}

export function cellIndex(s: { size: number }, x: number, y: number): number {
  return y * s.size + x;
}

export function cellXY(s: { size: number }, i: number): [number, number] {
  return [i % s.size, Math.floor(i / s.size)];
}

export function inBounds(b: FiveBounds, x: number, y: number): boolean {
  return x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1;
}

/** Granice koje obuhvataju polje (x, y) i `margin` oko njega, unutar table. */
function grow(b: FiveBounds, x: number, y: number, margin: number, size: number): FiveBounds {
  return {
    x0: Math.max(0, Math.min(b.x0, x - margin)),
    y0: Math.max(0, Math.min(b.y0, y - margin)),
    x1: Math.min(size - 1, Math.max(b.x1, x + margin)),
    y1: Math.min(size - 1, Math.max(b.y1, y + margin)),
  };
}

export function createFive(rules: FiveRules, seed: string, setup: FiveSetup): FiveState {
  const size = fiveSize(rules);
  const c = fiveCenter(size);
  const start = Math.min(size, rules.board.start % 2 === 1 ? rules.board.start : rules.board.start + 1);
  const half = (start - 1) / 2;
  let bounds: FiveBounds = { x0: c - half, y0: c - half, x1: c + half, y1: c + half };
  const cells = new Array<number>(size * size).fill(EMPTY);
  const at = (p: { x: number; y: number }) => {
    const x = c + p.x;
    const y = c + p.y;
    return x >= 0 && y >= 0 && x < size && y < size ? y * size + x : -1;
  };
  const o = rules.obstacles;
  for (const r of o.stones) {
    const i = at(r);
    if (i >= 0) cells[i] = ROCK;
  }
  const n = setup.colors.length;
  for (const p of o.preset) {
    const i = at(p);
    if (i < 0 || p.seat >= n || cells[i] !== EMPTY) continue;
    cells[i] = p.seat;
    bounds = grow(bounds, c + p.x, c + p.y, rules.board.margin, size);
  }
  const stars = o.stars.map(at).filter((i) => i >= 0 && cells[i] === EMPTY);
  const sand: Record<number, number> = {};
  for (const sd of o.sand) {
    const i = at(sd);
    if (i >= 0 && cells[i] === EMPTY) sand[i] = sd.until;
  }
  return {
    rules,
    seed,
    colors: [...setup.colors],
    size,
    lineLength: fiveLineLength(rules, n),
    status: 'ready',
    endReason: null,
    nowMs: 0,
    phaseStartMs: 0,
    cells,
    bounds,
    stars,
    sand,
    current: 0,
    placed: 0,
    extra: false,
    turnsBy: new Array<number>(n).fill(0),
    resigned: new Array<boolean>(n).fill(false),
    stats: Array.from({ length: n }, () => ({ moves: 0, longest: 0, stars: 0, timeouts: 0 })),
    last: null,
    winner: null,
    line: [],
  };
}

/**
 * Niz kamenčića mjesta `seat` kroz polje `i` u smjeru (dx, dy): sva polja niza, redom.
 * Polje `i` se računa kao da je njegovo (za bota i provjeru prije postavljanja).
 */
export function runThrough(s: Pick<FiveState, 'cells' | 'size'>, i: number, seat: number, dx: number, dy: number): number[] {
  const size = s.size;
  const x = i % size;
  const y = Math.floor(i / size);
  const back: number[] = [];
  for (let k = 1; ; k++) {
    const nx = x - dx * k;
    const ny = y - dy * k;
    if (nx < 0 || ny < 0 || nx >= size || ny >= size || s.cells[ny * size + nx] !== seat) break;
    back.push(ny * size + nx);
  }
  const fwd: number[] = [];
  for (let k = 1; ; k++) {
    const nx = x + dx * k;
    const ny = y + dy * k;
    if (nx < 0 || ny < 0 || nx >= size || ny >= size || s.cells[ny * size + nx] !== seat) break;
    fwd.push(ny * size + nx);
  }
  return [...back.reverse(), i, ...fwd];
}

/** Može li `seat` sada staviti kamenčić na polje i (granice, prazno, pijesak). */
export function canPlace(s: FiveState, i: number): boolean {
  if (i < 0 || i >= s.cells.length || s.cells[i] !== EMPTY) return false;
  const [x, y] = cellXY(s, i);
  if (!inBounds(s.bounds, x, y)) return false;
  const until = s.sand[i];
  return until === undefined || s.placed + 1 >= until;
}

/** sva polja na koja se sada može staviti kamenčić */
export function fiveFreeCells(s: FiveState): number[] {
  const out: number[] = [];
  const b = s.bounds;
  for (let y = b.y0; y <= b.y1; y++) for (let x = b.x0; x <= b.x1; x++) {
    const i = y * s.size + x;
    if (canPlace(s, i)) out.push(i);
  }
  return out;
}

function active(s: FiveState): number[] {
  return s.resigned.map((r, i) => (r ? -1 : i)).filter((i) => i >= 0);
}

function nextSeat(s: FiveState, from: number): number {
  const n = s.colors.length;
  for (let k = 1; k <= n; k++) {
    const q = (from + k) % n;
    if (!s.resigned[q]) return q;
  }
  return from;
}

function reject(state: FiveState, code: string, message: string): ActionResult<FiveState, FiveEvent> {
  return { ok: false, state, error: { code, message } };
}

/** novo stanje sa kopijama promjenjivih nizova */
function clone(s: FiveState): FiveState {
  return {
    ...s,
    cells: [...s.cells],
    bounds: { ...s.bounds },
    stars: [...s.stars],
    sand: { ...s.sand },
    turnsBy: [...s.turnsBy],
    resigned: [...s.resigned],
    stats: s.stats.map((x) => ({ ...x })),
    line: [...s.line],
  };
}

/** Potez prelazi na sljedeće mjesto (ili ostaje kod istog kad boss igra dvaput). */
function passTurn(s: FiveState, at: number, events: FiveEvent[]) {
  s.extra = false;
  s.current = nextSeat(s, s.current);
  s.phaseStartMs = at;
  events.push({ type: 'turn', seat: s.current });
}

function endDraw(s: FiveState, events: FiveEvent[]) {
  s.status = 'ended';
  s.endReason = 'draw';
  events.push({ type: 'draw' });
}

export function applyFiveAction(state: FiveState, action: FiveAction): ActionResult<FiveState, FiveEvent> {
  if (action.at < state.nowMs) return reject(state, 'BAD_TIME', 'Vrijeme akcije je prije zadnje akcije');
  if (action.type === 'start') {
    if (state.status !== 'ready') return reject(state, 'ALREADY_STARTED', 'Partija je već počela');
    const s = clone(state);
    s.status = 'playing';
    s.nowMs = action.at;
    s.phaseStartMs = action.at;
    return { ok: true, state: s, events: [{ type: 'started' }, { type: 'turn', seat: 0 }] };
  }
  if (state.status !== 'playing') return reject(state, 'NOT_PLAYING', 'Partija ne traje');
  const n = state.colors.length;
  if (action.seat < 0 || action.seat >= n) return reject(state, 'BAD_SEAT', 'Nema tog mjesta');
  if (state.resigned[action.seat]) return reject(state, 'RESIGNED', 'Igrač je odustao');

  if (action.type === 'resign') {
    const s = clone(state);
    s.nowMs = action.at;
    const events: FiveEvent[] = [{ type: 'resigned', seat: action.seat }];
    s.resigned[action.seat] = true;
    const left = active(s);
    if (left.length <= 1) {
      s.status = 'ended';
      s.endReason = 'resigned';
      s.winner = left[0] ?? null;
      if (s.winner !== null) events.push({ type: 'won', seat: s.winner, line: [] });
    } else if (s.current === action.seat) passTurn(s, action.at, events);
    return { ok: true, state: s, events };
  }

  if (action.seat !== state.current) return reject(state, 'NOT_YOUR_TURN', 'Nije tvoj potez');

  if (action.type === 'timeout') {
    const s = clone(state);
    s.nowMs = action.at;
    s.stats[action.seat]!.timeouts++;
    const events: FiveEvent[] = [{ type: 'skipped', seat: action.seat }];
    passTurn(s, action.at, events);
    return { ok: true, state: s, events };
  }

  if (action.type !== 'place') return reject(state, 'BAD_ACTION', 'Nepoznata akcija');
  const { x, y } = action;
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= state.size || y >= state.size) return reject(state, 'OUT_OF_BOARD', 'Polje nije na tabli');
  const i = y * state.size + x;
  if (state.cells[i] !== EMPTY) return reject(state, 'TAKEN', 'Polje je zauzeto');
  if (!inBounds(state.bounds, x, y)) return reject(state, 'OUT_OF_BOARD', 'Polje je van table');
  if (!canPlace(state, i)) return reject(state, 'SAND', 'Pijesak se još ne smije zauzeti');

  const s = clone(state);
  const seat = action.seat;
  s.nowMs = action.at;
  s.cells[i] = seat;
  s.placed++;
  s.last = i;
  delete s.sand[i];
  const st = s.stats[seat]!;
  st.moves++;
  const events: FiveEvent[] = [{ type: 'placed', seat, x, y, cell: i }];
  const star = s.stars.indexOf(i);
  if (star >= 0) {
    s.stars.splice(star, 1);
    st.stars++;
    events.push({ type: 'star', seat, cell: i });
  }

  // niz: najduži kroz ovo polje u četiri smjera
  let best: number[] = [];
  for (const [dx, dy] of FIVE_DIRS) {
    const run = runThrough(s, i, seat, dx, dy);
    if (run.length > best.length) best = run;
    const wins = s.rules.line.overline ? run.length >= s.lineLength : run.length === s.lineLength;
    if (wins && s.winner === null) {
      s.winner = seat;
      s.line = run;
    }
  }
  st.longest = Math.max(st.longest, best.length);
  if (s.winner !== null) {
    s.status = 'ended';
    s.endReason = 'line';
    events.push({ type: 'won', seat, line: [...s.line] });
    return { ok: true, state: s, events };
  }

  const nb = grow(s.bounds, x, y, s.rules.board.margin, s.size);
  if (nb.x0 !== s.bounds.x0 || nb.y0 !== s.bounds.y0 || nb.x1 !== s.bounds.x1 || nb.y1 !== s.bounds.y1) {
    s.bounds = nb;
    events.push({ type: 'grew', bounds: { ...nb } });
  }

  if (s.placed >= s.rules.end.maxMoves || fiveFreeCells(s).length === 0) {
    endDraw(s, events);
    return { ok: true, state: s, events };
  }

  // boss: protivnik svaki n-ti svoj potez igra dvaput
  const every = s.rules.boss.doubleEvery;
  if (s.extra) passTurn(s, action.at, events);
  else {
    s.turnsBy[seat]!++;
    if (every > 0 && seat !== 0 && s.turnsBy[seat]! % every === 0) {
      s.extra = true;
      s.phaseStartMs = action.at;
      events.push({ type: 'double', seat });
    } else passTurn(s, action.at, events);
  }
  return { ok: true, state: s, events };
}

export function fiveLegalActions(s: FiveState): FiveAction[] {
  if (s.status === 'ready') return [{ type: 'start', at: s.nowMs }];
  if (s.status !== 'playing') return [];
  return fiveFreeCells(s).map((i) => ({ type: 'place', at: s.nowMs, seat: s.current, x: i % s.size, y: Math.floor(i / s.size) }));
}

export function buildFiveResult(s: FiveState): FiveResult | null {
  if (s.status !== 'ended') return null;
  const n = s.colors.length;
  const draw = s.endReason === 'draw';
  const places = new Array<number>(n).fill(1);
  if (draw) {
    for (let i = 0; i < n; i++) places[i] = s.resigned[i] ? 2 : 1;
  } else {
    // pobjednik prvi, pa po najdužem nizu, odustali na kraju
    const order = [...Array(n).keys()].sort((a, b) => {
      if (a === s.winner) return -1;
      if (b === s.winner) return 1;
      if (s.resigned[a] !== s.resigned[b]) return s.resigned[a] ? 1 : -1;
      return s.stats[b]!.longest - s.stats[a]!.longest || a - b;
    });
    order.forEach((seat, k) => (places[seat] = k + 1));
  }
  return {
    places,
    draw,
    winner: draw ? null : s.winner,
    endReason: s.endReason ?? 'draw',
    moves: s.stats.map((x) => x.moves),
    longest: s.stats.map((x) => x.longest),
    stars: s.stats.map((x) => x.stars),
    durationMs: s.nowMs,
  };
}
