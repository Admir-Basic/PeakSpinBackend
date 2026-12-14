import type { ActionResult } from '@peakspin/engine-core';
import { createRng } from '@peakspin/rng';
import type { BlocksRules } from '@peakspin/rules-schema';
import { boxSize, kindValue, pieceAt, pieceCells, ROTATE_KICKS } from './pieces';
import { BOMB_CELL, CRACKED_ICE_CELL, GARBAGE_CELL, GOLD_CELL, ICE_CELL, isObstacle, KEY_CELL, LOCK_CELL, STONE_CELL, type ActivePiece, BlockKind, BlocksAction, BlocksEndReason, BlocksEvent, BlocksRejectionCode, BlocksResult, BlocksState } from './types';

type Result = ActionResult<BlocksState, BlocksEvent>;

const reject = (state: BlocksState, code: BlocksRejectionCode, message: string = code): Result => ({ ok: false, state, error: { code, message } });

/** Znak početnog reda → polje table. */
const START_CELLS: Record<string, number> = { '.': 0, '#': STONE_CELL, I: ICE_CELL, B: BOMB_CELL, G: GOLD_CELL, K: KEY_CELL, L: LOCK_CELL };

/**
 * Početna tabla: `start.rows` poravnati na dno (red kraći od table se dopuni prazninom, duži se skrati),
 * a ispod njih `start.garbageRows` redova kamenja sa jednom rupom iz seeda.
 */
export function startBoard(rules: BlocksRules, seed: string): number[] {
  const { cols, rows } = rules.board;
  const lines: number[][] = rules.start.rows.map((r) => Array.from({ length: cols }, (_, x) => START_CELLS[r[x] ?? '.'] ?? 0));
  for (let i = 0; i < rules.start.garbageRows; i++) {
    const hole = createRng(seed, 'blocks', 'start', i).int(0, cols - 1);
    lines.push(Array.from({ length: cols }, (_, x) => (x === hole ? 0 : STONE_CELL)));
  }
  const used = lines.slice(-rows);
  return [...new Array<number>((rows - used.length) * cols).fill(0), ...used.flat()];
}

export const obstaclesLeft = (board: readonly number[]) => board.filter(isObstacle).length;

export function createBlocks(rules: BlocksRules, seed: string): BlocksState {
  const { cols, rows } = rules.board;
  const board = startBoard(rules, seed);
  const bombs = board.some((c) => c === BOMB_CELL);
  return {
    rules,
    seed,
    status: 'ready',
    endReason: null,
    nowMs: 0,
    timeLimitMs: rules.time.limitSec * 1000,
    cols,
    rows,
    board,
    active: null,
    pieceIndex: 0,
    hold: null,
    holdUsed: false,
    fallAt: 0,
    lockAt: null,
    lockResets: 0,
    score: 0,
    lines: 0,
    level: 1,
    combo: -1,
    maxCombo: 0,
    pieces: 0,
    quads: 0,
    perfectClears: 0,
    incoming: 0,
    garbageBatches: 0,
    sent: 0,
    received: 0,
    bombLeft: bombs && rules.obstacles.bombPieces > 0 ? rules.obstacles.bombPieces : null,
    goldCollected: 0,
    goldTotal: board.filter((c) => c === GOLD_CELL).length,
    obstaclesStart: obstaclesLeft(board),
    riseAt: rules.boss.riseSec > 0 ? rules.boss.riseSec * 1000 : null,
    rises: 0,
  };
}

/** Visina svake kolone (0 = prazna): mala tabla protivnika u dvoboju i napredak u sobi. */
export function columnHeights(s: Pick<BlocksState, 'board' | 'cols' | 'rows'>): number[] {
  const out: number[] = [];
  for (let x = 0; x < s.cols; x++) {
    let h = 0;
    for (let y = 0; y < s.rows; y++)
      if (s.board[y * s.cols + x] !== 0) {
        h = s.rows - y;
        break;
      }
    out.push(h);
  }
  return out;
}

/** Vrijeme pada za jedno polje na nivou (ms). */
export function fallInterval(rules: BlocksRules, level: number): number {
  const ms = rules.speed.startMs * Math.pow(rules.speed.factorPct / 100, level - 1);
  return Math.max(rules.speed.minMs, Math.round(ms));
}

/** Da li komad stane: unutar table (iznad vrha je dozvoljeno) i na praznim poljima. */
export function fits(s: Pick<BlocksState, 'board' | 'cols' | 'rows'>, p: ActivePiece): boolean {
  for (const [cx, cy] of pieceCells(p.kind, p.rot)) {
    const x = p.x + cx;
    const y = p.y + cy;
    if (x < 0 || x >= s.cols || y >= s.rows) return false;
    if (y >= 0 && s.board[y * s.cols + x] !== 0) return false;
  }
  return true;
}

/** Kocke komada na tabli ([x, y]). */
export const activeCells = (p: ActivePiece): [number, number][] => pieceCells(p.kind, p.rot).map(([cx, cy]) => [p.x + cx, p.y + cy]);

/** Koliko polja komad može pasti (za senku i bacanje). */
export function dropDistance(s: Pick<BlocksState, 'board' | 'cols' | 'rows'>, p: ActivePiece): number {
  let d = 0;
  while (fits(s, { ...p, y: p.y + d + 1 })) d += 1;
  return d;
}

const grounded = (s: BlocksState) => !!s.active && !fits(s, { ...s.active, y: s.active.y + 1 });

/** Sljedeći komadi (za prikaz "dalje"). */
export const nextKinds = (s: BlocksState, count = s.rules.pieces.preview): BlockKind[] => Array.from({ length: count }, (_, i) => pieceAt(s.seed, s.pieceIndex + i));

const draft = (s: BlocksState): BlocksState => ({ ...s, board: [...s.board], active: s.active ? { ...s.active } : null });

export function buildBlocksResult(s: BlocksState): BlocksResult | null {
  if (s.status !== 'ended' || !s.endReason) return null;
  return {
    score: s.score,
    lines: s.lines,
    level: s.level,
    pieces: s.pieces,
    maxCombo: s.maxCombo,
    quads: s.quads,
    perfectClears: s.perfectClears,
    sent: s.sent,
    received: s.received,
    targetReached: s.rules.target.lines > 0 && s.lines >= s.rules.target.lines,
    cleared: s.endReason === 'cleared',
    obstaclesLeft: obstaclesLeft(s.board),
    goldCollected: s.goldCollected,
    goldTotal: s.goldTotal,
    timeLeftMs: s.timeLimitMs > 0 ? Math.max(0, s.timeLimitMs - s.nowMs) : 0,
    endReason: s.endReason,
    durationMs: s.timeLimitMs > 0 ? Math.min(s.nowMs, s.timeLimitMs) : s.nowMs,
  };
}

function finish(s: BlocksState, reason: BlocksEndReason, events: BlocksEvent[]) {
  s.status = 'ended';
  s.endReason = reason;
  s.active = null;
  s.lockAt = null;
  events.push({ type: 'ended', reason, result: buildBlocksResult(s)! });
}

/** Novi komad na vrhu (ili `kind` iz čuvanja). Nema mjesta = kraj. */
function spawn(s: BlocksState, at: number, events: BlocksEvent[], kind?: BlockKind) {
  const k = kind ?? pieceAt(s.seed, s.pieceIndex++);
  const n = boxSize(k);
  const p: ActivePiece = { kind: k, rot: 0, x: Math.floor((s.cols - n) / 2), y: -1 };
  s.lockResets = 0;
  s.lockAt = null;
  if (!fits(s, p)) {
    s.active = null;
    return finish(s, 'topOut', events);
  }
  s.active = p;
  s.fallAt = at + fallInterval(s.rules, s.level);
  if (grounded(s)) s.lockAt = at + s.rules.lock.delayMs;
  events.push({ type: 'spawned', kind: k });
}

/** Dvoboj: koliko sivih redova šalje brisanje (prije poništavanja onih koji čekaju). */
export function attackLines(r: BlocksRules, count: number, combo: number, perfect: boolean): number {
  const v = r.versus;
  let n = count === 1 ? v.single : count === 2 ? v.double : count === 3 ? v.triple : count >= 4 ? v.quad : 0;
  if (perfect) n += v.perfectClear;
  if (v.comboEvery > 0 && combo > 0) n += Math.floor(combo / v.comboEvery);
  return n;
}

/** Rupa u sivim redovima jedne grupe (ista kolona za cijelu grupu, iz seeda i broja grupe). */
export const garbageHole = (seed: string, batch: number, cols: number) => createRng(seed, 'blocks', 'garbage', batch).int(0, cols - 1);

/** Sivi redovi koji čekaju uđu ispod table; ono što izađe preko vrha = kraj. */
function addGarbage(s: BlocksState, events: BlocksEvent[]): boolean {
  const n = Math.min(s.incoming, s.rows);
  s.incoming = 0;
  if (n <= 0) return true;
  const hole = garbageHole(s.seed, s.garbageBatches++, s.cols);
  const pushedOut = s.board.slice(0, n * s.cols).some((c) => c !== 0);
  const row = Array.from({ length: s.cols }, (_, x) => (x === hole ? 0 : GARBAGE_CELL));
  s.board = [...s.board.slice(n * s.cols), ...Array.from({ length: n }, () => row).flat()];
  s.received += n;
  events.push({ type: 'garbageAdded', lines: n, hole });
  return !pushedOut;
}

/**
 * Obriše pune redove. Red sa lokotom nije pun dok je lokot zaključan. Pun red sa ledom se ne briše: led
 * napukne i odbaci kocke komada iz tog reda (rupe se ponovo otvore), pa se red popunjava još jednom.
 * Zlato i ključ se skupe, bomba se ugasi. Ključ pretvori lokote u kamen, pa se provjera ponovi
 * (otključani redovi se obrišu u istom potezu). `rows` = obrisani redovi prvog prolaza (odozgo).
 */
function clearRows(s: BlocksState, events: BlocksEvent[]): { rows: number[]; count: number } {
  const { cols } = s;
  let first: number[] | null = null;
  let count = 0;
  for (let pass = 0; pass < 4; pass++) {
    const full: number[] = [];
    const cracked: number[] = [];
    for (let y = 0; y < s.rows; y++) {
      const row = s.board.slice(y * cols, (y + 1) * cols);
      if (!row.every((c) => c !== 0 && c !== LOCK_CELL)) continue;
      if (row.includes(ICE_CELL)) {
        // led napukne i odbaci kocke komada (1–7) iz reda; kamen i prepreke ostaju
        cracked.push(y);
        for (let x = 0; x < cols; x++) {
          const c = row[x]!;
          s.board[y * cols + x] = c === ICE_CELL ? CRACKED_ICE_CELL : c >= 1 && c <= 7 ? 0 : c;
        }
      } else full.push(y);
    }
    if (cracked.length) events.push({ type: 'iceCracked', count: cracked.length, rows: cracked });
    if (full.length === 0) break;
    first ??= full;
    count += full.length;
    let gold = 0;
    let key = false;
    const out: number[][] = [];
    for (let y = 0; y < s.rows; y++) {
      const row = s.board.slice(y * cols, (y + 1) * cols);
      if (!full.includes(y)) {
        out.push(row);
        continue;
      }
      gold += row.filter((c) => c === GOLD_CELL).length;
      if (row.includes(KEY_CELL)) key = true;
    }
    s.board = [...new Array<number>(full.length * cols).fill(0), ...out.flat()];
    if (gold > 0) {
      const points = gold * s.rules.obstacles.goldPoints * s.level;
      s.goldCollected += gold;
      s.score += points;
      events.push({ type: 'goldCollected', count: gold, points });
    }
    if (s.bombLeft !== null && !s.board.includes(BOMB_CELL)) {
      s.bombLeft = null;
      events.push({ type: 'bombDefused' });
    }
    if (!key) break;
    const locks = s.board.filter((c) => c === LOCK_CELL).length;
    if (locks === 0) break;
    s.board = s.board.map((c) => (c === LOCK_CELL ? STONE_CELL : c));
    events.push({ type: 'unlocked', locks });
  }
  // bomba bez odbrojavanja (bombPieces 0) se gasi i bez bombLeft
  return { rows: first ?? [], count };
}

/** Boss: red kamenja odozdo digne tablu (i komad ako mu smeta); ono što izađe preko vrha = kraj. */
function rise(s: BlocksState, at: number, events: BlocksEvent[]) {
  s.nowMs = at;
  s.riseAt = at + s.rules.boss.riseSec * 1000;
  const hole = createRng(s.seed, 'blocks', 'rise', s.rises++).int(0, s.cols - 1);
  const pushedOut = s.board.slice(0, s.cols).some((c) => c !== 0);
  s.board = [...s.board.slice(s.cols), ...Array.from({ length: s.cols }, (_, x) => (x === hole ? 0 : STONE_CELL))];
  events.push({ type: 'rose', hole });
  if (pushedOut) return finish(s, 'topOut', events);
  const p = s.active;
  if (p && !fits(s, p)) {
    const up = { ...p, y: p.y - 1 };
    if (!fits(s, up)) return finish(s, 'topOut', events);
    s.active = up;
  }
  if (grounded(s)) s.lockAt ??= at + s.rules.lock.delayMs;
  else s.lockAt = null;
}

function lineBase(r: BlocksRules, count: number): number {
  return count === 1 ? r.scoring.single : count === 2 ? r.scoring.double : count === 3 ? r.scoring.triple : count >= 4 ? r.scoring.quad : 0;
}

/** Zaključa komad u trenutku `at`, obriše pune redove, boduje i pusti sljedeći komad. */
function lockPiece(s: BlocksState, at: number, events: BlocksEvent[]) {
  const p = s.active!;
  const cells = activeCells(p);
  const v = kindValue(p.kind);
  s.nowMs = at;
  s.active = null;
  s.lockAt = null;
  s.pieces += 1;
  let above = false;
  for (const [x, y] of cells) {
    if (y < 0) above = true;
    else s.board[y * s.cols + x] = v;
  }
  events.push({ type: 'locked', kind: p.kind, cells });
  if (above) return finish(s, 'topOut', events);

  const { rows: full, count } = clearRows(s, events);
  if (count > 0) {
    s.combo += 1;
    s.maxCombo = Math.max(s.maxCombo, s.combo);
    const perfect = s.board.every((c) => c === 0);
    let points = lineBase(s.rules, count) * s.level;
    if (s.combo > 0) points += s.rules.scoring.comboStep * s.combo * s.level;
    if (perfect) {
      points += s.rules.scoring.perfectClear * s.level;
      s.perfectClears += 1;
    }
    if (count >= 4) s.quads += 1;
    s.score += points;
    s.lines += count;
    events.push({ type: 'cleared', rows: full, count, points, combo: s.combo, perfect });
    if (s.rules.versus.enabled) {
      let attack = attackLines(s.rules, count, s.combo, perfect);
      // svoje brisanje prvo poništi redove koji čekaju, ostatak ide protivnicima
      const cancel = Math.min(attack, s.incoming);
      if (cancel > 0) {
        s.incoming -= cancel;
        attack -= cancel;
        events.push({ type: 'garbageCancelled', lines: cancel, incoming: s.incoming });
      }
      if (attack > 0) {
        s.sent += attack;
        events.push({ type: 'attack', lines: attack });
      }
    }
    const level = 1 + Math.floor(s.lines / s.rules.speed.linesPerLevel);
    if (level > s.level) {
      s.level = level;
      events.push({ type: 'levelUp', level });
    }
    if (s.rules.target.lines > 0 && s.lines >= s.rules.target.lines) return finish(s, 'target', events);
    if (s.rules.obstacles.clearToWin && s.obstaclesStart > 0 && obstaclesLeft(s.board) === 0) return finish(s, 'cleared', events);
  } else {
    s.combo = -1;
    // dvoboj: komad bez brisanja pusti sive redove koji čekaju
    if (s.incoming > 0 && !addGarbage(s, events)) return finish(s, 'topOut', events);
  }
  // bomba odbrojava svaki zaključan komad (obrisana je ugašena u clearRows)
  if (s.bombLeft !== null) {
    s.bombLeft -= 1;
    events.push({ type: 'bombTick', left: s.bombLeft });
    if (s.bombLeft <= 0) {
      events.push({ type: 'bombExploded' });
      return finish(s, 'exploded', events);
    }
  }

  s.holdUsed = false;
  spawn(s, at, events);
}

/**
 * Pusti vrijeme do `to`: komad pada polje po polje (`fallAt`), a na dnu se zaključa (`lockAt`).
 * Vremena su apsolutna, pa je advance(advance(s, t1), t2) isto što i advance(s, t2): ekran smije
 * osvježavati koliko hoće, replay dobije isto stanje.
 */
function advance(s: BlocksState, to: number, events: BlocksEvent[]) {
  const limit = s.timeLimitMs > 0 ? s.timeLimitMs : Infinity;
  const end = Math.min(to, limit);
  while (s.status === 'playing' && s.active) {
    const g = grounded(s);
    if (g && s.lockAt === null) s.lockAt = s.nowMs + s.rules.lock.delayMs;
    // boss: red kamenja dolazi prije pada ili zaključavanja koji su u isto vrijeme ili kasnije
    const next = g ? s.lockAt! : Math.max(s.fallAt, s.nowMs);
    if (s.riseAt !== null && s.riseAt <= next && s.riseAt <= end) {
      rise(s, Math.max(s.riseAt, s.nowMs), events);
      continue;
    }
    if (g) {
      if (s.lockAt! > end) break;
      lockPiece(s, s.lockAt!, events);
      continue;
    }
    const t = next;
    if (t > end) break;
    s.nowMs = t;
    s.active.y += 1;
    s.fallAt = t + fallInterval(s.rules, s.level);
    if (grounded(s)) s.lockAt = t + s.rules.lock.delayMs;
  }
  if (s.status !== 'playing') return;
  s.nowMs = Math.max(s.nowMs, end);
  if (to >= limit) {
    s.nowMs = limit;
    finish(s, 'timeUp', events);
  }
}

/** Poslije pomjeranja ili okreta: na dnu se kašnjenje ponovo pokreće (do maxResets), u zraku komad nastavlja padati. */
function afterShift(s: BlocksState, wasGrounded: boolean) {
  if (grounded(s)) {
    if (s.lockAt === null) s.lockAt = s.nowMs + s.rules.lock.delayMs;
    else if (s.lockResets < s.rules.lock.maxResets) {
      s.lockAt = s.nowMs + s.rules.lock.delayMs;
      s.lockResets += 1;
    }
  } else {
    s.lockAt = null;
    if (wasGrounded) s.fallAt = s.nowMs + fallInterval(s.rules, s.level);
  }
}

export function applyBlocksAction(state: BlocksState, action: BlocksAction): Result {
  const events: BlocksEvent[] = [];
  if (action.type === 'start') {
    if (state.status !== 'ready') return reject(state, 'ALREADY_STARTED');
    const s = draft(state);
    s.status = 'playing';
    events.push({ type: 'started', timeLimitMs: s.timeLimitMs });
    spawn(s, 0, events);
    return { ok: true, state: s, events };
  }
  if (state.status === 'ready') return reject(state, 'NOT_STARTED');
  if (state.status === 'ended') return reject(state, 'ENDED');
  if (action.at < state.nowMs) return reject(state, 'TIME_ORDER', `at ${action.at} < ${state.nowMs}`);

  const s = draft(state);
  if (action.type === 'forfeit') {
    s.nowMs = action.at;
    finish(s, 'forfeit', events);
    return { ok: true, state: s, events };
  }
  advance(s, action.at, events);
  // vrijeme je isteklo ili se tabla napunila prije ove akcije: akcija nema efekta, kraj ostaje
  if (s.status !== 'playing' || !s.active) return { ok: true, state: s, events };

  const p = s.active;
  switch (action.type) {
    case 'tick':
      return { ok: true, state: s, events };
    case 'raceEnd':
      finish(s, 'raceEnded', events);
      return { ok: true, state: s, events };

    case 'garbage': {
      if (!s.rules.versus.enabled) return reject(state, 'VERSUS_OFF');
      if (!Number.isInteger(action.lines) || action.lines < 1 || action.lines > 40) return reject(state, 'BAD_LINES');
      s.incoming += action.lines;
      events.push({ type: 'garbageQueued', lines: action.lines, incoming: s.incoming });
      return { ok: true, state: s, events };
    }

    case 'move': {
      const was = grounded(s);
      const next = { ...p, x: p.x + action.dx };
      if (!fits(s, next)) return reject(state, 'BLOCKED');
      s.active = next;
      afterShift(s, was);
      events.push({ type: 'moved', dx: action.dx });
      return { ok: true, state: s, events };
    }

    case 'rotate': {
      if (p.kind === 'O') return reject(state, 'NO_ROTATE');
      const was = grounded(s);
      const rot = (p.rot + action.dir + 4) % 4;
      for (const [kx, ky] of ROTATE_KICKS) {
        const next = { ...p, rot, x: p.x + kx, y: p.y + ky };
        if (!fits(s, next)) continue;
        s.active = next;
        afterShift(s, was);
        events.push({ type: 'rotated', dir: action.dir, kicked: kx !== 0 || ky !== 0 });
        return { ok: true, state: s, events };
      }
      return reject(state, 'BLOCKED');
    }

    case 'softDrop': {
      if (grounded(s)) return reject(state, 'GROUNDED');
      s.active = { ...p, y: p.y + 1 };
      s.score += s.rules.scoring.softDropPerCell;
      s.fallAt = s.nowMs + fallInterval(s.rules, s.level);
      if (grounded(s)) s.lockAt = s.nowMs + s.rules.lock.delayMs;
      return { ok: true, state: s, events };
    }

    case 'hardDrop': {
      const d = dropDistance(s, p);
      s.active = { ...p, y: p.y + d };
      s.score += d * s.rules.scoring.hardDropPerCell;
      events.push({ type: 'hardDropped', distance: d });
      lockPiece(s, s.nowMs, events);
      return { ok: true, state: s, events };
    }

    case 'hold': {
      if (!s.rules.pieces.hold) return reject(state, 'HOLD_DISABLED');
      if (s.holdUsed) return reject(state, 'HOLD_USED');
      const prev = s.hold;
      s.hold = p.kind;
      s.holdUsed = true;
      events.push({ type: 'held', kind: p.kind, swapped: prev });
      spawn(s, s.nowMs, events, prev ?? undefined);
      return { ok: true, state: s, events };
    }
  }
}

/** Akcije za bota i testove (okret može biti odbijen kad nijedan pomak ne stane). */
export function blocksLegalActions(s: BlocksState): BlocksAction[] {
  if (s.status === 'ready') return [{ type: 'start', at: 0 }];
  if (s.status !== 'playing' || !s.active) return [];
  const at = s.nowMs;
  const p = s.active;
  const out: BlocksAction[] = [];
  if (fits(s, { ...p, x: p.x - 1 })) out.push({ type: 'move', at, dx: -1 });
  if (fits(s, { ...p, x: p.x + 1 })) out.push({ type: 'move', at, dx: 1 });
  if (p.kind !== 'O') out.push({ type: 'rotate', at, dir: 1 }, { type: 'rotate', at, dir: -1 });
  if (!grounded(s)) out.push({ type: 'softDrop', at });
  out.push({ type: 'hardDrop', at });
  if (s.rules.pieces.hold && !s.holdUsed) out.push({ type: 'hold', at });
  return out;
}
