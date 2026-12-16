import type { ActionResult } from '@peakspin/engine-core';
import { createRng } from '@peakspin/rng';
import type { HexaRules } from '@peakspin/rules-schema';
import { cellAt, hexGeometry, rowRange, type HexGeometry } from './geometry';
import { HEX_SHAPES, hexShapeCellCount, hexShapeCells } from './shapes';
import { HEX_START_CELL, HOLE, HONEY, ICE, ICE_CRACKED, STONE, isHexObstacle, type HexTrayPiece, type HexaAction, type HexaBooster, type HexaEndReason, type HexaEvent, type HexaRejectionCode, type HexaResult, type HexaSnapshot, type HexaState } from './types';

type Result = ActionResult<HexaState, HexaEvent>;

const reject = (state: HexaState, code: HexaRejectionCode, message: string): Result => ({ ok: false, state, error: { code, message } });

/** Geometrija table za pravila (poluprečnik + rupe iz početne table). */
export const geometryOf = (rules: HexaRules): HexGeometry => hexGeometry(rules.board.radius, rules.start.rows);

/** Početna tabla i cvijeće iz `start.rows` (kraći red ili manje redova = prazno). */
export function startHexBoard(rules: HexaRules): { board: number[]; flowers: number[] } {
  const R = rules.board.radius;
  const g = geometryOf(rules);
  const board = new Array<number>(g.cells.length).fill(0);
  const flowers: number[] = [];
  for (let row = 0; row < g.rows; row++) {
    const text = rules.start.rows[row] ?? '';
    const { r, q0, q1 } = rowRange(R, row);
    for (let q = q0; q <= q1; q++) {
      const ch = text[q - q0];
      if (!ch) continue;
      const i = g.index.get(`${q},${r}`)!;
      board[i] = ch >= '1' && ch <= '7' ? Number(ch) : (HEX_START_CELL[ch] ?? 0);
      if (ch === 'F') flowers.push(i);
    }
  }
  return { board, flowers };
}

export const countHexObstacles = (board: readonly number[]) => board.filter(isHexObstacle).length;

export function createHexa(rules: HexaRules, seed: string): HexaState {
  const { board, flowers } = startHexBoard(rules);
  return {
    rules,
    seed,
    status: 'ready',
    endReason: null,
    nowMs: 0,
    timeLimitMs: rules.time.limitSec * 1000,
    radius: rules.board.radius,
    board,
    flowers,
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
    honeyCollected: 0,
    flowersCollected: 0,
    obstaclesStart: countHexObstacles(board),
    stuck: false,
    boostersUsed: { undo: 0, hammer: 0, shuffle: 0 },
    shuffles: 0,
    undo: null,
    attacksReceived: 0,
    stonesReceived: 0,
  };
}

/** Polja koja komad zauzima kad mu je sidro na polju `cell` (null = ne staje u tablu). */
export function hexPieceCells(g: HexGeometry, shape: number, cell: number): number[] | null {
  const base = g.cells[cell];
  if (!base || g.hole[cell]) return null;
  const out: number[] = [];
  for (const [dq, dr] of hexShapeCells(shape)) {
    const i = cellAt(g, base.q + dq, base.r + dr);
    if (i < 0) return null;
    out.push(i);
  }
  return out;
}

/** Može li oblik stati sa sidrom na polju `cell`? */
export function hexFits(g: HexGeometry, board: readonly number[], shape: number, cell: number): boolean {
  const cells = hexPieceCells(g, shape, cell);
  return !!cells && cells.every((i) => board[i] === 0);
}

/** Sva polja na koja oblik staje (sidro). */
export function hexPlacements(g: HexGeometry, board: readonly number[], shape: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < board.length; i++) if (hexFits(g, board, shape, i)) out.push(i);
  return out;
}

export function hexCanPlaceAnywhere(g: HexGeometry, board: readonly number[], shape: number): boolean {
  for (let i = 0; i < board.length; i++) if (hexFits(g, board, shape, i)) return true;
  return false;
}

export function hexAnyFits(state: Pick<HexaState, 'board' | 'tray' | 'rules'>): boolean {
  const g = geometryOf(state.rules);
  return state.tray.some((p) => p !== null && hexCanPlaceAnywhere(g, state.board, p.shape));
}

export function hexAllowedShapes(rules: HexaRules): number[] {
  const out: number[] = [];
  HEX_SHAPES.forEach((_, i) => hexShapeCellCount(i) <= rules.pieces.maxCells && out.push(i));
  return out;
}

/** Nova ladica iz toka `tray/<broj>`; sa pomoći bar jedan komad staje (najveći koji staje). */
export function dealHexTray(rules: HexaRules, seed: string, trayNo: number, board: readonly number[], forceFit: boolean, stream = 'tray'): HexTrayPiece[] {
  const g = geometryOf(rules);
  const rng = createRng(seed, stream, trayNo);
  const allowed = hexAllowedShapes(rules);
  const items = allowed.map((i) => ({ value: i, weight: HEX_SHAPES[i]!.weight }));
  const tray: HexTrayPiece[] = [];
  for (let k = 0; k < rules.pieces.tray; k++) {
    const shape = rng.weighted(items);
    tray.push({ shape, color: HEX_SHAPES[shape]!.color });
  }
  if ((rules.pieces.assist || forceFit) && !tray.some((p) => hexCanPlaceAnywhere(g, board, p.shape))) {
    const fitting = allowed.filter((i) => hexCanPlaceAnywhere(g, board, i)).sort((a, b) => hexShapeCellCount(b) - hexShapeCellCount(a) || a - b);
    const best = fitting[0];
    if (best !== undefined) tray[0] = { shape: best, color: HEX_SHAPES[best]!.color };
  }
  return tray;
}

const lineFull = (g: HexGeometry, board: readonly number[], li: number) => g.lines[li]!.cells.every((i) => board[i] !== 0);

/** Puni redovi kroz zadana polja (samo njih je ovaj potez mogao napuniti). */
export function hexLinesThrough(g: HexGeometry, board: readonly number[], cells: readonly number[]): number[] {
  const set = new Set<number>();
  for (const i of cells) for (const li of g.linesOf[i] ?? []) set.add(li);
  return [...set].filter((li) => lineFull(g, board, li)).sort((a, b) => a - b);
}

/** Bodovi za čišćenje `lines` redova sa `cells` polja odjednom u nizu `combo`. */
export function hexClearPoints(rules: HexaRules, lines: number, cells: number, combo: number): number {
  if (lines <= 0) return 0;
  const s = rules.scoring;
  return s.perLineCell * cells + s.multiBonus * (lines - 1) * lines + (combo >= 2 ? s.comboStep * combo : 0);
}

function end(state: HexaState, reason: HexaEndReason, events: HexaEvent[]): void {
  state.status = 'ended';
  state.endReason = reason;
  events.push({ type: 'ended', reason });
}

function afterPlace(state: HexaState, events: HexaEvent[]): void {
  if (state.tray.every((p) => p === null)) {
    state.tray = dealHexTray(state.rules, state.seed, state.trays, state.board, false);
    state.trays++;
    events.push({ type: 'trayDealt', tray: state.tray.map((p) => ({ ...p! })), refill: false });
  }
  if (hexAnyFits(state)) return;
  if (state.rules.zen.refillWhenStuck) {
    state.tray = dealHexTray(state.rules, state.seed, state.trays, state.board, true);
    state.trays++;
    state.refills++;
    events.push({ type: 'trayDealt', tray: state.tray.map((p) => ({ ...p! })), refill: true });
    if (hexAnyFits(state)) return;
  }
  if (boosterHelps(state)) {
    state.stuck = true;
    events.push({ type: 'stuck' });
    return;
  }
  end(state, 'noMoves', events);
}

const boosterLeft = (state: HexaState, b: HexaBooster) => state.rules.boosters.enabled && state.boostersUsed[b] < state.rules.boosters.maxPerMatch[b];
const hammerable = (state: HexaState, i: number) => state.board[i] !== 0 && state.board[i] !== HOLE;

function boosterHelps(state: HexaState): boolean {
  if (boosterLeft(state, 'shuffle')) return true;
  if (boosterLeft(state, 'undo') && state.undo) return true;
  return boosterLeft(state, 'hammer') && state.board.some((_, i) => hammerable(state, i));
}

/** Skini polja (čišćenje ili čekić): led napukne, med se skupi. Vraća nestala polja (za bljesak). */
function clearCells(state: HexaState, cells: readonly number[], events: HexaEvent[]): { i: number; color: number }[] {
  const removed: { i: number; color: number }[] = [];
  const cracked: number[] = [];
  const honey: number[] = [];
  for (const i of cells) {
    const c = state.board[i]!;
    if (c === 0 || c === HOLE) continue;
    if (c === ICE) {
      state.board[i] = ICE_CRACKED;
      cracked.push(i);
      continue;
    }
    state.board[i] = 0;
    removed.push({ i, color: c });
    if (c === HONEY) honey.push(i);
  }
  if (cracked.length) events.push({ type: 'iceCracked', cells: cracked });
  if (honey.length) {
    const points = honey.length * state.rules.obstacles.honeyPoints;
    state.honeyCollected += honey.length;
    state.score += points;
    events.push({ type: 'honeyCollected', cells: honey, points });
  }
  return removed;
}

/** Cilj kampanje: svi zadani dijelovi ispunjeni (bez ijednog zadanog dijela nema cilja). */
export function hexTargetMet(state: Pick<HexaState, 'rules' | 'score' | 'lines' | 'board' | 'honeyCollected' | 'flowers'>): boolean {
  const t = state.rules.target;
  if (t.score <= 0 && t.lines <= 0 && t.honey <= 0 && !t.flowers && !t.obstacles) return false;
  return (
    (t.score <= 0 || state.score >= t.score) &&
    (t.lines <= 0 || state.lines >= t.lines) &&
    (t.honey <= 0 || state.honeyCollected >= t.honey) &&
    (!t.flowers || state.flowers.length === 0) &&
    (!t.obstacles || countHexObstacles(state.board) === 0)
  );
}

/** Kamenje na nasumična prazna polja koja ne pune red; vraća polja. */
function placeStones(state: HexaState, stones: number, rng: ReturnType<typeof createRng>): number[] {
  const g = geometryOf(state.rules);
  const cells: number[] = [];
  for (let k = 0; k < stones; k++) {
    const free = state.board.flatMap((c, i) => {
      if (c !== 0 || state.flowers.includes(i)) return [];
      const b = [...state.board];
      b[i] = STONE;
      return hexLinesThrough(g, b, [i]).length > 0 ? [] : [i];
    });
    if (!free.length) break;
    const i = free[rng.int(0, free.length - 1)]!;
    state.board[i] = STONE;
    cells.push(i);
  }
  return cells;
}

function dropStones(state: HexaState, events: HexaEvent[]): void {
  const { stoneEvery, stones } = state.rules.boss;
  if (stoneEvery <= 0 || state.placed % stoneEvery !== 0) return;
  const cells = placeStones(state, stones, createRng(state.seed, 'boss', state.placed));
  if (cells.length) events.push({ type: 'stonesDropped', cells });
}

/** Dvoboj: koliko kamenja šalje čišćenje `lines` redova odjednom (jedan red ne šalje ništa). */
export function hexAttackStones(rules: HexaRules, lines: number, perfect: boolean): number {
  const v = rules.versus;
  if (!v?.enabled || lines <= 0) return 0;
  let n = lines >= 3 ? v.triple : lines === 2 ? v.double : 0;
  if (perfect) n += v.perfectClear;
  return n;
}

function snapshot(state: HexaState): HexaSnapshot {
  const { rules: _r, seed: _s, nowMs: _n, boostersUsed: _b, undo: _u, shuffles: _h, attacksReceived: _a, stonesReceived: _sr, ...rest } = state;
  return { ...rest, board: [...state.board], tray: [...state.tray], flowers: [...state.flowers] };
}

export function applyHexaAction(prev: HexaState, action: HexaAction): Result {
  if (action.type === 'start') {
    if (prev.status !== 'ready') return reject(prev, 'ALREADY_STARTED', 'Partija je već počela.');
    const state: HexaState = { ...prev, board: [...prev.board], flowers: [...prev.flowers], status: 'playing', nowMs: 0 };
    const events: HexaEvent[] = [{ type: 'started', timeLimitMs: state.timeLimitMs }];
    state.tray = dealHexTray(state.rules, state.seed, 0, state.board, false);
    state.trays = 1;
    events.push({ type: 'trayDealt', tray: state.tray.map((p) => ({ ...p! })), refill: false });
    return { ok: true, state, events };
  }
  if (prev.status === 'ready') return reject(prev, 'NOT_STARTED', 'Partija nije počela.');
  if (prev.status === 'ended') return reject(prev, 'ENDED', 'Partija je gotova.');
  if (action.at < prev.nowMs) return reject(prev, 'TIME_ORDER', 'Vrijeme ide unazad.');

  const state: HexaState = { ...prev, board: [...prev.board], flowers: [...prev.flowers], tray: [...prev.tray], boostersUsed: { ...prev.boostersUsed }, nowMs: action.at };
  const events: HexaEvent[] = [];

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
      if (!state.stuck) afterPlace(state, events);
      return { ok: true, state, events };
    }
    case 'place': {
      const g = geometryOf(state.rules);
      if (action.slot < 0 || action.slot >= state.tray.length) return reject(prev, 'BAD_SLOT', 'Nema tog mjesta u ladici.');
      const piece = state.tray[action.slot];
      if (!piece) return reject(prev, 'EMPTY_SLOT', 'Komad je već postavljen.');
      const placedCells = Number.isInteger(action.cell) ? hexPieceCells(g, piece.shape, action.cell) : null;
      if (!placedCells || placedCells.some((i) => state.board[i] !== 0)) return reject(prev, 'NO_FIT', 'Komad ne staje tu.');

      state.undo = snapshot(prev);
      for (const i of placedCells) state.board[i] = piece.color;
      state.tray[action.slot] = null;
      state.placed++;
      state.cells += placedCells.length;
      state.score += state.rules.scoring.perCell * placedCells.length;
      events.push({ type: 'placed', slot: action.slot, cell: action.cell, color: piece.color, cells: placedCells });

      // cvijeće pod komadom
      const flowers = placedCells.filter((i) => state.flowers.includes(i));
      if (flowers.length) {
        state.flowers = state.flowers.filter((i) => !flowers.includes(i));
        state.flowersCollected += flowers.length;
        const points = flowers.length * state.rules.obstacles.flowerPoints;
        state.score += points;
        events.push({ type: 'flowerCollected', cells: flowers, points });
      }

      const lines = hexLinesThrough(g, state.board, placedCells);
      if (lines.length > 0) {
        state.combo++;
        state.maxCombo = Math.max(state.maxCombo, state.combo);
        const set = new Set<number>();
        for (const li of lines) for (const i of g.lines[li]!.cells) set.add(i);
        const hits: HexaEvent[] = [];
        const all = [...set].sort((a, b) => a - b);
        const cells = clearCells(state, all, hits);
        const points = hexClearPoints(state.rules, lines.length, all.length, state.combo);
        state.score += points;
        state.lines += lines.length;
        events.push({ type: 'cleared', lines, cells, points }, ...hits);
        if (state.combo >= 2) events.push({ type: 'combo', combo: state.combo });
        // prazno saće vrijedi samo kad je potez očistio i nešto što je već bilo na tabli
        // (na tabli poluprečnika 3 ivica ima 4 polja, pa bi jedan komad na praznoj tabli bio "prazno saće")
        const perfect = prev.board.some((c) => c !== 0 && c !== HOLE) && state.board.every((c) => c === 0 || c === HOLE);
        if (perfect) {
          state.perfectClears++;
          state.score += state.rules.scoring.perfectClear;
          events.push({ type: 'perfectClear', points: state.rules.scoring.perfectClear });
        }
        const stones = hexAttackStones(state.rules, lines.length, perfect);
        if (stones > 0) events.push({ type: 'attack', stones });
      } else {
        state.combo = 0;
      }
      if (hexTargetMet(state)) {
        end(state, 'target', events);
        return { ok: true, state, events };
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

function useBooster(prev: HexaState, state: HexaState, action: Extract<HexaAction, { type: 'useBooster' }>, events: HexaEvent[]): Result {
  const b = action.booster;
  if (!state.rules.boosters.enabled) return reject(prev, 'BOOSTERS_OFF', 'Boosteri nisu uključeni.');
  if (!boosterLeft(state, b)) return reject(prev, 'BOOSTER_LIMIT', 'Nema više ovog boostera u partiji.');
  if (b === 'undo') {
    const u = prev.undo;
    if (!u) return reject(prev, 'NOTHING_TO_UNDO', 'Nema poteza za vratiti.');
    const next: HexaState = { ...state, ...u, board: [...u.board], tray: [...u.tray], flowers: [...u.flowers], undo: null };
    next.boostersUsed[b]++;
    events.push({ type: 'boosterUsed', booster: b });
    return { ok: true, state: next, events };
  }
  if (b === 'hammer') {
    const i = action.cell;
    if (i === undefined || !Number.isInteger(i) || i < 0 || i >= state.board.length || !hammerable(state, i)) return reject(prev, 'BAD_CELL', 'Tu nema šestougla.');
    state.boostersUsed[b]++;
    state.undo = null;
    const hits: HexaEvent[] = [];
    const removed = clearCells(state, [i], hits);
    events.push({ type: 'boosterUsed', booster: b, cells: removed }, ...hits);
  } else {
    state.boostersUsed[b]++;
    state.undo = null;
    state.tray = dealHexTray(state.rules, state.seed, state.shuffles, state.board, true, 'shuffle');
    state.shuffles++;
    events.push({ type: 'boosterUsed', booster: b }, { type: 'trayDealt', tray: state.tray.map((p) => ({ ...p! })), refill: true });
  }
  if (hexTargetMet(state)) {
    state.stuck = false;
    end(state, 'target', events);
    return { ok: true, state, events };
  }
  if (state.stuck && hexAnyFits(state)) state.stuck = false;
  return { ok: true, state, events };
}

export function hexaLegalActions(state: HexaState): HexaAction[] {
  if (state.status !== 'playing') return [];
  const g = geometryOf(state.rules);
  const out: HexaAction[] = [];
  state.tray.forEach((p, slot) => {
    if (!p) return;
    for (const cell of hexPlacements(g, state.board, p.shape)) out.push({ type: 'place', at: state.nowMs, slot, cell });
  });
  return out;
}

export function buildHexaResult(state: HexaState): HexaResult | null {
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
    honeyCollected: state.honeyCollected,
    flowersCollected: state.flowersCollected,
    flowersLeft: state.flowers.length,
    obstaclesLeft: countHexObstacles(state.board),
  };
}

/** Redovi koji bi se očistili kad se oblik postavi sa sidrom na `cell` (zlatni sjaj dok se komad drži). */
export function hexPreviewClear(rules: HexaRules, board: readonly number[], shape: number, cell: number): number[] {
  const g = geometryOf(rules);
  const cells = hexPieceCells(g, shape, cell);
  if (!cells || cells.some((i) => board[i] !== 0)) return [];
  const b = [...board];
  for (const i of cells) b[i] = 1;
  return hexLinesThrough(g, b, cells);
}
