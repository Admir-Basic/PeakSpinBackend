import { createRng } from '@peakspin/rng';
import type { PeaksLayout, PeaksRules } from '@peakspin/rules-schema';
import { PeaksEngine, blockedBy, mahjongMatch, playableCards, type PeaksAction, type PeaksResult, type PeaksState } from '@peakspin/engine-peaks';

export interface PeaksBotOptions {
  /** prosječno "razmišljanje" po potezu (ms) */
  msPerMove?: number;
  /** dubina gledanja unaprijed kod izbora karte */
  lookahead?: number;
  /** vjerovatnoća pogrešnog dodira po potezu (0 = savršen bot) */
  mistakeRate?: number;
  /** seed za "ljudsku" nasumičnost bota (vrijeme, greške) */
  botSeed?: string;
}

export interface BotRun<A, S, R> {
  actions: A[];
  state: S;
  result: R;
}

type Play = Extract<PeaksAction, { type: 'playTile' | 'playPair' | 'playPile' }>;
/** Potez sa stola (ili K sa odlagališta u Piramidi): sve osim vučenja. */
const isPlay = (a: PeaksAction): a is Play => a.type === 'playTile' || a.type === 'playPair' || a.type === 'playPile';

/** Najduži niz karata koji se može odigrati sa stola od ovog stanja (bez vučenja). */
function chainDepth(s: PeaksState, depth: number): number {
  if (depth === 0 || s.status !== 'playing') return 0;
  let best = 0;
  for (const a of PeaksEngine.getLegalActions(s)) {
    if (!isPlay(a)) continue;
    const r = PeaksEngine.applyAction(s, a);
    if (!r.ok) continue;
    best = Math.max(best, 1 + chainDepth(r.state, depth - 1));
    if (best >= depth) break;
  }
  return best;
}

/**
 * Mahjong: par koji oslobađa najviše pločica (gledanje unaprijed bi bilo preskupo za 144 pločice);
 * miješa kad para nema. Greška = dvije slobodne pločice koje se ne slažu.
 */
function mahjongMove(state: PeaksState, plays: Play[], legal: PeaksAction[], at: number, mistakeRate: number, rng: ReturnType<typeof createRng>): PeaksAction {
  if (mistakeRate > 0 && rng.next() < mistakeRate) {
    const free = playableCards(state);
    for (let i = 0; i < free.length; i++)
      for (let j = i + 1; j < free.length; j++)
        if (!mahjongMatch(free[i]!.card, free[j]!.card)) return { type: 'playPair', at, tileIds: [free[i]!.id, free[j]!.id] };
  }
  if (plays.length === 0) return legal.some((a) => a.type === 'shuffle') ? { type: 'shuffle', at } : { type: 'tick', at };
  let best = plays[0]!;
  let bestScore = -1;
  for (const p of plays) {
    const r = PeaksEngine.applyAction(state, { ...p, at });
    if (!r.ok) continue;
    const revealed = r.events.find((e) => e.type === 'tilesRevealed');
    const score = (revealed && revealed.type === 'tilesRevealed' ? revealed.tileIds.length : 0) + rng.next() * 0.5;
    if (score > bestScore) [best, bestScore] = [p, score];
  }
  return { ...best, at };
}

/**
 * Pohlepni bot sa gledanjem unaprijed (svi načini: TriPeaks, Golf, Piramida): ključ odmah; od karata bira onu iza koje
 * ostaje najduži niz (pa onu koja otkriva najviše pločica); vuče tek kad nema poteza.
 */
export function playPeaks(rules: PeaksRules, layout: PeaksLayout, seed: string, opts: PeaksBotOptions = {}): BotRun<PeaksAction, PeaksState, PeaksResult> {
  const msPerMove = opts.msPerMove ?? 1200;
  const lookahead = opts.lookahead ?? 4;
  const mistakeRate = opts.mistakeRate ?? 0;
  const rng = createRng(opts.botSeed ?? seed, 'bot');

  let state = PeaksEngine.createGame({ rules, seed, setup: { layout } });
  const actions: PeaksAction[] = [];
  let at = 0;
  const apply = (a: PeaksAction) => {
    const r = PeaksEngine.applyAction(state, a);
    if (!r.ok) throw new Error(`Bot je napravio nedozvoljen potez: ${r.error.code}`);
    state = r.state;
    actions.push(a);
  };

  apply({ type: 'start', at: 0 });
  while (state.status === 'playing') {
    at += Math.round(msPerMove * (0.6 + rng.next() * 0.8));
    if (at >= state.timeLimitMs) {
      apply({ type: 'tick', at: state.timeLimitMs });
      break;
    }
    const legal = PeaksEngine.getLegalActions({ ...state, nowMs: at });
    const plays = legal.filter(isPlay);

    if (layout.variant === 'mahjong') {
      apply(mahjongMove(state, plays, legal, at, mistakeRate, rng));
      continue;
    }

    if (mistakeRate > 0 && rng.next() < mistakeRate) {
      const free = layout.tiles.filter((t) => !state.tiles[t.id]!.removed && !blockedBy(state.tiles[t.id]!) && t.kind === 'card' && !plays.some((p) => p.type === 'playTile' && p.tileId === t.id));
      const wrong = free.find((t) => t.coveredBy.every((c) => state.tiles[c]!.removed));
      if (wrong) {
        apply({ type: 'playTile', at, tileId: wrong.id });
        continue;
      }
    }

    const key = plays.find((p) => p.type === 'playTile' && layout.tiles.find((t) => t.id === p.tileId)!.kind === 'key');
    if (key) {
      apply({ ...key, at });
      continue;
    }
    if (plays.length > 0) {
      let best = plays[0]!;
      let bestScore = -1;
      for (const p of plays) {
        const r = PeaksEngine.applyAction(state, { ...p, at });
        if (!r.ok) continue;
        const revealed = r.events.find((e) => e.type === 'tilesRevealed');
        const score = chainDepth(r.state, lookahead) * 10 + (revealed && revealed.type === 'tilesRevealed' ? revealed.tileIds.length : 0);
        if (score > bestScore) [best, bestScore] = [p, score];
      }
      apply({ ...best, at });
      continue;
    }
    if (legal.some((a) => a.type === 'draw')) apply({ type: 'draw', at });
    else if (legal.some((a) => a.type === 'redeal')) apply({ type: 'redeal', at });
    else apply({ type: 'tick', at }); // ne bi trebalo da se desi: engine završava sa noMoves
  }
  return { actions, state, result: PeaksEngine.getResult(state)! };
}
