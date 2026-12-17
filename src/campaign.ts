import { hashJson, timingReport } from '@peakspin/net';
import { WireActionSchema } from '@peakspin/protocol';
import {
  CampaignGameSchema,
  campaignEngine,
  campaignFacts,
  campaignGoalsMask,
  campaignStars,
  campaignWon,
  chapterComplete,
  chapterStars,
  findCampaignLevel,
  mergeRules,
  withBoosters,
  countBoosters,
  BlockFitRulesSchema,
  HexaRulesSchema,
  BlocksRulesSchema,
  FreeCellRulesSchema,
  KockiceRulesSchema,
  LudoRulesSchema,
  ludoCampaignScore,
  FiveRulesSchema,
  fiveCampaignScore,
  tictacCampaignScore,
  TictacRulesSchema,
  PeaksRulesSchema,
  SpiderRulesSchema,
  SpinYambRulesSchema,
  type CampaignGame,
  type CampaignLevelProgress,
  type GameId,
  type PeaksLayout,
} from '@peakspin/rules-schema';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { TokenService } from './auth/tokens';
import { builtinRules, ContentError, type ContentStore } from './content';
import type { Db } from './db';
import { playGame, type ActivityService } from './activity';
import type { EnergyService } from './energy';
import type { Completed, GameFacts, ProgressService } from './progress';
import { ReplayError, replayFiveBots, replayGame, replayTictacBot, replayLudoBots, type AnyResult } from './replay';
import type { LudoResult } from '@peakspin/engine-ludo';
import type { FiveResult } from '@peakspin/engine-five';
import type { TictacResult } from '@peakspin/engine-tictac';
import { refillEnergy, walletOf, type Granted, type RewardService, type Wallet } from './rewards';

/**
 * Rezultat nivoa kampanje (PLAN A8). Stara aplikacija šalje samo `layoutId` i `layoutVersion`
 * (Peaks i Mahjong): igra se onda zna po rasporedu, a nivo ima isti id kao raspored.
 */
export const CampaignResultSchema = z
  .object({
    game: CampaignGameSchema.optional(),
    levelId: z.string().min(1).max(80).optional(),
    levelVersion: z.number().int().min(1).optional(),
    /** Peaks i Mahjong: verzija rasporeda sa kojim je igrano */
    layoutId: z.string().min(1).max(80).optional(),
    layoutVersion: z.number().int().min(1).optional(),
    /** RuleSet kampanje te igre sa kojim je igrano ('builtin' = ugrađena pravila u aplikaciji) */
    ruleSetId: z.string().min(1).max(80),
    rulesVersion: z.number().int().min(0),
    seed: z.string().min(1).max(64),
    // blokovi: držanje ◀ ▶ ▼ daje mnogo akcija (ponavljanje svakih ~50 ms)
  actions: z.array(WireActionSchema).min(1).max(8000),
    /** potrošene pomoći "pokaži potez" (PLAN A8.6); server ih oduzme iz novčanika */
    hintsUsed: z.number().int().min(0).max(20).optional(),
    /** karte energije pređenih pokušaja tog nivoa (PLAN A9.1): uz pređen nivo server vrati ⚡ za svaku (jednom) */
    energyTickets: z.array(z.string().min(8).max(64)).max(20).optional(),
  })
  .refine((b) => b.levelId || b.layoutId, { message: 'levelId ili layoutId' });
export type CampaignResultInput = z.infer<typeof CampaignResultSchema>;

export class CampaignError extends Error {
  constructor(
    readonly code: 'NOT_CAMPAIGN' | 'LAYOUT_CHANGED' | 'WRONG_SEED' | 'UNKNOWN_RULES' | 'INVALID_REPLAY' | 'NOT_FINISHED',
    message: string = code,
  ) {
    super(message);
  }
}

/** Red napretka kako ga vidi aplikacija. `layoutId`/`layoutVersion` su za staru aplikaciju (= nivo). */
export interface CampaignRow extends CampaignLevelProgress {
  game: CampaignGame;
  layoutId: string;
  layoutVersion: number;
  cleared: boolean;
  attempts: number;
  updatedAt: string;
}

const RULES_SCHEMA = { peaks: PeaksRulesSchema, freecell: FreeCellRulesSchema, kockice: KockiceRulesSchema, spider: SpiderRulesSchema, spinyamb: SpinYambRulesSchema, blocks: BlocksRulesSchema, blockfit: BlockFitRulesSchema, ludo: LudoRulesSchema, hexa: HexaRulesSchema, five: FiveRulesSchema, tictac: TictacRulesSchema } as const;

/** Blokovi: dugmad za pomjeranje i spuštanje se drže i ponavljaju brže od 80 ms, pa se brzina mjeri samo na okretu, čuvanju i bacanju. */
const timedActions = (engine: GameId, actions: CampaignResultInput['actions']) => (engine === 'blocks' ? actions.filter((a) => a.type === 'rotate' || a.type === 'hold' || a.type === 'hardDrop') : engine === 'five' || engine === 'tictac' ? actions.filter((a) => a.seat === 0) : actions);

/** Činjenice za misije (kao u solo partiji). */
function missionFacts(engine: GameId, r: AnyResult): GameFacts {
  const x = r as unknown as Record<string, number | boolean | undefined>;
  if (engine === 'peaks') return { gameId: 'peaks', score: x.score as number, cleared: !!x.cleared, maxStreak: x.maxStreak as number };
  if (engine === 'spinyamb') return { gameId: 'spinyamb', score: x.totalScore as number, goalsReached: x.goalsReached as number };
  if (engine === 'kockice') return { gameId: 'kockice', score: x.score as number, targetReached: !!x.targetReached };
  if (engine === 'blocks') return { gameId: 'blocks', score: x.score as number, lines: x.lines as number };
  if (engine === 'hexa') return { gameId: 'hexa', score: x.score as number, lines: x.lines as number, maxStreak: x.maxCombo as number, perfectClears: x.perfectClears as number };
  if (engine === 'blockfit') return { gameId: 'blockfit', score: x.score as number, lines: x.lines as number, maxStreak: x.maxCombo as number, perfectClears: x.perfectClears as number };
  if (engine === 'ludo') {
    const l = r as LudoResult;
    return { gameId: 'ludo', score: 0, ludoWin: l.places[0] === 1, captures: l.stats[0]?.captures ?? 0 };
  }
  if (engine === 'five') {
    const f = r as FiveResult;
    return { gameId: 'five', score: 0, fiveWin: !f.draw && f.winner === 0 };
  }
  if (engine === 'tictac') {
    const f = r as TictacResult;
    return { gameId: 'tictac', score: 0, tictacWin: !f.draw && f.winner === 0 };
  }
  return { gameId: engine, score: x.score as number, solved: !!x.solved };
}

/**
 * Kampanja: server čuva najbolji rezultat po nivou. Telefon šalje replay (seed + akcije), server ga odigra
 * sa tačnom verzijom pravila i nivoa (pravila kampanje + izmjena nivoa) i sam izračuna zvjezdice.
 */
export class CampaignService {
  /** statistika za dashboard (postavlja app.ts) */
  activity?: ActivityService;
  constructor(
    private readonly db: Db,
    private readonly content: ContentStore,
    private readonly rewards?: RewardService,
    private readonly missions?: ProgressService,
    private readonly energy?: EnergyService,
  ) {}

  /** Igra i id nivoa iz zahtjeva (stara aplikacija: po rasporedu). */
  private target(input: CampaignResultInput): { game: CampaignGame; levelId: string } {
    const levelId = (input.levelId ?? input.layoutId)!;
    if (input.game) return { game: input.game, levelId };
    let layout: PeaksLayout;
    try {
      layout = this.content.getLayout(input.layoutId ?? levelId);
    } catch {
      throw new CampaignError('NOT_CAMPAIGN', `Nivo ${levelId} ne postoji`);
    }
    return { game: layout.variant === 'mahjong' ? 'mahjong' : 'peaks', levelId };
  }

  private baseRules(engine: GameId, id: string, version: number): unknown {
    if (id === 'builtin') return builtinRules(engine, 'campaign'); // igrano bez interneta prije prvog preuzimanja
    try {
      const rs = this.content.getRuleSet(id, version);
      if (rs.game !== engine) throw new CampaignError('UNKNOWN_RULES');
      return rs.rules;
    } catch (e) {
      if (e instanceof CampaignError) throw e;
      if (e instanceof ContentError) throw new CampaignError('UNKNOWN_RULES', `Nema pravila ${id} v${version}`);
      throw e;
    }
  }

  /** Ponovo odigra partiju; vraća nivo, rezultat i zvjezdice koje je izračunao server. */
  replay(input: CampaignResultInput) {
    const { game, levelId } = this.target(input);
    const campaign = this.content.campaign(game);
    const found = campaign && findCampaignLevel(campaign, levelId);
    if (!campaign || !found) throw new CampaignError('NOT_CAMPAIGN', `${levelId} nije nivo kampanje (${game})`);
    const { level, chapter } = found;
    // nivo je u međuvremenu izmijenjen: stari replay bi dao drugu partiju
    // (stara aplikacija šalje samo verziju rasporeda; nju provjerava raspored ispod)
    if (input.levelVersion !== undefined && input.levelVersion !== level.version) throw new CampaignError('LAYOUT_CHANGED', `Nivo ${levelId} je sada v${level.version}`);
    if (level.seed && input.seed !== level.seed) throw new CampaignError('WRONG_SEED', `Nivo ${levelId} ima svoje dijeljenje`);
    const engine = campaignEngine(game);
    const merged = RULES_SCHEMA[engine].safeParse(mergeRules(this.baseRules(engine, input.ruleSetId, input.rulesVersion), level.rules));
    if (!merged.success) throw new CampaignError('UNKNOWN_RULES', `Pravila nivoa ${levelId} nisu ispravna`);
    // boosteri (PLAN A10) rade i u kampanji (blokovi ih nemaju)
    const rules = 'boosters' in merged.data ? (withBoosters(merged.data as { boosters: { enabled: boolean; maxPerMatch: Record<string, number> } }, 'campaign') as typeof merged.data) : merged.data;
    let layout: PeaksLayout | undefined;
    if (level.layoutId) {
      try {
        layout = this.content.getLayout(level.layoutId);
      } catch {
        throw new CampaignError('NOT_CAMPAIGN', `Raspored ${level.layoutId} ne postoji`);
      }
      if (input.layoutVersion !== undefined && input.layoutVersion !== layout.version) throw new CampaignError('LAYOUT_CHANGED', `Raspored ${layout.id} je sada v${layout.version}`);
    }
    let result: AnyResult;
    try {
      // Ne ljuti se (Planinska staza): botovi iz pravila nivoa, svaki njihov potez se provjeri
      if (engine === 'ludo') {
        const o = (rules as z.infer<typeof LudoRulesSchema>).opponents;
        result = replayLudoBots(rules as z.infer<typeof LudoRulesSchema>, input.seed, input.actions, o.count, o.level).result;
      } else if (engine === 'five') {
        // Pet u nizu (Turnir kamenčića): isto, botovi iz pravila nivoa
        const o = (rules as z.infer<typeof FiveRulesSchema>).opponents;
        result = replayFiveBots(rules as z.infer<typeof FiveRulesSchema>, input.seed, input.actions, o.count, o.level).result;
      } else if (engine === 'tictac') {
        // Iks-oks (Škola iksa i oksa): bot iz pravila nivoa, svaki njegov potez se provjeri
        const tr = rules as z.infer<typeof TictacRulesSchema>;
        result = replayTictacBot(tr, input.seed, input.actions, tr.opponents.level).result;
      } else result = replayGame(engine, rules, input.seed, input.actions, layout);
    } catch (e) {
      if (e instanceof ReplayError) throw new CampaignError(e.code, e.message);
      throw e;
    }
    const facts = campaignFacts(game, result);
    // pobjeda (uslov nivoa ili zadani za igru) otvara sljedeći nivo; zvjezdice daju ciljevi i bez pobjede
    const won = campaignWon(game, level, facts);
    const stars = campaignStars(level, facts);
    // koji ciljevi su ispunjeni (bitovi), da aplikacija označi osvojene zvjezdice
    const goalsMet = campaignGoalsMask(level, facts);
    const score = 'totalScore' in result ? result.totalScore : 'covers' in result ? tictacCampaignScore(result) : 'draw' in result ? fiveCampaignScore(result) : 'places' in result ? ludoCampaignScore(result) : result.score;
    return { game, engine, campaign, chapter, level, result, won, stars, goalsMet, score, suspicious: timingReport(timedActions(engine, input.actions)).suspicious };
  }

  async submit(playerId: string, input: CampaignResultInput) {
    const { game, engine, campaign, chapter, level, result, won, stars, goalsMet, score, suspicious } = this.replay(input);
    // kolona `cleared` = nivo pobijeđen (od 2026-12-01; ranije: Peaks očišćen sto, ostale igre bar 1★)
    const cleared = won;
    await this.activity?.played(playerId, { game: playGame(game), mode: 'campaign', won, score, ref: `campaign:${game}:${level.id}:${input.seed}:${hashJson(input.actions)}` });
    const key = { playerId_game_levelId: { playerId, game, levelId: level.id } };
    const prev = await this.db.campaignProgress.findUnique({ where: key });
    const sameVersion = !!prev && prev.levelVersion === level.version;
    // najbolja partija (njen replay se čuva): pobjeda, pa zvjezdice, pa bodovi
    const rank = (w: boolean, st: number, sc: number) => [w ? 1 : 0, st, sc];
    const cmp = (a: number[], b: number[]) => {
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
      return 0;
    };
    const better = !prev || !sameVersion || cmp(rank(won, stars, score), rank(prev.cleared, prev.stars, prev.bestScore)) > 0;
    // napredak je zbir najboljeg: pobijeđen ikad, najviše zvjezdica, najviše bodova (zvjezdice mogu doći i iz izgubljene partije)
    const agg = prev && sameVersion ? { cleared: cleared || prev.cleared, stars: Math.max(stars, prev.stars), goalsMet: goalsMet | prev.goalsMet, bestScore: Math.max(score, prev.bestScore) } : { cleared, stars, goalsMet, bestScore: score };
    const best = { levelVersion: level.version, ...agg, ruleSetId: input.ruleSetId, rulesVersion: input.rulesVersion, seed: input.seed, replay: { actions: input.actions } as object, suspicious };
    const row = better
      ? await this.db.campaignProgress.upsert({ where: key, create: { playerId, game, levelId: level.id, ...best }, update: { ...best, attempts: { increment: 1 }, updatedAt: new Date() } })
      : await this.db.campaignProgress.update({ where: key, data: { ...agg, attempts: { increment: 1 } } });

    // nagrade: partija (seed → dnevni limit; fiksno dijeljenje daje jednom), prva zvjezdica (jednom zauvijek), poglavlje (jednom)
    const newStarsHere = Math.max(0, agg.stars - (prev && sameVersion ? prev.stars : 0));
    const legacy = game === 'peaks' || game === 'mahjong'; // isti sourceId kao prije A8, da se nagrada ne dobije ponovo
    const ref = legacy ? level.id : `${game}:${level.id}`;
    let granted: Granted | undefined;
    let wallet: Wallet | undefined;
    let chapterDone: string | null = null;
    let chapterFinished = false;
    let themeUnlocked: string | null = null;
    if (this.rewards) {
      const facts = missionFacts(engine, result);
      const add = (g: { granted: Granted; wallet: Wallet }) => {
        granted = granted ? { coins: granted.coins + g.granted.coins, xp: granted.xp + g.granted.xp, hints: granted.hints + g.granted.hints, reasons: [...granted.reasons, ...g.granted.reasons], ...(granted.themes || g.granted.themes ? { themes: [...(granted.themes ?? []), ...(g.granted.themes ?? [])] } : {}) } : g.granted;
        wallet = g.wallet;
      };
      add(await this.rewards.grant(playerId, 'campaign', `${ref}:${input.seed}`, this.rewards.gameItems(engine, facts)));
      // prvi prelazak nivoa (izvor ostaje `campaign-star`, da se nagrada ne dobije ponovo za stari prelazak)
      if (won) add(await this.rewards.grant(playerId, 'campaign-star', ref, [{ ...this.rewards.rules.campaignFirstStar, reason: 'firstStar' }]));
      // prva pobjeda boss nivoa (PLAN A11): booster druga šansa, jednom
      if (won && level.boss) add(await this.rewards.grant(playerId, 'campaign-boss', ref, [{ coins: 0, xp: 0, boosters: { undo: 1 }, reason: 'boss' }]));
      // prve 3★ na nivou: pomoć (PLAN A8.6), jednom zauvijek
      if (stars === 3 && this.rewards.rules.campaignThreeStarsHints > 0) add(await this.rewards.grant(playerId, 'campaign-3star', ref, [{ coins: 0, xp: 0, hints: this.rewards.rules.campaignThreeStarsHints, reason: 'threeStars' }]));
      if (won || newStarsHere > 0) {
        const rows = await this.db.campaignProgress.findMany({ where: { playerId, game, levelId: { in: chapter.levels.map((l) => l.id) } } });
        const map = Object.fromEntries(rows.map((r) => [r.levelId, { levelId: r.levelId, levelVersion: r.levelVersion, stars: r.stars, bestScore: r.bestScore, won: r.cleared }]));
        // PLAN A19.3: sve ★ poglavlja = tema poglavlja zauvijek (jednom; tema koju igrač već ima se preskače)
        const st = chapterStars(chapter, map);
        if (chapter.theme && this.rewards.rules.economy.themeStarsUnlock && st.max > 0 && st.have >= st.max) {
          const g = await this.rewards.grant(playerId, 'theme-stars', `${campaign.id}:${chapter.id}`, [{ coins: 0, xp: 0, themes: [chapter.theme], reason: 'themeStars' }]);
          if (g.granted.themes?.length) themeUnlocked = chapter.theme;
          add(g);
        }
        if (won && chapterComplete(chapter, map)) {
          chapterFinished = true;
          const r = chapter.reward;
          const g = await this.rewards.grant(playerId, 'campaign-chapter', `${campaign.id}:${chapter.id}`, [{ coins: r.coins, xp: r.xp, hints: r.hints, ...(r.theme ? { themes: [r.theme] } : {}), reason: 'chapter' }]);
          if (g.granted.reasons.includes('chapter')) chapterDone = chapter.id;
          add(g);
        }
      }
    }
    // završeno poglavlje: proba teme poglavlja (PLAN A12.3), jednom po temi (i za poglavlje završeno prije ove mogućnosti)
    let themeTrial: { theme: string; ms: number } | null = null;
    if (chapterFinished && chapter.theme && this.energy) {
      const tr = await this.energy.trialTheme(playerId, chapter.theme);
      if (tr) {
        themeTrial = { theme: tr.theme, ms: tr.ms };
        wallet = tr.wallet;
      }
    }
    // potrošene pomoći: otisak partije (fiksni seed se ponavlja, replay ne)
    if (this.rewards && input.hintsUsed) wallet = (await this.rewards.spendHints(playerId, `campaign:${ref}:${hashJson(input.actions)}`, input.hintsUsed)) ?? wallet;
    // potrošeni boosteri se broje iz replaya (PLAN A10)
    if (this.rewards) wallet = (await this.rewards.spendBoosters(playerId, `campaign:${ref}:${hashJson(input.actions)}`, countBoosters(input.actions))) ?? wallet;
    // energija (PLAN A9.1): pređen nivo vrati ⚡ skinutu na početku (karta je za taj nivo, jednom)
    let energyRefunded = false;
    if (this.energy && input.energyTickets?.length && won) {
      for (const t of new Set(input.energyTickets)) if (await this.energy.refundCampaign(playerId, t, game, level.id)) energyRefunded = true;
      if (energyRefunded) wallet = walletOf(await this.db.player.findUniqueOrThrow({ where: { id: playerId } }));
    }
    // PLAN A19.2: prvi put završeno poglavlje napuni energiju do maksimuma (poslije povrata, da ga povrat ne pojede)
    let energyRefilled = false;
    if (chapterDone && this.rewards?.rules.economy.refillOnChapter) {
      const p = await refillEnergy(this.db, playerId, 'energy-chapter', `${campaign.id}:${chapter.id}`, 'chapter');
      if (p) {
        energyRefilled = true;
        wallet = walletOf(p);
      }
    }
    // misije: partija (ako je prvi put nagrađena) + nove zvjezdice na nivou
    let completed: Completed[] = [];
    const newStars = Math.max(0, agg.stars - (prev && sameVersion ? prev.stars : 0));
    const fresh = !!granted && granted.reasons.includes('finished');
    // misije kampanje: završeno poglavlje i prve 3★ na nivou (obje nagrade se daju samo jednom, pa i ovo broji jednom)
    const chaptersCompleted = chapterDone ? 1 : 0;
    const perfectLevels = granted?.reasons.includes('threeStars') ? 1 : 0;
    if (this.missions && (fresh || newStars > 0 || chaptersCompleted || perfectLevels))
      completed = await this.missions.record(playerId, { ...missionFacts(engine, result), newStars, chaptersCompleted, perfectLevels, countsAsGame: fresh });
    if (completed.length) wallet = walletOf(await this.db.player.findUniqueOrThrow({ where: { id: playerId } }));
    return { game, levelId: level.id, progress: toRow(row), score, stars, cleared, won, passed: won, improved: better, granted, wallet, completed, chapterCompleted: chapterDone, themeTrial, energyRefunded, energyRefilled, themeUnlocked };
  }

  /**
   * Zapisi od prije `goalsMet` (2026-12-02): ispunjeni ciljevi iz sačuvanog najboljeg replaya (trenutni ciljevi nivoa).
   * Pokreće se jednom pri startu servera; zapis koji se ne može ponovo odigrati ostaje kakav jeste.
   */
  async backfillGoals(): Promise<number> {
    const rows = await this.db.campaignProgress.findMany({ where: { goalsMet: 0, stars: { gt: 0 } } });
    let n = 0;
    for (const r of rows) {
      try {
        const actions = (r.replay as { actions?: unknown[] } | null)?.actions;
        if (!Array.isArray(actions)) continue;
        const { goalsMet } = this.replay({ game: r.game as CampaignGame, levelId: r.levelId, levelVersion: r.levelVersion, ruleSetId: r.ruleSetId, rulesVersion: r.rulesVersion, seed: r.seed, actions } as CampaignResultInput);
        if (!goalsMet) continue;
        const bits = [0, 1, 2].filter((i) => goalsMet & (1 << i)).length;
        await this.db.campaignProgress.update({ where: { playerId_game_levelId: { playerId: r.playerId, game: r.game, levelId: r.levelId } }, data: { goalsMet, stars: Math.max(r.stars, bits) } });
        n++;
      } catch {
        // izmijenjen nivo ili pravila: preskoči
      }
    }
    return n;
  }

  /** Napredak igrača; bez `game` samo Peaks i Mahjong (stara aplikacija), `all` = sve igre. */
  async progress(playerId: string, game?: CampaignGame | 'all'): Promise<CampaignRow[]> {
    const where = !game ? { playerId, game: { in: ['peaks', 'mahjong'] } } : game === 'all' ? { playerId } : { playerId, game };
    const rows = await this.db.campaignProgress.findMany({ where });
    return rows.map(toRow);
  }
}

function toRow(r: { game: string; levelId: string; levelVersion: number; bestScore: number; stars: number; goalsMet: number; cleared: boolean; attempts: number; updatedAt: Date }): CampaignRow {
  return {
    game: r.game as CampaignGame,
    levelId: r.levelId,
    levelVersion: r.levelVersion,
    layoutId: r.levelId,
    layoutVersion: r.levelVersion,
    bestScore: r.bestScore,
    stars: r.stars,
    goals: r.goalsMet,
    cleared: r.cleared,
    won: r.cleared,
    attempts: r.attempts,
    updatedAt: r.updatedAt.toISOString(),
  };
}

export async function campaignRoutes(app: FastifyInstance, campaign: CampaignService, tokens: TokenService) {
  const playerOf = async (h: string | undefined) => (await tokens.verifyAccess(h?.startsWith('Bearer ') ? h.slice(7) : null))?.sub ?? null;

  app.get<{ Querystring: { game?: string } }>('/campaign/progress', async (req, reply) => {
    const id = await playerOf(req.headers.authorization);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    const g = req.query.game;
    if (g !== undefined && g !== 'all' && !CampaignGameSchema.safeParse(g).success) return reply.code(400).send({ error: 'BAD_REQUEST' });
    return campaign.progress(id, g as CampaignGame | 'all' | undefined);
  });

  app.post('/campaign/results', async (req, reply) => {
    const id = await playerOf(req.headers.authorization);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    const b = CampaignResultSchema.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'BAD_REQUEST', issues: b.error.issues });
    try {
      return await campaign.submit(id, b.data);
    } catch (e) {
      if (e instanceof CampaignError) return reply.code(e.code === 'LAYOUT_CHANGED' ? 409 : 422).send({ error: e.code, message: e.message });
      throw e;
    }
  });
}
