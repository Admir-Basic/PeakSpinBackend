import { createRng } from '@peakspin/rng';
import { EMPTY, FIVE_DIRS, FiveEngine, canPlace, type FiveAction, type FiveResult, type FiveState } from '@peakspin/engine-five';
import type { FiveRules } from '@peakspin/rules-schema';

/** Težina bota za Pet u nizu (PLAN A18.3). */
export type FiveBotLevel = 'easy' | 'medium' | 'hard';

const WIN = 10_000_000;

/** vrijednost niza od `count` kamenčića sa `open` otvorenih krajeva, kad je za pobjedu potrebno L */
function lineValue(count: number, open: number, L: number): number {
  if (count >= L) return WIN;
  if (open === 0) return 0;
  if (count === L - 1) return open === 2 ? 200_000 : 12_000;
  if (count === L - 2) return open === 2 ? 6_000 : 450;
  if (count === L - 3) return open === 2 ? 220 : 35;
  return open * 6;
}

/**
 * Koliko polje i vrijedi za mjesto `seat` (kao da tu stavi kamenčić): zbir po četiri smjera.
 * Niz koji nema mjesta da naraste do L (zatvoren kamenjem, tuđim kamenčićima ili rubom) ne vrijedi ništa.
 */
export function fiveCellValue(s: FiveState, i: number, seat: number): number {
  const size = s.size;
  const x = i % size;
  const y = Math.floor(i / size);
  const L = s.lineLength;
  let sum = 0;
  let strong = 0;
  for (const [dx, dy] of FIVE_DIRS) {
    let count = 1;
    let open = 0;
    let room = 1;
    for (const sign of [-1, 1]) {
      let k = 1;
      for (; ; k++) {
        const nx = x + dx * k * sign;
        const ny = y + dy * k * sign;
        if (nx < 0 || ny < 0 || nx >= size || ny >= size || s.cells[ny * size + nx] !== seat) break;
        count++;
      }
      // iza niza: prazno polje = otvoren kraj; prostor za rast se broji dalje
      let free = 0;
      for (let j = k; free + count < L + 1; j++) {
        const nx = x + dx * j * sign;
        const ny = y + dy * j * sign;
        if (nx < 0 || ny < 0 || nx >= size || ny >= size) break;
        const v = s.cells[ny * size + nx];
        if (v !== EMPTY && v !== seat) break;
        free++;
      }
      if (free > 0) open++;
      room += free;
    }
    room += count - 1;
    if (room < L) continue;
    const v = lineValue(count, open, L);
    if (v >= 6_000) strong++;
    sum += v;
  }
  // dvije jake prijetnje odjednom (npr. dvije otvorene trojke) su skoro pobjeda
  if (strong >= 2 && sum < WIN) sum += 150_000;
  return sum;
}

/** polja blizu postojećih kamenčića (do 2 polja), na koja se smije igrati; prazna tabla = sredina */
export function fiveCandidates(s: FiveState): number[] {
  const size = s.size;
  const near = new Set<number>();
  let any = false;
  for (let i = 0; i < s.cells.length; i++) {
    const v = s.cells[i];
    if (v === EMPTY || v === undefined || v > 3) continue;
    any = true;
    const x = i % size;
    const y = Math.floor(i / size);
    for (let dy = -2; dy <= 2; dy++)
      for (let dx = -2; dx <= 2; dx++) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
        const j = ny * size + nx;
        if (canPlace(s, j)) near.add(j);
      }
  }
  if (!any || near.size === 0) {
    const c = (size - 1) / 2;
    const mid = c * size + c;
    if (canPlace(s, mid)) return [mid];
    const b = s.bounds;
    const all: number[] = [];
    for (let y = b.y0; y <= b.y1; y++) for (let x = b.x0; x <= b.x1; x++) if (canPlace(s, y * size + x)) all.push(y * size + x);
    return all;
  }
  return [...near].sort((a, b) => a - b);
}

interface Scored {
  cell: number;
  attack: number;
  defense: number;
  score: number;
}

function scoreAll(s: FiveState, seat: number): Scored[] {
  const size = s.size;
  const c = (size - 1) / 2;
  const others = s.colors.map((_, i) => i).filter((i) => i !== seat && !s.resigned[i]);
  return fiveCandidates(s).map((cell) => {
    const attack = fiveCellValue(s, cell, seat);
    let defense = 0;
    for (const o of others) defense = Math.max(defense, fiveCellValue(s, cell, o));
    const x = cell % size;
    const y = Math.floor(cell / size);
    const centre = 12 - Math.min(12, Math.abs(x - c) + Math.abs(y - c));
    // zvijezda u kampanji vrijedi malo i botu (da je igrač ne dobije besplatno)
    const star = s.stars.includes(cell) ? 40 : 0;
    // napad malo važniji od odbrane; pobjeda uvijek prva
    const score = attack >= WIN ? WIN * 4 : defense >= WIN ? WIN * 2 : attack * 1.15 + defense + centre + star;
    return { cell, attack, defense, score };
  });
}

/** stanje poslije kamenčića (samo polja, za procjenu bota) */
function withStone(s: FiveState, cell: number, seat: number): FiveState {
  const cells = [...s.cells];
  cells[cell] = seat;
  return { ...s, cells, stars: s.stars.filter((x) => x !== cell), placed: s.placed + 1 };
}

/**
 * Potez bota za mjesto na potezu. Lak: dobije kad može, ponekad blokira, inače nasumično blizu.
 * Srednji: najbolje polje po procjeni prijetnji (malo šuma). Težak: najboljih 8 polja, za svako najbolji
 * odgovor sljedećeg igrača (dubina 2).
 */
export function fiveBotAction(s: FiveState, level: FiveBotLevel, at: number, seed: string): FiveAction {
  const seat = s.current;
  const rng = createRng(seed, 'five', s.placed, seat, s.extra ? 1 : 0);
  const list = scoreAll(s, seat);
  const place = (cell: number): FiveAction => ({ type: 'place', at, seat, x: cell % s.size, y: Math.floor(cell / s.size) });
  if (list.length === 0) return { type: 'timeout', at, seat };
  list.sort((a, b) => b.score - a.score || a.cell - b.cell);
  const top = list[0]!;
  if (top.attack >= WIN) return place(top.cell);

  if (level === 'easy') {
    const block = list.find((x) => x.defense >= WIN);
    if (block && rng.next() < 0.6) return place(block.cell);
    if (rng.next() < 0.35) return place(rng.pick(list.slice(0, 4)).cell);
    return place(rng.pick(list.slice(0, Math.min(list.length, 14))).cell);
  }

  if (level === 'medium') {
    if (top.defense >= WIN) return place(top.cell);
    const near = list.filter((x) => x.score >= top.score * 0.9).slice(0, 3);
    return place(rng.pick(near).cell);
  }

  // težak: dubina 2 (moj potez, pa najbolji odgovor sljedećeg igrača)
  if (top.defense >= WIN) return place(top.cell);
  const next = s.colors.map((_, i) => (seat + 1 + i) % s.colors.length).find((q) => q !== seat && !s.resigned[q]) ?? seat;
  let best = top;
  let bestVal = -Infinity;
  for (const c of list.slice(0, 8)) {
    const after = withStone(s, c.cell, seat);
    const replies = scoreAll(after, next);
    let reply = 0;
    for (const r of replies) reply = Math.max(reply, r.attack >= WIN ? WIN : r.attack + r.defense * 0.5);
    // moja sljedeća prijetnja poslije ovog poteza (dvostruka prijetnja = dobro)
    const mine = scoreAll(after, seat).reduce((m, r) => Math.max(m, r.attack), 0);
    const val = c.score + mine * 0.6 - reply * 0.85;
    if (val > bestVal) {
      bestVal = val;
      best = c;
    }
  }
  return place(best.cell);
}

/** Cijela partija samo sa botovima (simulacija, prijedlog ciljeva kampanje). `levels[seat]` = težina mjesta. */
export function playFiveBots(rules: FiveRules, seed: string, levels: FiveBotLevel[], msPerAction = 900): { actions: FiveAction[]; state: FiveState; result: FiveResult } {
  let s = FiveEngine.createGame({ rules, seed, setup: { colors: levels.map((_, i) => i) } });
  const actions: FiveAction[] = [{ type: 'start', at: 0 }];
  let r = FiveEngine.applyAction(s, actions[0]!);
  if (!r.ok) throw new Error(r.error.code);
  s = r.state;
  for (let n = 1; s.status === 'playing' && n < 2000; n++) {
    const a = fiveBotAction(s, levels[s.current]!, n * msPerAction, `${seed}/bot`);
    r = FiveEngine.applyAction(s, a);
    if (!r.ok) throw new Error(`${a.type}: ${r.error.code}`);
    s = r.state;
    actions.push(a);
  }
  const result = FiveEngine.getResult(s);
  if (!result) throw new Error('partija nije završena');
  return { actions, state: s, result };
}
