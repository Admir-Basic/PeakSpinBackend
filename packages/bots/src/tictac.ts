import { createRng, type Rng } from '@peakspin/rng';
import { DRAWN, EMPTY, TICTAC_LINES, TictacEngine, applyTictacAction, tictacMoves, type TictacAction, type TictacResult, type TictacState } from '@peakspin/engine-tictac';
import type { TictacRules } from '@peakspin/rules-schema';

/** Težina bota za Iks-oks (PLAN A18.4). */
export type TictacBotLevel = 'easy' | 'medium' | 'hard';

const WIN = 1_000_000;

/** potez bez vremena (vrijeme se doda na kraju) */
type Move = Exclude<TictacAction, { type: 'start' } | { type: 'timeout' } | { type: 'resign' }>;

function after(s: TictacState, m: Move): TictacState {
  const r = applyTictacAction(s, { ...m, at: s.nowMs });
  if (!r.ok) throw new Error(`bot: ${r.error.code}`);
  return r.state;
}

/** vrijednost završene partije za mjesto `me` (brža pobjeda bolja, kasniji poraz bolji) */
function terminal(s: TictacState, me: number): number {
  if (s.winner === null) return 0;
  return s.winner === me ? WIN - s.played : -WIN + s.played;
}

// ─────────────────────────── procjena pozicije ───────────────────────────

/** niz 3 × 3: koliko vrijedi za `me` (dva u nizu sa praznim trećim = prijetnja) */
function lineScore(owners: readonly number[], me: number, offset = 0, open = (_c: number) => true): number {
  let v = 0;
  for (const [a, b, c] of TICTAC_LINES) {
    let mine = 0;
    let theirs = 0;
    let free = 0;
    for (const k of [a, b, c]) {
      const o = owners[offset + k];
      if (o === me) mine++;
      else if (o === EMPTY || o === undefined) {
        if (open(offset + k)) free++;
      } else theirs++;
    }
    if (theirs === 0 && mine > 0) v += mine === 2 && free === 1 ? 12 : mine;
    if (mine === 0 && theirs > 0) v -= theirs === 2 && free === 1 ? 12 : theirs;
  }
  return v;
}

function evaluate(s: TictacState, me: number): number {
  if (s.status === 'ended') return terminal(s, me);
  if (s.mode === 'ultimate') {
    // osvojene table, nizovi velikih tabli, prijetnje u otvorenim malim tablama, sredina
    let v = 0;
    for (let b = 0; b < 9; b++) {
      const o = s.boards[b];
      const w = b === 4 ? 1.5 : b % 2 === 0 ? 1.2 : 1;
      if (o === me) v += 100 * w;
      else if (o !== EMPTY && o !== DRAWN) v -= 100 * w;
      else if (o === EMPTY) v += lineScore(s.cells, me, b * 9) * 2 * w;
    }
    const bigOwners = s.boards.map((o) => (o === DRAWN ? 99 : o));
    v += lineScore(bigOwners, me) * 30;
    // slobodan izbor table za protivnika je loš za onoga ko ga je dao
    if (s.next < 0) v += s.current === me ? 25 : -25;
    return v;
  }
  if (s.mode === 'nesting') {
    // gornje figure u nizovima; polje je "otvoreno" ako ga zaliha igrača može pokriti
    let v = lineScore(s.cells, me) * 4;
    for (let c = 0; c < 9; c++) {
      const st = s.stacks[c]!;
      const top = st[st.length - 1];
      if (!top) continue;
      const w = (top.size + 1) * (c === 4 ? 3 : 1);
      v += top.seat === me ? w : -w;
    }
    const r = s.reserve;
    v += ((r[me]![2] ?? 0) - (r[1 - me]![2] ?? 0)) * 6;
    return v;
  }
  return lineScore(s.cells, me) * 3;
}

// ─────────────────────────── pretraga ───────────────────────────

interface Search {
  nodes: number;
  budget: number;
  out: boolean;
}

/** potezi sa pobjedom prvo, pa Tabla u tabli: oni koji osvajaju malu tablu */
function ordered(s: TictacState): Move[] {
  const list = tictacMoves(s) as Move[];
  if (s.mode === 'classic') {
    const pri = [4, 0, 2, 6, 8, 1, 3, 5, 7];
    return list.sort((a, b) => pri.indexOf((a as { cell: number }).cell) - pri.indexOf((b as { cell: number }).cell));
  }
  return list;
}

function negamax(s: TictacState, depth: number, alpha: number, beta: number, sr: Search): number {
  const me = s.current;
  if (s.status === 'ended') return terminal(s, me);
  if (depth === 0) return evaluate(s, me);
  if (sr.nodes > sr.budget) {
    sr.out = true;
    return evaluate(s, me);
  }
  let best = -Infinity;
  for (const m of ordered(s)) {
    // broji se svaka izvedena pozicija (ona košta, ne čvor)
    sr.nodes++;
    const n = after(s, m);
    // poslije poteza je na potezu protivnik (ili je partija gotova)
    const v = n.status === 'ended' ? terminal(n, me) : -negamax(n, depth - 1, -beta, -alpha, sr);
    if (v > best) best = v;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }
  return best === -Infinity ? 0 : best;
}

/**
 * Vrijednost svakog poteza (iterativno produbljivanje do `maxDepth`). `budget` je ukupan broj čvorova za sve dubine,
 * jer telefon (Hermes, bez JIT-a) je ~20 puta sporiji od Nodea: potez bota mora ostati ispod ~1 s.
 */
function rankMoves(s: TictacState, maxDepth: number, budget: number): { move: Move; value: number }[] {
  const moves = ordered(s);
  let ranked = moves.map((move) => ({ move, value: 0 }));
  let used = 0;
  for (let d = 1; d <= maxDepth; d++) {
    const sr: Search = { nodes: 0, budget: Math.max(1, budget - used), out: false };
    const next = moves.map((move) => {
      const n = after(s, move);
      const value = n.status === 'ended' ? terminal(n, s.current) : -negamax(n, d - 1, -Infinity, Infinity, sr);
      return { move, value };
    });
    if (sr.out && d > 1) break;
    ranked = next;
    used += sr.nodes;
    if (sr.out) break;
  }
  return ranked;
}

// ─────────────────────────── savršen Klasik ───────────────────────────

const perfectMemo = new Map<string, number>();

/** Klasik bez spužve: tačna vrijednost pozicije za igrača na potezu (memo). */
function perfect(s: TictacState): number {
  const key = s.cells.join(',') + '|' + s.current;
  const hit = perfectMemo.get(key);
  if (hit !== undefined) return hit;
  let best = -Infinity;
  for (const m of tictacMoves(s) as Move[]) {
    const n = after(s, m);
    const v = n.status === 'ended' ? terminal(n, s.current) : -perfect(n);
    if (v > best) best = v;
  }
  const out = best === -Infinity ? 0 : best;
  perfectMemo.set(key, out);
  return out;
}

function pickBest(list: { move: Move; value: number }[], rng: Rng, slack = 0): Move {
  const top = Math.max(...list.map((x) => x.value));
  const near = list.filter((x) => x.value >= top - slack);
  return rng.pick(near).move;
}

/** potez koji odmah pobjeđuje, ili koji sprečava protivnikovu pobjedu u jednom potezu */
function immediate(s: TictacState): { win?: Move; block?: Move } {
  const me = s.current;
  const moves = tictacMoves(s) as Move[];
  const win = moves.find((m) => {
    const n = after(s, m);
    return n.status === 'ended' && n.winner === me;
  });
  if (win) return { win };
  // potez posle kojeg protivnik nema pobjedu u jednom potezu
  const safe = moves.filter((m) => {
    const n = after(s, m);
    if (n.status === 'ended') return n.winner !== 1 - me;
    return !(tictacMoves(n) as Move[]).some((r) => {
      const k = after(n, r);
      return k.status === 'ended' && k.winner === 1 - me;
    });
  });
  return safe.length && safe.length < moves.length ? { block: safe[0] } : {};
}

/**
 * Potez bota za mjesto na potezu.
 * Lak: dobije kad može (najčešće), ponekad blokira, inače nasumično.
 * Srednji: uvijek dobije i blokira; Klasik ponekad pogriješi, ostali načini kratka pretraga.
 * Težak: Klasik savršeno (bez spužve), Babuške i Tabla u tabli alfa-beta pretraga sa procjenom.
 */
export function tictacBotAction(s: TictacState, level: TictacBotLevel, at: number, seed: string): TictacAction {
  const seat = s.current;
  const rng = createRng(seed, 'tictac', s.played, seat);
  const moves = tictacMoves(s) as Move[];
  if (moves.length === 0) return { type: 'timeout', at, seat };
  const done = (m: Move): TictacAction => ({ ...m, at });
  // prvi potez (prazna tabla) malo nasumičan, da partije ne budu iste
  const fresh = s.played === 0 && s.rules.preset.length === 0;

  if (level === 'easy') {
    const im = immediate(s);
    if (im.win && rng.next() < 0.85) return done(im.win);
    if (im.block && rng.next() < 0.45) return done(im.block);
    if (s.mode === 'nesting') {
      // lak bot češće stavlja iz zalihe nego što pomjera
      const place = moves.filter((m) => m.type === 'place');
      if (place.length && rng.next() < 0.8) return done(rng.pick(place));
    }
    return done(rng.pick(moves));
  }

  if (level === 'medium') {
    const im = immediate(s);
    if (im.win) return done(im.win);
    if (s.mode === 'classic' && !s.rules.fade) {
      if (im.block) return done(im.block);
      if (fresh || rng.next() < 0.3) return done(rng.pick(moves));
      const list = moves.map((move) => {
        const n = after(s, move);
        return { move, value: n.status === 'ended' ? terminal(n, seat) : -perfect(n) };
      });
      return done(pickBest(list, rng));
    }
    if (im.block) return done(im.block);
    if (fresh) return done(rng.pick(moves));
    const list = rankMoves(s, s.mode === 'ultimate' ? 2 : 2, 4000);
    return done(pickBest(list, rng, s.mode === 'ultimate' ? 20 : 8));
  }

  // težak
  if (s.mode === 'classic' && !s.rules.fade) {
    const list = moves.map((move) => {
      const n = after(s, move);
      return { move, value: n.status === 'ended' ? terminal(n, seat) : -perfect(n) };
    });
    return done(pickBest(list, rng));
  }
  const im = immediate(s);
  if (im.win) return done(im.win);
  if (fresh && s.mode === 'ultimate') return done(rng.pick(moves.filter((m) => m.type === 'place' && [40, 30, 32, 48, 50, 4, 36, 44, 76].includes(m.cell))));
  const list = rankMoves(s, s.mode === 'classic' ? 8 : s.mode === 'ultimate' ? 5 : 4, s.mode === 'classic' ? 6_000 : 3_000);
  return done(pickBest(list, rng));
}

/** Cijela partija samo sa botovima (simulacija, prijedlog ciljeva kampanje). `levels[seat]` = težina mjesta. */
export function playTictacBots(rules: TictacRules, seed: string, levels: TictacBotLevel[], msPerAction = 900): { actions: TictacAction[]; state: TictacState; result: TictacResult } {
  let s = TictacEngine.createGame({ rules, seed, setup: { colors: [0, 1] } });
  const actions: TictacAction[] = [{ type: 'start', at: 0 }];
  let r = TictacEngine.applyAction(s, actions[0]!);
  if (!r.ok) throw new Error(r.error.code);
  s = r.state;
  for (let n = 1; s.status === 'playing' && n < 500; n++) {
    const a = tictacBotAction(s, levels[s.current]!, n * msPerAction, `${seed}/bot`);
    r = TictacEngine.applyAction(s, a);
    if (!r.ok) throw new Error(`${a.type}: ${r.error.code}`);
    s = r.state;
    actions.push(a);
  }
  const result = TictacEngine.getResult(s);
  if (!result) throw new Error('partija nije završena');
  return { actions, state: s, result };
}

/**
 * Zagonetka: da li igrač na potezu (mjesto 0) sigurno pobjeđuje u najviše `n` svojih poteza (protiv svake odbrane).
 * Za generator kampanje (Klasik i Babuške).
 */
export function tictacForcedWin(s: TictacState, n: number): boolean {
  const me = s.current;
  const win = (st: TictacState, left: number): boolean => {
    if (left <= 0) return false;
    for (const m of tictacMoves(st) as Move[]) {
      const a = after(st, m);
      if (a.status === 'ended') {
        if (a.winner === me) return true;
        continue;
      }
      const replies = tictacMoves(a) as Move[];
      if (!replies.length) continue;
      let all = true;
      for (const r of replies) {
        const b = after(a, r);
        if (b.status === 'ended') {
          if (b.winner !== me) {
            all = false;
            break;
          }
          continue;
        }
        if (!win(b, left - 1)) {
          all = false;
          break;
        }
      }
      if (all) return true;
    }
    return false;
  };
  return win(s, n);
}
