import type { ActionResult } from '@peakspin/engine-core';
import type { TictacRules } from '@peakspin/rules-schema';
import { DRAWN, EMPTY, type Doll, type TictacAction, type TictacEvent, type TictacResult, type TictacSetup, type TictacState } from './types';

/** osam nizova na tabli 3 × 3 (polja 0–8, red po red) */
export const TICTAC_LINES: readonly (readonly [number, number, number])[] = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];

export const tictacCellCount = (mode: TictacState['mode']) => (mode === 'ultimate' ? 81 : 9);

/** Niz mjesta `seat` na tabli od 9 vrijednosti (vlasnici), ili null. */
export function lineOf(owners: readonly number[], seat: number, offset = 0): number[] | null {
  for (const [a, b, c] of TICTAC_LINES) {
    if (owners[offset + a] === seat && owners[offset + b] === seat && owners[offset + c] === seat) return [offset + a, offset + b, offset + c];
  }
  return null;
}

const topOf = (stack: readonly Doll[]): Doll | undefined => stack[stack.length - 1];

export function createTictac(rules: TictacRules, seed: string, setup: TictacSetup): TictacState {
  const mode = rules.mode;
  const n = tictacCellCount(mode);
  const per = rules.nesting.perSize;
  const s: TictacState = {
    rules,
    seed,
    mode,
    colors: [...setup.colors].slice(0, 2),
    status: 'ready',
    endReason: null,
    nowMs: 0,
    phaseStartMs: 0,
    cells: new Array<number>(n).fill(EMPTY),
    stacks: mode === 'nesting' ? Array.from({ length: 9 }, () => []) : [],
    reserve: mode === 'nesting' ? [
      [per, per, per],
      [per, per, per],
    ] : [],
    boards: mode === 'ultimate' ? new Array<number>(9).fill(EMPTY) : [],
    next: -1,
    history: [[], []],
    current: rules.first,
    played: 0,
    resigned: [false, false],
    stats: [0, 1].map(() => ({ moves: 0, boards: 0, covers: 0, timeouts: 0 })),
    last: null,
    winner: null,
    line: [],
  };
  // zadana pozicija (kampanja): figure se uzmu iz zalihe, male table se odmah ocijene
  for (const p of rules.preset) {
    if (p.cell >= n) continue;
    if (mode === 'nesting') {
      const size = p.size ?? 0;
      const top = topOf(s.stacks[p.cell]!);
      if ((s.reserve[p.seat]![size] ?? 0) <= 0 || (top && top.size >= size)) continue;
      s.reserve[p.seat]![size]!--;
      s.stacks[p.cell]!.push({ seat: p.seat, size });
      s.cells[p.cell] = p.seat;
    } else if (s.cells[p.cell] === EMPTY) {
      s.cells[p.cell] = p.seat;
      if (mode === 'classic') s.history[p.seat]!.push(p.cell);
    }
  }
  if (mode === 'ultimate') for (let b = 0; b < 9; b++) settleBoard(s, b, []);
  return s;
}

/** Tabla u tabli: osvojena ili puna mala tabla se zatvori. */
function settleBoard(s: TictacState, b: number, events: TictacEvent[]) {
  if (s.boards[b] !== EMPTY) return;
  for (const seat of [0, 1]) {
    const line = lineOf(s.cells, seat, b * 9);
    if (line) {
      s.boards[b] = seat;
      s.stats[seat]!.boards++;
      events.push({ type: 'boardWon', seat, board: b, line });
      return;
    }
  }
  let full = true;
  for (let k = 0; k < 9; k++) if (s.cells[b * 9 + k] === EMPTY) full = false;
  if (full) {
    s.boards[b] = DRAWN;
    events.push({ type: 'boardDrawn', board: b });
  }
}

/** Tabla u tabli: male table u kojima se sada smije igrati. */
export function openBoards(s: TictacState): number[] {
  if (s.mode !== 'ultimate') return [];
  if (s.next >= 0 && s.boards[s.next] === EMPTY) return [s.next];
  return [...Array(9).keys()].filter((b) => s.boards[b] === EMPTY);
}

/** Da li `seat` smije staviti znak / figuru veličine `size` na polje. */
export function canPlace(s: TictacState, seat: number, cell: number, size?: number): boolean {
  if (!Number.isInteger(cell) || cell < 0 || cell >= s.cells.length) return false;
  if (s.mode === 'nesting') {
    if (size === undefined || !Number.isInteger(size) || size < 0 || size > 2) return false;
    if ((s.reserve[seat]?.[size] ?? 0) <= 0) return false;
    const top = topOf(s.stacks[cell]!);
    return !top || top.size < size;
  }
  if (s.cells[cell] !== EMPTY) return false;
  if (s.mode === 'ultimate') return openBoards(s).includes(Math.floor(cell / 9));
  return true;
}

/** Babuške: da li `seat` smije pomjeriti svoju gornju figuru sa `from` na `to`. */
export function canMove(s: TictacState, seat: number, from: number, to: number): boolean {
  if (s.mode !== 'nesting' || from === to) return false;
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 || from > 8 || to > 8) return false;
  const doll = topOf(s.stacks[from]!);
  if (!doll || doll.seat !== seat) return false;
  const top = topOf(s.stacks[to]!);
  return !top || top.size < doll.size;
}

/** Svi dozvoljeni potezi mjesta na potezu (bez vremena). */
export function tictacMoves(s: TictacState, seat = s.current): TictacAction[] {
  const out: TictacAction[] = [];
  if (s.status !== 'playing') return out;
  if (s.mode === 'nesting') {
    for (let size = 2; size >= 0; size--) {
      if ((s.reserve[seat]![size] ?? 0) <= 0) continue;
      for (let c = 0; c < 9; c++) if (canPlace(s, seat, c, size)) out.push({ type: 'place', at: s.nowMs, seat, cell: c, size });
    }
    for (let from = 0; from < 9; from++) {
      const d = topOf(s.stacks[from]!);
      if (!d || d.seat !== seat) continue;
      for (let to = 0; to < 9; to++) if (canMove(s, seat, from, to)) out.push({ type: 'move', at: s.nowMs, seat, from, to });
    }
    return out;
  }
  if (s.mode === 'ultimate') {
    for (const b of openBoards(s)) for (let k = 0; k < 9; k++) if (s.cells[b * 9 + k] === EMPTY) out.push({ type: 'place', at: s.nowMs, seat, cell: b * 9 + k });
    return out;
  }
  for (let c = 0; c < 9; c++) if (s.cells[c] === EMPTY) out.push({ type: 'place', at: s.nowMs, seat, cell: c });
  return out;
}

function reject(state: TictacState, code: string, message: string): ActionResult<TictacState, TictacEvent> {
  return { ok: false, state, error: { code, message } };
}

function clone(s: TictacState): TictacState {
  return {
    ...s,
    cells: [...s.cells],
    stacks: s.stacks.map((st) => st.map((d) => ({ ...d }))),
    reserve: s.reserve.map((r) => [...r]),
    boards: [...s.boards],
    history: s.history.map((h) => [...h]),
    resigned: [...s.resigned],
    stats: s.stats.map((x) => ({ ...x })),
    line: [...s.line],
  };
}

function passTurn(s: TictacState, at: number, events: TictacEvent[]) {
  s.current = 1 - s.current;
  s.phaseStartMs = at;
  events.push({ type: 'turn', seat: s.current, next: s.mode === 'ultimate' ? s.next : -1 });
}

function win(s: TictacState, seat: number, line: number[], events: TictacEvent[], extra: { byBoards?: boolean; revealed?: boolean } = {}) {
  s.status = 'ended';
  s.endReason = extra.byBoards ? 'boards' : 'line';
  s.winner = seat;
  s.line = line;
  events.push({ type: 'won', seat, line: [...line], ...extra });
}

function draw(s: TictacState, events: TictacEvent[]) {
  s.status = 'ended';
  s.endReason = 'draw';
  events.push({ type: 'draw' });
}

export function applyTictacAction(state: TictacState, action: TictacAction): ActionResult<TictacState, TictacEvent> {
  if (action.at < state.nowMs) return reject(state, 'BAD_TIME', 'Vrijeme akcije je prije zadnje akcije');
  if (action.type === 'start') {
    if (state.status !== 'ready') return reject(state, 'ALREADY_STARTED', 'Partija je već počela');
    const s = clone(state);
    s.status = 'playing';
    s.nowMs = action.at;
    s.phaseStartMs = action.at;
    return { ok: true, state: s, events: [{ type: 'started' }, { type: 'turn', seat: s.current, next: -1 }] };
  }
  if (state.status !== 'playing') return reject(state, 'NOT_PLAYING', 'Partija ne traje');
  if (action.seat !== 0 && action.seat !== 1) return reject(state, 'BAD_SEAT', 'Nema tog mjesta');

  if (action.type === 'resign') {
    const s = clone(state);
    s.nowMs = action.at;
    s.resigned[action.seat] = true;
    const events: TictacEvent[] = [{ type: 'resigned', seat: action.seat }];
    s.status = 'ended';
    s.endReason = 'resigned';
    s.winner = 1 - action.seat;
    events.push({ type: 'won', seat: s.winner, line: [] });
    return { ok: true, state: s, events };
  }

  if (action.seat !== state.current) return reject(state, 'NOT_YOUR_TURN', 'Nije tvoj potez');

  if (action.type === 'timeout') {
    const s = clone(state);
    s.nowMs = action.at;
    s.stats[action.seat]!.timeouts++;
    const events: TictacEvent[] = [{ type: 'skipped', seat: action.seat }];
    passTurn(s, action.at, events);
    return { ok: true, state: s, events };
  }

  const seat = action.seat;
  const foe = 1 - seat;
  let s: TictacState;
  const events: TictacEvent[] = [];

  if (action.type === 'move') {
    if (state.mode !== 'nesting') return reject(state, 'BAD_ACTION', 'Pomjeranje postoji samo u Babuškama');
    if (!canMove(state, seat, action.from, action.to)) return reject(state, 'BAD_MOVE', 'Figura ne može tamo');
    s = clone(state);
    const doll = s.stacks[action.from]!.pop()!;
    const covered = topOf(s.stacks[action.to]!);
    s.stacks[action.to]!.push(doll);
    const revealed = topOf(s.stacks[action.from]!);
    s.cells[action.from] = revealed ? revealed.seat : EMPTY;
    s.cells[action.to] = seat;
    if (covered) s.stats[seat]!.covers++;
    events.push({ type: 'moved', seat, from: action.from, to: action.to, size: doll.size, ...(covered ? { covered: { ...covered } } : {}), ...(revealed ? { revealed: { ...revealed } } : {}) });
    s.last = action.to;
  } else if (action.type === 'place') {
    if (!canPlace(state, seat, action.cell, action.size)) {
      if (state.mode === 'ultimate' && state.cells[action.cell] === EMPTY) return reject(state, 'WRONG_BOARD', 'Igra se u drugoj maloj tabli');
      return reject(state, 'TAKEN', 'Polje nije slobodno');
    }
    s = clone(state);
    const cell = action.cell;
    if (s.mode === 'nesting') {
      const size = action.size!;
      s.reserve[seat]![size]!--;
      const covered = topOf(s.stacks[cell]!);
      s.stacks[cell]!.push({ seat, size });
      if (covered) s.stats[seat]!.covers++;
      events.push({ type: 'placed', seat, cell, size, ...(covered ? { covered: { ...covered } } : {}) });
    } else {
      // Spužva: prije novog znaka obriše se najstariji kad ih je već `fade`
      const fade = s.mode === 'classic' ? s.rules.fade : 0;
      if (fade > 0 && s.history[seat]!.length >= fade) {
        const old = s.history[seat]!.shift()!;
        s.cells[old] = EMPTY;
        events.push({ type: 'faded', seat, cell: old });
      }
      events.push({ type: 'placed', seat, cell });
      if (s.mode === 'classic') s.history[seat]!.push(cell);
    }
    s.cells[cell] = seat;
    s.last = cell;
  } else return reject(state, 'BAD_ACTION', 'Nepoznata akcija');

  s.nowMs = action.at;
  s.played++;
  s.stats[seat]!.moves++;

  if (s.mode === 'ultimate') {
    const cell = s.last!;
    const b = Math.floor(cell / 9);
    settleBoard(s, b, events);
    const big = lineOf(s.boards, seat);
    if (big) {
      win(s, seat, big, events);
      return { ok: true, state: s, events };
    }
    if (s.boards.every((x) => x !== EMPTY)) {
      const mine = s.boards.filter((x) => x === seat).length;
      const theirs = s.boards.filter((x) => x === foe).length;
      if (s.rules.ultimate.boardsDecide && mine !== theirs) win(s, mine > theirs ? seat : foe, [], events, { byBoards: true });
      else draw(s, events);
      return { ok: true, state: s, events };
    }
    const nb = cell % 9;
    s.next = s.boards[nb] === EMPTY ? nb : -1;
    passTurn(s, action.at, events);
    return { ok: true, state: s, events };
  }

  const mine = lineOf(s.cells, seat);
  if (mine) {
    win(s, seat, mine, events);
    return { ok: true, state: s, events };
  }
  if (s.mode === 'nesting') {
    // pomjeranjem otkriven tuđi niz: pobjeđuje protivnik
    const theirs = lineOf(s.cells, foe);
    if (theirs) {
      win(s, foe, theirs, events, { revealed: true });
      return { ok: true, state: s, events };
    }
  }
  const full = s.mode === 'classic' && s.cells.every((c) => c !== EMPTY);
  if (full || s.played >= s.rules.end.maxMoves) {
    draw(s, events);
    return { ok: true, state: s, events };
  }
  passTurn(s, action.at, events);
  if (s.mode === 'nesting' && tictacMoves(s).length === 0) draw(s, events);
  return { ok: true, state: s, events };
}

export function tictacLegalActions(s: TictacState): TictacAction[] {
  if (s.status === 'ready') return [{ type: 'start', at: s.nowMs }];
  return tictacMoves(s);
}

export function buildTictacResult(s: TictacState): TictacResult | null {
  if (s.status !== 'ended') return null;
  const isDraw = s.endReason === 'draw';
  const places = isDraw ? [1, 1] : s.winner === 0 ? [1, 2] : [2, 1];
  return {
    places,
    draw: isDraw,
    winner: isDraw ? null : s.winner,
    endReason: s.endReason ?? 'draw',
    moves: s.stats.map((x) => x.moves),
    boards: s.stats.map((x) => x.boards),
    covers: s.stats.map((x) => x.covers),
    durationMs: s.nowMs,
  };
}
