import { PeaksEngine, type PeaksAction } from '@peakspin/engine-peaks';
import { SpinYambEngine, type SpinYambAction } from '@peakspin/engine-spinyamb';
import { FreeCellEngine, type FreeCellAction } from '@peakspin/engine-freecell';
import { KockiceEngine, type KockiceAction } from '@peakspin/engine-kockice';
import { SpiderEngine, type SpiderAction } from '@peakspin/engine-spider';
import { BlockFitEngine, type BlockFitAction } from '@peakspin/engine-blockfit';
import { BlocksEngine, type BlocksAction } from '@peakspin/engine-blocks';
import { HexaEngine, type HexaAction } from '@peakspin/engine-hexa';
import { hashJson, timingReport } from '@peakspin/net';
import { WireActionSchema } from '@peakspin/protocol';
import { generateSeed } from '@peakspin/rng';
import {
  PeaksRulesSchema,
  PeaksVariantSchema,
  SpinYambRulesSchema,
  FreeCellRulesSchema,
  KockiceRulesSchema,
  SpiderRulesSchema,
  BlocksRulesSchema,
  type BlocksRules,
  BlockFitRulesSchema,
  type BlockFitRules,
  HexaRulesSchema,
  type HexaRules,
  DifficultySchema,
  SpinYambPlayModeSchema,
  spinYambBoard,
  withSpinYambMode,
  withBoosters,
  countBoosters,
  boostersTotal,
  difficultyBoard,
  withFreeCellDifficulty,
  withSpiderDifficulty,
  type FreeCellRules,
  type KockiceRules,
  type SpiderRules,
  type GameMode,
  peaksBoard,
  type BoardId,
  type PeaksRules,
  type PeaksVariant,
  type SpinYambRules,
  LUDO_SOLO_RULES,
  ludoColors,
  ludoPoints,
  withLudoPowers,
  withLudoGrowOff,
  withLudoPowersV5,
  withLudoSixLimit3,
  withLudoTraps,
  type LudoOpponentKind,
  FIVE_SOLO_RULES,
  TICTAC_SOLO_RULES,
  TICTAC_MODES,
  tictacPoints,
  withTictacMode,
  fivePoints,
  type FiveOpponentKind,
} from '@peakspin/rules-schema';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { TokenService } from './auth/tokens';
import { builtinRules, type ContentStore } from './content';
import type { Db } from './db';
import type { GameFacts, Completed, ProgressService } from './progress';
import { walletOf, type RewardService } from './rewards';

import { wonOf, type ActivityService } from './activity';
import { ReplayError, SOLO_STREAM, replayFiveBots, replayLudoBots, replayTictacBot } from './replay';
export { SOLO_STREAM };

export const SoloResultSchema = z.object({
  /** iz POST /solo/start; bez tokena (igrano bez interneta): nagrade do dnevnog limita, bez rang liste */
  token: z.string().max(2000).optional(),
  gameId: z.enum(['peaks', 'spinyamb', 'freecell', 'kockice', 'spider', 'blocks', 'blockfit', 'ludo', 'hexa', 'five', 'tictac']),
  ruleSetId: z.string().min(1).max(80),
  rulesVersion: z.number().int().min(0),
  seed: z.string().min(1).max(64),
  layoutId: z.string().max(80).optional(),
  layoutVersion: z.number().int().min(1).optional(),
  // blokovi: držanje ◀ ▶ ▼ daje mnogo akcija (ponavljanje svakih ~50 ms)
  actions: z.array(WireActionSchema).min(1).max(8000),
  /** potrošene pomoći "pokaži potez" (PLAN A8.6); server ih oduzme iz novčanika */
  hintsUsed: z.number().int().min(0).max(20).optional(),
  /** Spider i FreeCell brza igra: izabrana težina; svaka ima svoju rang listu. Bez polja = pravila kakva jesu (srednja lista). */
  difficulty: DifficultySchema.optional(),
  /** Spin Yamb brza igra: Sprint (cilj završava rundu) ili Klasik (do kraja vremena); svaki ima svoju rang listu */
  playMode: SpinYambPlayModeSchema.optional(),
  /** Ne ljuti se (PLAN A16.8 faza 5): broj botova i težina (server provjeri svaki potez bota), Zabava ne ide na rang listu */
  ludo: z.object({ bots: z.number().int().min(1).max(3), level: z.enum(['easy', 'medium', 'hard']), fun: z.boolean().optional() }).optional(),
  /** Pet u nizu (PLAN A18.3): broj botova i težina (server provjeri svaki potez bota) */
  five: z.object({ bots: z.number().int().min(1).max(3), level: z.enum(['easy', 'medium', 'hard']) }).optional(),
  tictac: z.object({ level: z.enum(['easy', 'medium', 'hard']), mode: z.enum(TICTAC_MODES as unknown as ['classic', 'nesting', 'ultimate']) }).optional(),
});
export type SoloResultInput = z.infer<typeof SoloResultSchema>;

export class SoloError extends Error {
  constructor(
    readonly code: 'BAD_TOKEN' | 'UNKNOWN_RULES' | 'UNKNOWN_LAYOUT' | 'LAYOUT_CHANGED' | 'INVALID_REPLAY' | 'NOT_FINISHED' | 'NO_LAYOUT',
    message: string = code,
  ) {
    super(message);
  }
}

/** Ponovo odigra jednu partiju Solitairea ili Mahjonga (brza igra, turnir, runda takmičenja). */
export function replayPeaksGame(rules: PeaksRules, layout: import('@peakspin/rules-schema').PeaksLayout, seed: string, actions: SoloResultInput['actions']): GameFacts & { score: number; board: BoardId } {
  let s = PeaksEngine.createGame({ rules, seed, setup: { layout } });
  let last = 0;
  for (const [i, a] of actions.entries()) {
    if (a.at < last) throw new SoloError('INVALID_REPLAY', `akcija #${i}: vrijeme ide unazad`);
    last = a.at;
    const r = PeaksEngine.applyAction(s, a as PeaksAction);
    if (!r.ok) throw new SoloError('INVALID_REPLAY', `akcija #${i}: ${r.error.code}`);
    s = r.state;
  }
  const res = PeaksEngine.getResult(s);
  if (!res) throw new SoloError('NOT_FINISHED');
  // rang lista po načinu (nivo određuje način, ne klijent)
  return { gameId: 'peaks', board: peaksBoard(layout.variant ?? 'tripeaks'), score: res.score, cleared: res.cleared, maxStreak: res.maxStreak };
}

/**
 * Solo partije (Peaks brza igra, Spin Yamb solo). Server daje seed (i nivo), telefon igra,
 * pa šalje replay; server ga odigra, dodijeli nagrade i upiše rezultat u rang listu.
 * Seed i nivo bira server, pa se ne može birati "dobar" raspored karata.
 */
export class SoloService {
  /** statistika za dashboard (postavlja app.ts) */
  activity?: ActivityService;
  constructor(
    private readonly db: Db,
    private readonly content: ContentStore,
    private readonly tokens: TokenService,
    private readonly rewards: RewardService,
    private readonly progress?: ProgressService,
  ) {}

  /** `variant` (Peaks): igrač bira način, server bira nivo iz skupa tog načina. */
  async start(playerId: string, gameId: 'peaks' | 'spinyamb' | 'freecell' | 'kockice' | 'spider' | 'blocks' | 'blockfit' | 'ludo' | 'hexa' | 'five' | 'tictac', variant: PeaksVariant = 'tripeaks') {
    const seed = generateSeed();
    let layout: { id: string; version: number } | undefined;
    if (gameId === 'peaks') {
      const pool = this.content.quickLayouts(variant);
      if (pool.length === 0) throw new SoloError('NO_LAYOUT', `Nema nivoa za način ${variant}`);
      const l = pool[Math.floor(Math.random() * pool.length)]!;
      layout = { id: l.id, version: l.version };
    }
    const token = await this.tokens.signSolo({ playerId, gameId, seed, layoutId: layout?.id });
    return { token, seed, layoutId: layout?.id, layoutVersion: layout?.version };
  }

  private rules(gameId: 'peaks', id: string, v: number, mode?: GameMode): PeaksRules;
  private rules(gameId: 'spinyamb', id: string, v: number, mode?: GameMode): SpinYambRules;
  private rules(gameId: 'freecell', id: string, v: number, mode?: GameMode): FreeCellRules;
  private rules(gameId: 'kockice', id: string, v: number, mode?: GameMode): KockiceRules;
  private rules(gameId: 'spider', id: string, v: number, mode?: GameMode): SpiderRules;
  private rules(gameId: 'blocks', id: string, v: number, mode?: GameMode): BlocksRules;
  private rules(gameId: 'blockfit', id: string, v: number, mode?: GameMode): BlockFitRules;
  private rules(gameId: 'hexa', id: string, v: number, mode?: GameMode): HexaRules;
  private rules(gameId: 'peaks' | 'spinyamb' | 'freecell' | 'kockice' | 'spider' | 'blocks' | 'blockfit' | 'hexa', id: string, version: number, mode: GameMode = 'quick'): PeaksRules | SpinYambRules | FreeCellRules | KockiceRules | SpiderRules | BlocksRules | BlockFitRules | HexaRules {
    // blokovi nemaju boostere (PLAN A16)
    if (gameId === 'blocks') {
      if (id === 'builtin') return builtinRules('blocks', mode) as BlocksRules;
      try {
        const rs = this.content.getRuleSet(id, version);
        if (rs.game !== 'blocks') throw new Error();
        return BlocksRulesSchema.parse(rs.rules);
      } catch {
        throw new SoloError('UNKNOWN_RULES', `Nema pravila ${id} v${version}`);
      }
    }
    // Slagalica (PLAN A17): boosteri (↶ 🔨 🔄) samo u brzoj igri (faza 5)
    if (gameId === 'blockfit') {
      if (id === 'builtin') return withBoosters(builtinRules('blockfit', mode) as BlockFitRules, mode);
      try {
        const rs = this.content.getRuleSet(id, version);
        if (rs.game !== 'blockfit') throw new Error();
        return withBoosters(BlockFitRulesSchema.parse(rs.rules), mode);
      } catch {
        throw new SoloError('UNKNOWN_RULES', `Nema pravila ${id} v${version}`);
      }
    }
    // Saće (PLAN A18.2): boosteri kao u Slagalici
    if (gameId === 'hexa') {
      if (id === 'builtin') return withBoosters(builtinRules('hexa', mode) as HexaRules, mode);
      try {
        const rs = this.content.getRuleSet(id, version);
        if (rs.game !== 'hexa') throw new Error();
        return withBoosters(HexaRulesSchema.parse(rs.rules), mode);
      } catch {
        throw new SoloError('UNKNOWN_RULES', `Nema pravila ${id} v${version}`);
      }
    }
    // 'builtin' = ugrađena pravila (isto u aplikaciji); FreeCell turnir ih ima bez undo
    // boosteri (PLAN A10) samo u brzoj igri; izazov dana i turnir ih nemaju (`withBoosters` ih za druge modove ne uključuje)
    if (id === 'builtin') return withBoosters(builtinRules(gameId, mode) as PeaksRules | SpinYambRules | FreeCellRules | KockiceRules | SpiderRules, mode);
    let r: PeaksRules | SpinYambRules | FreeCellRules | KockiceRules | SpiderRules;
    try {
      const rs = this.content.getRuleSet(id, version);
      if (rs.game !== gameId) throw new Error();
      if (gameId === 'kockice') r = KockiceRulesSchema.parse(rs.rules);
      else if (gameId === 'spider') r = SpiderRulesSchema.parse(rs.rules);
      else r = gameId === 'peaks' ? PeaksRulesSchema.parse(rs.rules) : gameId === 'freecell' ? FreeCellRulesSchema.parse(rs.rules) : SpinYambRulesSchema.parse(rs.rules);
    } catch {
      throw new SoloError('UNKNOWN_RULES', `Nema pravila ${id} v${version}`);
    }
    return withBoosters(r, mode);
  }

  /** Ponovo odigra partiju; vraća bodove i činjenice za nagrade i misije. `layout` = snimak (turnir). */
  replay(input: SoloResultInput, layoutOverride?: import('@peakspin/rules-schema').PeaksLayout, mode: GameMode = 'quick'): GameFacts & { score: number; board: BoardId; fun?: boolean } {
    const check = (i: number, at: number, last: number) => {
      if (at < last) throw new SoloError('INVALID_REPLAY', `akcija #${i}: vrijeme ide unazad`);
    };
    if (input.gameId === 'ludo') return this.replayLudo(input);
    if (input.gameId === 'five') return this.replayFive(input);
    if (input.gameId === 'tictac') return this.replayTictac(input);
    if (input.gameId === 'peaks') {
      if (!input.layoutId || !input.layoutVersion) throw new SoloError('UNKNOWN_LAYOUT');
      let layout = layoutOverride;
      if (!layout) {
        try {
          layout = this.content.getLayout(input.layoutId);
        } catch {
          throw new SoloError('UNKNOWN_LAYOUT');
        }
        if (layout.version !== input.layoutVersion) throw new SoloError('LAYOUT_CHANGED');
      }
      return replayPeaksGame(this.rules('peaks', input.ruleSetId, input.rulesVersion, mode), layout, input.seed, input.actions);
    }
    if (input.gameId === 'freecell') {
      // težinu bira igrač samo u brzoj igri; izazov dana, turnir i kampanja igraju pravila kakva jesu
      const difficulty = mode === 'quick' ? input.difficulty : undefined;
      const base = this.rules('freecell', input.ruleSetId, input.rulesVersion, mode);
      let s = FreeCellEngine.createGame({ rules: difficulty ? withFreeCellDifficulty(base, difficulty) : base, seed: input.seed, setup: {} });
      let last = 0;
      for (const [i, a] of input.actions.entries()) {
        check(i, a.at, last);
        last = a.at;
        const r = FreeCellEngine.applyAction(s, a as FreeCellAction);
        if (!r.ok) throw new SoloError('INVALID_REPLAY', `akcija #${i}: ${r.error.code}`);
        s = r.state;
      }
      const res = FreeCellEngine.getResult(s);
      if (!res) throw new SoloError('NOT_FINISHED');
      return { gameId: 'freecell', board: difficulty ? difficultyBoard('freecell', difficulty) : 'freecell', score: res.score, solved: res.solved, difficulty };
    }
    if (input.gameId === 'kockice') {
      let s = KockiceEngine.createGame({ rules: this.rules('kockice', input.ruleSetId, input.rulesVersion, mode), seed: input.seed, setup: {} });
      let last = 0;
      for (const [i, a] of input.actions.entries()) {
        check(i, a.at, last);
        last = a.at;
        const r = KockiceEngine.applyAction(s, a as KockiceAction);
        if (!r.ok) throw new SoloError('INVALID_REPLAY', `akcija #${i}: ${r.error.code}`);
        s = r.state;
      }
      const res = KockiceEngine.getResult(s);
      if (!res) throw new SoloError('NOT_FINISHED');
      return { gameId: 'kockice', board: 'kockice', score: res.score, targetReached: res.targetReached };
    }
    if (input.gameId === 'blocks') {
      // blokovi (PLAN A16 faza 5): sat ide kroz akcije (`at`), kraj partije je tick sa isteklim vremenom
      let s = BlocksEngine.createGame({ rules: this.rules('blocks', input.ruleSetId, input.rulesVersion, mode), seed: input.seed, setup: {} });
      let last = 0;
      for (const [i, a] of input.actions.entries()) {
        check(i, a.at, last);
        last = a.at;
        const r = BlocksEngine.applyAction(s, a as BlocksAction);
        if (!r.ok) throw new SoloError('INVALID_REPLAY', `akcija #${i}: ${r.error.code}`);
        s = r.state;
      }
      const res = BlocksEngine.getResult(s);
      if (!res) throw new SoloError('NOT_FINISHED');
      return { gameId: 'blocks', board: 'blocks', score: res.score, lines: res.lines };
    }
    if (input.gameId === 'blockfit') {
      // Slagalica (PLAN A17 faza 3): partija je seed i niz postavljenih komada; kraj = nijedan komad ne staje (ili sat)
      let s = BlockFitEngine.createGame({ rules: this.rules('blockfit', input.ruleSetId, input.rulesVersion, mode), seed: input.seed, setup: {} });
      let last = 0;
      for (const [i, a] of input.actions.entries()) {
        check(i, a.at, last);
        last = a.at;
        const r = BlockFitEngine.applyAction(s, a as BlockFitAction);
        if (!r.ok) throw new SoloError('INVALID_REPLAY', `akcija #${i}: ${r.error.code}`);
        s = r.state;
      }
      const res = BlockFitEngine.getResult(s);
      if (!res) throw new SoloError('NOT_FINISHED');
      return { gameId: 'blockfit', board: 'blockfit', score: res.score, lines: res.lines, maxStreak: res.maxCombo, perfectClears: res.perfectClears };
    }
    if (input.gameId === 'hexa') {
      // Saće (PLAN A18.2): partija je seed i niz postavljenih komada
      let s = HexaEngine.createGame({ rules: this.rules('hexa', input.ruleSetId, input.rulesVersion, mode), seed: input.seed, setup: {} });
      let last = 0;
      for (const [i, a] of input.actions.entries()) {
        check(i, a.at, last);
        last = a.at;
        const r = HexaEngine.applyAction(s, a as HexaAction);
        if (!r.ok) throw new SoloError('INVALID_REPLAY', `akcija #${i}: ${r.error.code}`);
        s = r.state;
      }
      const res = HexaEngine.getResult(s);
      if (!res) throw new SoloError('NOT_FINISHED');
      return { gameId: 'hexa', board: 'hexa', score: res.score, lines: res.lines, maxStreak: res.maxCombo, perfectClears: res.perfectClears };
    }
    if (input.gameId === 'spider') {
      // težinu bira igrač samo u brzoj igri; izazov dana, turnir i kampanja igraju pravila kakva jesu
      const base = this.rules('spider', input.ruleSetId, input.rulesVersion, mode);
      const difficulty = mode === 'quick' ? input.difficulty : undefined;
      let s = SpiderEngine.createGame({ rules: difficulty ? withSpiderDifficulty(base, difficulty) : base, seed: input.seed, setup: {} });
      let last = 0;
      for (const [i, a] of input.actions.entries()) {
        check(i, a.at, last);
        last = a.at;
        const r = SpiderEngine.applyAction(s, a as SpiderAction);
        if (!r.ok) throw new SoloError('INVALID_REPLAY', `akcija #${i}: ${r.error.code}`);
        s = r.state;
      }
      const res = SpiderEngine.getResult(s);
      if (!res) throw new SoloError('NOT_FINISHED');
      return { gameId: 'spider', board: difficulty ? difficultyBoard('spider', difficulty) : 'spider', score: res.score, solved: res.solved, difficulty };
    }
    // način bira igrač samo u brzoj igri; izazov dana, turnir i ostalo igraju pravila kakva jesu
    const playMode = mode === 'quick' ? input.playMode : undefined;
    const base = this.rules('spinyamb', input.ruleSetId, input.rulesVersion, mode);
    const rules = playMode ? withSpinYambMode(base, playMode) : base;
    let s = SpinYambEngine.createGame({ rules, seed: input.seed, setup: { streamKey: SOLO_STREAM } });
    let last = 0;
    for (const [i, a] of input.actions.entries()) {
      check(i, a.at, last);
      last = a.at;
      const r = SpinYambEngine.applyAction(s, a as SpinYambAction);
      if (!r.ok) throw new SoloError('INVALID_REPLAY', `akcija #${i}: ${r.error.code}`);
      s = r.state;
    }
    const res = SpinYambEngine.getResult(s);
    if (!res) throw new SoloError('NOT_FINISHED');
    // Jamb = sve rolne iste (ofAKind sa count = broj rolni, bez zadanog simbola)
    const yambIds = new Set(rules.combinations.filter((c) => c.type === 'ofAKind' && c.count === rules.reels.count && !c.symbolId).map((c) => c.id));
    const picks = res.rounds.flatMap((r) => r.picks).filter((p) => yambIds.has(p.comboId));
    return { gameId: 'spinyamb', board: playMode ? spinYambBoard(playMode) : 'spinyamb', score: res.totalScore, goalsReached: res.goalsReached, yambs: picks.length, yambFirstRoll: picks.filter((p) => p.roll === 1).length };
  }

  /**
   * Ne ljuti se protiv botova (PLAN A16.8 faza 5): igrač je mjesto 0, botovi ostala. Server ponovo izračuna SVAKI potez
   * bota (`ludoBotAction` sa istim seedom botova kao telefon), pa se botovi ne mogu "oslabiti" lažnim potezima.
   * Bodovi za rang listu: `ludoPoints` (zbir u periodu).
   */
  private replayLudo(input: SoloResultInput): GameFacts & { score: number; board: BoardId; fun?: boolean } {
    const o = input.ludo;
    if (!o) throw new SoloError('INVALID_REPLAY', 'nema podataka o botovima');
    if (input.ruleSetId !== 'builtin') throw new SoloError('UNKNOWN_RULES', `Nema pravila ${input.ruleSetId}`);
    const rules = o.fun ? withLudoPowers(LUDO_SOLO_RULES) : LUDO_SOLO_RULES;
    // starije aplikacije: v6 (sve od početka, uzeto odmah niče ponovo), v5 (i najviše 3 šestice zaredom, pojačanja bez
    // novih kartica), prije v5 (ni zamki); prva koja prođe
    const v6 = withLudoGrowOff(rules);
    const v5 = withLudoSixLimit3(o.fun ? withLudoPowersV5(v6) : v6);
    const variants = [rules, v6, v5, withLudoTraps(v5, false)];
    let replayed: ReturnType<typeof replayLudoBots> | null = null;
    let first: unknown = null;
    for (const r of variants) {
      try {
        replayed = replayLudoBots(r, input.seed, input.actions, o.bots, o.level);
        break;
      } catch (e) {
        if (!(e instanceof ReplayError)) throw e;
        first ??= e;
      }
    }
    if (!replayed) {
      const e = first as ReplayError;
      throw new SoloError(e.code, e.message);
    }
    const { result: res, seats } = replayed;
    const kinds: LudoOpponentKind[] = Array.from({ length: seats }, (_, seat) => (seat === 0 ? 'human' : o.level));
    return { gameId: 'ludo', board: 'ludo', score: ludoPoints(res.places, kinds, 0), ludoWin: res.places[0] === 1, captures: res.stats[0]?.captures ?? 0, fun: !!o.fun };
  }

  /**
   * Pet u nizu protiv botova (PLAN A18.3): igrač je mjesto 0. Server ponovo izračuna svaki potez bota.
   * Bodovi za rang listu (zbir u periodu): `fivePoints` (lak bot 5, srednji 10, težak 15 po protivniku iza; neriješeno pola).
   */
  private replayFive(input: SoloResultInput): GameFacts & { score: number; board: BoardId } {
    const o = input.five;
    if (!o) throw new SoloError('INVALID_REPLAY', 'nema podataka o botovima');
    if (input.ruleSetId !== 'builtin') throw new SoloError('UNKNOWN_RULES', `Nema pravila ${input.ruleSetId}`);
    let res: ReturnType<typeof replayFiveBots>['result'];
    let seats: number;
    try {
      ({ result: res, seats } = replayFiveBots(FIVE_SOLO_RULES, input.seed, input.actions, o.bots, o.level));
    } catch (e) {
      if (e instanceof ReplayError) throw new SoloError(e.code, e.message);
      throw e;
    }
    const kinds: FiveOpponentKind[] = Array.from({ length: seats }, (_, seat) => (seat === 0 ? 'human' : o.level));
    return { gameId: 'five', board: 'five', score: fivePoints(res.places, kinds, 0, res.draw), fiveWin: !res.draw && res.winner === 0 };
  }

  /**
   * Iks-oks protiv bota (PLAN A18.4): igrač je X (mjesto 0), pravila `TICTAC_SOLO_RULES` u izabranom načinu.
   * Bodovi: `tictacPoints` (lak 5, srednji 10, težak 15; Tabla u tabli ×2; neriješeno pola, u Klasiku 0).
   */
  private replayTictac(input: SoloResultInput): GameFacts & { score: number; board: BoardId } {
    const o = input.tictac;
    if (!o) throw new SoloError('INVALID_REPLAY', 'nema podataka o botu');
    if (input.ruleSetId !== 'builtin') throw new SoloError('UNKNOWN_RULES', `Nema pravila ${input.ruleSetId}`);
    let res: ReturnType<typeof replayTictacBot>['result'];
    try {
      ({ result: res } = replayTictacBot(withTictacMode(TICTAC_SOLO_RULES, o.mode), input.seed, input.actions, o.level));
    } catch (e) {
      if (e instanceof ReplayError) throw new SoloError(e.code, e.message);
      throw e;
    }
    return { gameId: 'tictac', board: 'tictac', score: tictacPoints(res, o.level, 0, o.mode), tictacWin: !res.draw && res.winner === 0 };
  }

  async submit(playerId: string, input: SoloResultInput) {
    let ranked = false;
    if (input.token) {
      const t = await this.tokens.verifySolo(input.token);
      if (!t || t.playerId !== playerId || t.gameId !== input.gameId || t.seed !== input.seed || (input.gameId === 'peaks' && t.layoutId !== input.layoutId)) throw new SoloError('BAD_TOKEN');
      ranked = true;
    }
    const { board, fun, ...r } = this.replay(input);
    // blokovi: pomjeranje i pad se drže prstom (ponavljanje), pa se brzina gleda samo na okretu, čuvanju i bacanju (kao utrka)
    // Ne ljuti se: igra na poteze, botove provjerava replay (brzina nije bitna)
    const suspicious = input.gameId === 'ludo' || input.gameId === 'five' || input.gameId === 'tictac' ? false : timingReport(input.gameId === 'blocks' ? input.actions.filter((a) => a.type === 'rotate' || a.type === 'hold' || a.type === 'hardDrop') : input.actions).suspicious;
    const { granted, wallet } = await this.rewards.grant(playerId, ranked ? 'solo' : 'offline', `${input.gameId}:${input.seed}`, this.rewards.gameItems(input.gameId, r));
    await this.activity?.played(playerId, { game: board, mode: ranked ? 'solo' : 'offline', won: wonOf(r), score: r.score, ref: `solo:${input.gameId}:${input.seed}:${hashJson(input.actions)}` });
    let leaderboard = false;
    // partija sa boosterom ne ide na rang listu (kao ni partija sa pomoći)
    const boostersUsed = countBoosters(input.actions);
    // Ne ljuti se: rangirano je samo Klasik (Zabava bez rang liste)
    // Solitaire: na listu ide samo takmičenje od 10 rundi (competition.ts), jedna partija je za zabavu; Mahjong ostaje
    const single = input.gameId === 'peaks' && board !== 'peaks-mahjong';
    if (ranked && !suspicious && !fun && !single && boostersTotal(boostersUsed) === 0) {
      try {
        await this.db.scoreEntry.create({ data: { playerId, gameId: board, score: r.score, seed: input.seed } });
        leaderboard = true;
      } catch (e) {
        if ((e as { code?: string }).code !== 'P2002') throw e; // isti seed poslan ponovo
      }
    }
    // misije i achievementi (samo za partiju koja je prvi put nagrađena, da isti replay ne broji dvaput)
    let completed: Completed[] = [];
    if (this.progress && (granted.coins > 0 || granted.xp > 0)) completed = await this.progress.record(playerId, r);
    // pomoć je potrošna (PLAN A8.6); partija sa pomoći nikad nema kartu, pa ne ide na rang listu
    const spent = input.hintsUsed ? await this.rewards.spendHints(playerId, `solo:${input.gameId}:${input.seed}:${hashJson(input.actions)}`, input.hintsUsed) : null;
    const spentBoosters = await this.rewards.spendBoosters(playerId, `solo:${input.gameId}:${input.seed}:${hashJson(input.actions)}`, boostersUsed);
    const after = completed.length || (spent && spentBoosters) ? walletOf(await this.db.player.findUniqueOrThrow({ where: { id: playerId } })) : (spentBoosters ?? spent ?? wallet);
    return { score: r.score, granted, wallet: after, leaderboard, board, completed };
  }
}

export async function soloRoutes(app: FastifyInstance, solo: SoloService, tokens: TokenService) {
  const playerOf = async (h: string | undefined) => (await tokens.verifyAccess(h?.startsWith('Bearer ') ? h.slice(7) : null))?.sub ?? null;

  app.post('/solo/start', async (req, reply) => {
    const id = await playerOf(req.headers.authorization);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    const b = z.object({ gameId: z.enum(['peaks', 'spinyamb', 'freecell', 'kockice', 'spider', 'blocks', 'blockfit', 'ludo', 'hexa', 'five', 'tictac']), variant: PeaksVariantSchema.optional() }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'BAD_REQUEST' });
    try {
      return await solo.start(id, b.data.gameId, b.data.variant);
    } catch (e) {
      if (e instanceof SoloError) return reply.code(404).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.post('/solo/results', async (req, reply) => {
    const id = await playerOf(req.headers.authorization);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    const b = SoloResultSchema.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'BAD_REQUEST', issues: b.error.issues });
    try {
      return await solo.submit(id, b.data);
    } catch (e) {
      if (e instanceof SoloError) return reply.code(e.code === 'LAYOUT_CHANGED' ? 409 : 422).send({ error: e.code, message: e.message });
      throw e;
    }
  });
}
