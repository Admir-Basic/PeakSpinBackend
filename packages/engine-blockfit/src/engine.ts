import type { ActionResult } from '@peakspin/engine-core';
import { createRng } from '@peakspin/rng';
import type { BlockFitRules } from '@peakspin/rules-schema';
import { SHAPES, shapeCells, shapeCellCount } from './shapes';
import { BOMB, GOLD, ICE, ICE_CRACKED, KEY, LOCK, START_CELL, STONE, isObstacle, type BlockFitAction, type BlockFitBooster, type BlockFitEndReason, type BlockFitEvent, type BlockFitRejectionCode, type BlockFitResult, type BlockFitSnapshot, type BlockFitState, type TrayPiece } from './types';

type Result = ActionResult<BlockFitState, BlockFitEvent>;

const reject = (state: BlockFitState, code: BlockFitRejectionCode, message: string): Result => ({ ok: false, state, error: { code, message } });

/** Početna tabla iz `start.rows` (redovi odozgo; kraći red ili manje redova = prazno). */
export function startBoard(rules: BlockFitRules): number[] {
  const size = rules.board.size;
  const board = new Array<number>(size * size).fill(0);
  rules.start.rows.slice(0, size).forEach((row, y) => {
    for (let x = 0; x < Math.min(size, row.length); x++) {
      const ch = row[x]!;
      board[y * size + x] = ch >= '1' && ch <= '7' ? Number(ch) : (START_CELL[ch] ?? 0);
    }
  });
  return board;
}

export const countObstacles = (board: readonly number[]) => board.filter(isObstacle).length;

export function createBlockFit(rules: BlockFitRules, seed: string): BlockFitState {
  const size = rules.board.size;
  const board = startBoard(rules);
  const bombs = board.some((c) => c === BOMB);
  return {
    rules,
    seed,
    status: 'ready',
    endReason: null,
    nowMs: 0,
    timeLimitMs: rules.time.limitSec * 1000,
    size,
    board,
    tray: [],
    trays: 0,
    score: 0,
    lines: 0,
    combo: 0,
    maxCombo: 0,
    placed: 0,
    cells: 0,
    perfectClears: 0,
    refills: 0,
    bombLeft: bombs && rules.obstacles.bombMoves > 0 ? rules.obstacles.bombMoves : null,
    goldCollected: 0,
    obstaclesStart: countObstacles(board),
    stuck: false,
    boostersUsed: { undo: 0, hammer: 0, shuffle: 0 },
    shuffles: 0,
    undo: null,
    attacksReceived: 0,
    stonesReceived: 0,
  };
}

/** Može li oblik stati sa gornjim lijevim uglom na (x, y)? */
export function fits(board: readonly number[], size: number, shape: number, x: number, y: number): boolean {
  for (const [dx, dy] of shapeCells(shape)) {
    const cx = x + dx;
    const cy = y + dy;
    if (cx < 0 || cy < 0 || cx >= size || cy >= size) return false;
    if (board[cy * size + cx] !== 0) return false;
  }
  return true;
}

/** Sva mjesta (x, y) gdje oblik staje. */
export function placements(board: readonly number[], size: number, shape: number): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (fits(board, size, shape, x, y)) out.push({ x, y });
  return out;
}

export const canPlaceAnywhere = (board: readonly number[], size: number, shape: number) => placements(board, size, shape).length > 0;

/** Ima li u ladici komad koji igdje staje? */
export function anyFits(state: Pick<BlockFitState, 'board' | 'size' | 'tray'>): boolean {
  return state.tray.some((p) => p !== null && canPlaceAnywhere(state.board, state.size, p.shape));
}

/** Oblici dozvoljeni pravilima (po broju kocki). */
export function allowedShapes(rules: BlockFitRules): number[] {
  const out: number[] = [];
  SHAPES.forEach((_, i) => shapeCellCount(i) <= rules.pieces.maxCells && out.push(i));
  return out;
}

/**
 * Nova ladica: oblici po težinama iz toka `tray/<broj>`. Sa pomoći (`assist`) bar jedan komad mora stati:
 * ako nijedan ne staje, prvo mjesto dobije najveći oblik koji staje (isto za isti seed i istu tablu).
 */
export function dealTray(rules: BlockFitRules, seed: string, trayNo: number, board: readonly number[], size: number, forceFit: boolean, stream = 'tray'): TrayPiece[] {
  const rng = createRng(seed, stream, trayNo);
  const allowed = allowedShapes(rules);
  const items = allowed.map((i) => ({ value: i, weight: SHAPES[i]!.weight }));
  const tray: TrayPiece[] = [];
  for (let k = 0; k < rules.pieces.tray; k++) {
    const shape = rng.weighted(items);
    tray.push({ shape, color: SHAPES[shape]!.color });
  }
  if ((rules.pieces.assist || forceFit) && !tray.some((p) => canPlaceAnywhere(board, size, p.shape))) {
    const fitting = allowed.filter((i) => canPlaceAnywhere(board, size, i)).sort((a, b) => shapeCellCount(b) - shapeCellCount(a) || a - b);
    const best = fitting[0];
    if (best !== undefined) tray[0] = { shape: best, color: SHAPES[best]!.color };
  }
  return tray;
}

/** Puni redovi i kolone na tabli. */
export function fullLines(board: readonly number[], size: number): { rows: number[]; cols: number[] } {
  const rows: number[] = [];
  const cols: number[] = [];
  for (let y = 0; y < size; y++) {
    let full = true;
    for (let x = 0; x < size; x++) if (board[y * size + x] === 0) full = false;
    if (full) rows.push(y);
  }
  for (let x = 0; x < size; x++) {
    let full = true;
    for (let y = 0; y < size; y++) if (board[y * size + x] === 0) full = false;
    if (full) cols.push(x);
  }
  return { rows, cols };
}

/**
 * Pune linije kroz postavljena polja (samo one je ovaj potez mogao napuniti; linija koja je ostala puna
 * od lokota ili napuklog leda se ne čisti ponovo sama od sebe).
 */
export function linesThrough(board: readonly number[], size: number, cells: readonly number[]): { rows: number[]; cols: number[] } {
  const full = fullLines(board, size);
  const ys = new Set(cells.map((i) => Math.floor(i / size)));
  const xs = new Set(cells.map((i) => i % size));
  return { rows: full.rows.filter((y) => ys.has(y)), cols: full.cols.filter((x) => xs.has(x)) };
}

/** Bodovi za čišćenje `lines` linija odjednom u nizu `combo` (1 = prvo čišćenje). */
export function clearPoints(rules: BlockFitRules, lines: number, combo: number): number {
  if (lines <= 0) return 0;
  const s = rules.scoring;
  return s.perLine * lines + s.multiBonus * (lines - 1) * lines + (combo >= 2 ? s.comboStep * combo : 0);
}

function end(state: BlockFitState, reason: BlockFitEndReason, events: BlockFitEvent[]): void {
  state.status = 'ended';
  state.endReason = reason;
  events.push({ type: 'ended', reason });
}

/** Poslije postavljanja: nova ladica kad je prazna, pa kraj (ili Zen: nova tri) kad ništa ne staje. */
function afterPlace(state: BlockFitState, events: BlockFitEvent[]): void {
  if (state.tray.every((p) => p === null)) {
    state.tray = dealTray(state.rules, state.seed, state.trays, state.board, state.size, false);
    state.trays++;
    events.push({ type: 'trayDealt', tray: state.tray.map((p) => ({ ...p! })), refill: false });
  }
  if (anyFits(state)) return;
  if (state.rules.zen.refillWhenStuck) {
    state.tray = dealTray(state.rules, state.seed, state.trays, state.board, state.size, true);
    state.trays++;
    state.refills++;
    events.push({ type: 'trayDealt', tray: state.tray.map((p) => ({ ...p! })), refill: true });
    if (anyFits(state)) return;
  }
  if (boosterHelps(state)) {
    state.stuck = true;
    events.push({ type: 'stuck' });
    return;
  }
  end(state, 'noMoves', events);
}

const boosterLeft = (state: BlockFitState, b: BlockFitBooster) => state.rules.boosters.enabled && state.boostersUsed[b] < state.rules.boosters.maxPerMatch[b];

/** Može li neki booster pomoći kad ništa ne staje (čekić uvijek ima šta udariti, osim kad su sve kocke lokoti). */
function boosterHelps(state: BlockFitState): boolean {
  if (boosterLeft(state, 'shuffle')) return true;
  if (boosterLeft(state, 'undo') && state.undo) return true;
  return boosterLeft(state, 'hammer') && state.board.some((c, i) => hammerable(state, i) && c !== 0);
}

const keysLeft = (board: readonly number[]) => board.some((c) => c === KEY);
const hammerable = (state: BlockFitState, i: number) => state.board[i] !== 0 && !(state.board[i] === LOCK && keysLeft(state.board));

/**
 * Skini polja (čišćenje linija ili čekić) po pravilima prepreka. Vraća polja koja su nestala (za bljesak);
 * napukli led i zaključani lokoti ostaju.
 */
function clearCells(state: BlockFitState, cells: readonly number[], events: BlockFitEvent[]): { i: number; color: number }[] {
  const removed: { i: number; color: number }[] = [];
  const cracked: number[] = [];
  const gold: number[] = [];
  const keys: number[] = [];
  let bomb = false;
  const locked = keysLeft(state.board);
  for (const i of cells) {
    const c = state.board[i]!;
    if (c === 0) continue;
    if (c === ICE) {
      state.board[i] = ICE_CRACKED;
      cracked.push(i);
      continue;
    }
    if (c === LOCK && locked) continue;
    state.board[i] = 0;
    removed.push({ i, color: c });
    if (c === GOLD) gold.push(i);
    if (c === KEY) keys.push(i);
    if (c === BOMB) bomb = true;
  }
  if (cracked.length) events.push({ type: 'iceCracked', cells: cracked });
  if (gold.length) {
    const points = gold.length * state.rules.obstacles.goldPoints;
    state.goldCollected += gold.length;
    state.score += points;
    events.push({ type: 'goldCollected', cells: gold, points });
  }
  if (keys.length) {
    events.push({ type: 'keyCollected', cells: keys });
    if (!keysLeft(state.board)) {
      const opened: number[] = [];
      state.board.forEach((c, i) => {
        if (c === LOCK) {
          state.board[i] = STONE;
          opened.push(i);
        }
      });
      if (opened.length) events.push({ type: 'unlocked', cells: opened });
    }
  }
  if (bomb && !state.board.some((c) => c === BOMB) && state.bombLeft !== null) {
    state.bombLeft = null;
    events.push({ type: 'bombDefused' });
  }
  return removed;
}

/** Cilj kampanje: svi zadani dijelovi ispunjeni (bez ijednog zadanog dijela nema cilja). */
export function targetMet(state: Pick<BlockFitState, 'rules' | 'score' | 'lines' | 'board'>): boolean {
  const t = state.rules.target;
  if (t.score <= 0 && t.lines <= 0 && !t.obstacles) return false;
  return (t.score <= 0 || state.score >= t.score) && (t.lines <= 0 || state.lines >= t.lines) && (!t.obstacles || countObstacles(state.board) === 0);
}

/** Boss: svakih `stoneEvery` komada kamenje na nasumična prazna polja (ne na polje koje bi napunilo liniju). */
function dropStones(state: BlockFitState, events: BlockFitEvent[]): void {
  const { stoneEvery, stones } = state.rules.boss;
  if (stoneEvery <= 0 || state.placed % stoneEvery !== 0) return;
  const cells = placeStones(state, stones, createRng(state.seed, 'boss', state.placed));
  if (cells.length) events.push({ type: 'stonesDropped', cells });
}

/** Kamenje na nasumična prazna polja koja ne pune liniju; vraća polja. */
function placeStones(state: BlockFitState, stones: number, rng: ReturnType<typeof createRng>): number[] {
  const size = state.size;
  const cells: number[] = [];
  for (let k = 0; k < stones; k++) {
    const free = state.board.flatMap((c, i) => {
      if (c !== 0) return [];
      const b = [...state.board];
      b[i] = STONE;
      const full = linesThrough(b, size, [i]);
      return full.rows.length + full.cols.length > 0 ? [] : [i];
    });
    if (!free.length) break;
    const i = free[rng.int(0, free.length - 1)]!;
    state.board[i] = STONE;
    cells.push(i);
  }
  return cells;
}

/**
 * Dvoboj: koliko kamenja šalje ovo čišćenje (`lines` linija odjednom, niz `combo`, prazna tabla).
 * Jedna linija sama ne šalje ništa; niz dodaje kamen na svakih `comboEvery` čišćenja zaredom.
 */
export function attackStones(rules: BlockFitRules, lines: number, combo: number, perfect: boolean): number {
  const v = rules.versus;
  if (!v?.enabled || lines <= 0) return 0;
  let n = lines >= 4 ? v.quad : lines === 3 ? v.triple : lines === 2 ? v.double : 0;
  if (v.comboEvery > 0 && combo >= v.comboEvery) n += Math.floor(combo / v.comboEvery);
  if (perfect) n += v.perfectClear;
  return n;
}

function snapshot(state: BlockFitState): BlockFitSnapshot {
  const { rules: _r, seed: _s, nowMs: _n, boostersUsed: _b, undo: _u, shuffles: _h, attacksReceived: _a, stonesReceived: _sr, ...rest } = state;
  return { ...rest, board: [...state.board], tray: [...state.tray] };
}

export function applyBlockFitAction(prev: BlockFitState, action: BlockFitAction): Result {
  if (action.type === 'start') {
    if (prev.status !== 'ready') return reject(prev, 'ALREADY_STARTED', 'Partija je već počela.');
    const state: BlockFitState = { ...prev, board: [...prev.board], status: 'playing', nowMs: 0 };
    const events: BlockFitEvent[] = [{ type: 'started', timeLimitMs: state.timeLimitMs }];
    state.tray = dealTray(state.rules, state.seed, 0, state.board, state.size, false);
    state.trays = 1;
    events.push({ type: 'trayDealt', tray: state.tray.map((p) => ({ ...p! })), refill: false });
    return { ok: true, state, events };
  }
  if (prev.status === 'ready') return reject(prev, 'NOT_STARTED', 'Partija nije počela.');
  if (prev.status === 'ended') return reject(prev, 'ENDED', 'Partija je gotova.');
  if (action.at < prev.nowMs) return reject(prev, 'TIME_ORDER', 'Vrijeme ide unazad.');

  const state: BlockFitState = { ...prev, board: [...prev.board], tray: [...prev.tray], boostersUsed: { ...prev.boostersUsed }, nowMs: action.at };
  const events: BlockFitEvent[] = [];

  // vrijeme isteklo: partija je gotova prije ove akcije
  if (state.timeLimitMs > 0 && action.at >= state.timeLimitMs) {
    state.nowMs = state.timeLimitMs;
    end(state, 'timeUp', events);
    return { ok: true, state, events };
  }

  switch (action.type) {
    case 'tick':
      return { ok: true, state, events };
    case 'forfeit':
      end(state, 'forfeit', events);
      return { ok: true, state, events };
    case 'raceEnd':
      end(state, 'raceEnded', events);
      return { ok: true, state, events };
    case 'finish':
      if (!state.stuck) return reject(prev, 'NOT_STUCK', 'Ima još mjesta.');
      state.stuck = false;
      end(state, 'noMoves', events);
      return { ok: true, state, events };
    case 'useBooster':
      return useBooster(prev, state, action, events);
    case 'stones': {
      if (!state.rules.versus?.enabled) return reject(prev, 'VERSUS_OFF', 'Dvoboj nije uključen.');
      if (!Number.isInteger(action.count) || action.count < 1 || action.count > 40) return reject(prev, 'BAD_COUNT', 'Pogrešan broj kamenja.');
      const cells = placeStones(state, action.count, createRng(state.seed, 'versus', state.attacksReceived));
      state.attacksReceived++;
      state.stonesReceived += cells.length;
      state.undo = null;
      events.push({ type: 'stonesReceived', cells });
      // komadi u ladici možda više ne staju
      if (!state.stuck) afterPlace(state, events);
      return { ok: true, state, events };
    }
    case 'place': {
      const piece = state.tray[action.slot];
      if (action.slot < 0 || action.slot >= state.tray.length) return reject(prev, 'BAD_SLOT', 'Nema tog mjesta u ladici.');
      if (!piece) return reject(prev, 'EMPTY_SLOT', 'Komad je već postavljen.');
      if (!fits(state.board, state.size, piece.shape, action.x, action.y)) return reject(prev, 'NO_FIT', 'Komad ne staje tu.');

      state.undo = snapshot(prev);
      const placedCells = shapeCells(piece.shape).map(([dx, dy]) => (action.y + dy) * state.size + action.x + dx);
      for (const i of placedCells) state.board[i] = piece.color;
      state.tray[action.slot] = null;
      state.placed++;
      state.cells += placedCells.length;
      state.score += state.rules.scoring.perCell * placedCells.length;
      events.push({ type: 'placed', slot: action.slot, x: action.x, y: action.y, color: piece.color, cells: placedCells });

      const { rows, cols } = linesThrough(state.board, state.size, placedCells);
      const lines = rows.length + cols.length;
      if (lines > 0) {
        state.combo++;
        state.maxCombo = Math.max(state.maxCombo, state.combo);
        const set = new Set<number>();
        for (const y of rows) for (let x = 0; x < state.size; x++) set.add(y * state.size + x);
        for (const x of cols) for (let y = 0; y < state.size; y++) set.add(y * state.size + x);
        const hits: BlockFitEvent[] = [];
        const cells = clearCells(state, [...set].sort((a, b) => a - b), hits);
        const points = clearPoints(state.rules, lines, state.combo);
        state.score += points;
        state.lines += lines;
        events.push({ type: 'cleared', rows, cols, cells, points }, ...hits);
        if (state.combo >= 2) events.push({ type: 'combo', combo: state.combo });
        const perfect = state.board.every((c) => c === 0);
        if (perfect) {
          state.perfectClears++;
          state.score += state.rules.scoring.perfectClear;
          events.push({ type: 'perfectClear', points: state.rules.scoring.perfectClear });
        }
        const stones = attackStones(state.rules, lines, state.combo, perfect);
        if (stones > 0) events.push({ type: 'attack', stones });
      } else {
        state.combo = 0;
      }
      if (targetMet(state)) {
        end(state, 'target', events);
        return { ok: true, state, events };
      }
      if (state.bombLeft !== null) {
        state.bombLeft--;
        events.push({ type: 'bombTick', left: state.bombLeft });
        if (state.bombLeft <= 0) {
          events.push({ type: 'bombExploded' });
          end(state, 'exploded', events);
          return { ok: true, state, events };
        }
      }
      dropStones(state, events);
      const limit = state.rules.limits.pieces;
      if (limit > 0 && state.placed >= limit) {
        end(state, 'outOfPieces', events);
        return { ok: true, state, events };
      }
      afterPlace(state, events);
      return { ok: true, state, events };
    }
  }
}

function useBooster(prev: BlockFitState, state: BlockFitState, action: Extract<BlockFitAction, { type: 'useBooster' }>, events: BlockFitEvent[]): Result {
  const b = action.booster;
  if (!state.rules.boosters.enabled) return reject(prev, 'BOOSTERS_OFF', 'Boosteri nisu uključeni.');
  if (!boosterLeft(state, b)) return reject(prev, 'BOOSTER_LIMIT', 'Nema više ovog boostera u partiji.');
  if (b === 'undo') {
    const u = prev.undo;
    if (!u) return reject(prev, 'NOTHING_TO_UNDO', 'Nema poteza za vratiti.');
    const next: BlockFitState = { ...state, ...u, board: [...u.board], tray: [...u.tray], undo: null };
    next.boostersUsed[b]++;
    events.push({ type: 'boosterUsed', booster: b });
    return { ok: true, state: next, events };
  }
  if (b === 'hammer') {
    const { x, y } = action;
    if (x === undefined || y === undefined || x < 0 || y < 0 || x >= state.size || y >= state.size || state.board[y * state.size + x] === 0) return reject(prev, 'BAD_CELL', 'Tu nema kocke.');
    const i = y * state.size + x;
    if (!hammerable(state, i)) return reject(prev, 'LOCKED', 'Lokot se otvara ključem.');
    state.boostersUsed[b]++;
    state.undo = null;
    const hits: BlockFitEvent[] = [];
    const removed = clearCells(state, [i], hits);
    events.push({ type: 'boosterUsed', booster: b, cells: removed }, ...hits);
  } else {
    state.boostersUsed[b]++;
    state.undo = null;
    state.tray = dealTray(state.rules, state.seed, state.shuffles, state.board, state.size, true, 'shuffle');
    state.shuffles++;
    events.push({ type: 'boosterUsed', booster: b }, { type: 'trayDealt', tray: state.tray.map((p) => ({ ...p! })), refill: true });
  }
  if (targetMet(state)) {
    state.stuck = false;
    end(state, 'target', events);
    return { ok: true, state, events };
  }
  if (state.stuck && anyFits(state)) state.stuck = false;
  return { ok: true, state, events };
}

export function blockFitLegalActions(state: BlockFitState): BlockFitAction[] {
  if (state.status !== 'playing') return [];
  const out: BlockFitAction[] = [];
  state.tray.forEach((p, slot) => {
    if (!p) return;
    for (const { x, y } of placements(state.board, state.size, p.shape)) out.push({ type: 'place', at: state.nowMs, slot, x, y });
  });
  return out;
}

export function buildBlockFitResult(state: BlockFitState): BlockFitResult | null {
  if (state.status !== 'ended' || !state.endReason) return null;
  return {
    score: state.score,
    lines: state.lines,
    placed: state.placed,
    maxCombo: state.maxCombo,
    perfectClears: state.perfectClears,
    endReason: state.endReason,
    durationMs: state.nowMs,
    targetReached: state.endReason === 'target',
    goldCollected: state.goldCollected,
    obstaclesLeft: countObstacles(state.board),
  };
}

/** Linije koje bi se očistile kad se oblik postavi na (x, y) (za zlatni sjaj dok se komad drži iznad table). */
export function previewClear(board: readonly number[], size: number, shape: number, x: number, y: number): { rows: number[]; cols: number[] } {
  if (!fits(board, size, shape, x, y)) return { rows: [], cols: [] };
  const b = [...board];
  const cells = shapeCells(shape).map(([dx, dy]) => (y + dy) * size + x + dx);
  for (const i of cells) b[i] = 1;
  return linesThrough(b, size, cells);
}
