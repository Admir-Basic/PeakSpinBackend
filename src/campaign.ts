import { PeaksEngine, type PeaksAction, type PeaksResult } from '@peakspin/engine-peaks';
import { timingReport } from '@peakspin/net';
import { WireActionSchema } from '@peakspin/protocol';
import { PEAKS_DEFAULT_RULES, PeaksRulesSchema, type PeaksLayout, type PeaksRules } from '@peakspin/rules-schema';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { TokenService } from './auth/tokens';
import { ContentError, type ContentStore } from './content';
import type { Db } from './db';
import type { Completed, ProgressService } from './progress';
import { walletOf, type RewardService } from './rewards';

export const CampaignResultSchema = z.object({
  layoutId: z.string().min(1).max(80),
  layoutVersion: z.number().int().min(1),
  /** RuleSet sa kojim je igrano ('builtin' = ugrađena pravila u aplikaciji) */
  ruleSetId: z.string().min(1).max(80),
  rulesVersion: z.number().int().min(0),
  seed: z.string().min(1).max(64),
  actions: z.array(WireActionSchema).min(1).max(3000),
});
export type CampaignResultInput = z.infer<typeof CampaignResultSchema>;

/** Nivo je pređen: bar 1★ (ako nivo ima pragove), inače očišćen sto. Isto pravilo kao u aplikaciji. */
export const levelPassed = (r: Pick<PeaksResult, 'stars' | 'cleared'>) => (r.stars === null ? r.cleared : r.stars >= 1);

export class CampaignError extends Error {
  constructor(
    readonly code: 'NOT_CAMPAIGN' | 'LAYOUT_CHANGED' | 'UNKNOWN_RULES' | 'INVALID_REPLAY' | 'NOT_FINISHED',
    message: string = code,
  ) {
    super(message);
  }
}

export interface CampaignRow {
  layoutId: string;
  layoutVersion: number;
  bestScore: number;
  stars: number;
  cleared: boolean;
  attempts: number;
  updatedAt: string;
}

/**
 * Kampanja: server čuva najbolji rezultat po nivou. Telefon šalje replay (seed + akcije),
 * server ga odigra sa tačnom verzijom pravila i nivoa i sam izračuna bodove i zvjezdice.
 */
export class CampaignService {
  constructor(
    private readonly db: Db,
    private readonly content: ContentStore,
    private readonly rewards?: RewardService,
    private readonly missions?: ProgressService,
  ) {}

  private rulesFor(id: string, version: number): PeaksRules {
    if (id === 'builtin') return PEAKS_DEFAULT_RULES; // igrano bez interneta prije prvog preuzimanja
    try {
      const rs = this.content.getRuleSet(id, version);
      if (rs.game !== 'peaks') throw new CampaignError('UNKNOWN_RULES');
      return PeaksRulesSchema.parse(rs.rules);
    } catch (e) {
      if (e instanceof CampaignError) throw e;
      if (e instanceof ContentError) throw new CampaignError('UNKNOWN_RULES', `Nema pravila ${id} v${version}`);
      throw e;
    }
  }

  private layoutFor(id: string, version: number): PeaksLayout {
    let layout: PeaksLayout;
    try {
      layout = this.content.getLayout(id);
    } catch {
      throw new CampaignError('NOT_CAMPAIGN', `Nivo ${id} ne postoji`);
    }
    if (!layout.pools.includes('campaign')) throw new CampaignError('NOT_CAMPAIGN', `${id} nije nivo kampanje`);
    // nivo je u međuvremenu izmijenjen: stari replay bi dao drugi sto
    if (layout.version !== version) throw new CampaignError('LAYOUT_CHANGED', `Nivo ${id} je sada v${layout.version}`);
    return layout;
  }

  /** Ponovo odigra partiju; vraća rezultat koji je izračunao server. */
  replay(input: CampaignResultInput): { result: PeaksResult; suspicious: boolean } {
    const layout = this.layoutFor(input.layoutId, input.layoutVersion);
    const rules = this.rulesFor(input.ruleSetId, input.rulesVersion);
    let state = PeaksEngine.createGame({ rules, seed: input.seed, setup: { layout } });
    let lastAt = 0;
    for (const [i, a] of input.actions.entries()) {
      if (a.at < lastAt) throw new CampaignError('INVALID_REPLAY', `akcija #${i}: vrijeme ide unazad`);
      lastAt = a.at;
      const r = PeaksEngine.applyAction(state, a as PeaksAction);
      if (!r.ok) throw new CampaignError('INVALID_REPLAY', `akcija #${i}: ${r.error.code}`);
      state = r.state;
    }
    const result = PeaksEngine.getResult(state);
    if (!result) throw new CampaignError('NOT_FINISHED', 'Partija nije završena');
    return { result, suspicious: timingReport(input.actions).suspicious };
  }

  async submit(playerId: string, input: CampaignResultInput) {
    const { result, suspicious } = this.replay(input);
    const key = { playerId_layoutId: { playerId, layoutId: input.layoutId } };
    const prev = await this.db.campaignProgress.findUnique({ where: key });
    const better = !prev || result.score > prev.bestScore || (prev.layoutVersion !== input.layoutVersion && result.score >= 0);
    const row = better
      ? await this.db.campaignProgress.upsert({
          where: key,
          create: {
            playerId,
            layoutId: input.layoutId,
            layoutVersion: input.layoutVersion,
            bestScore: result.score,
            stars: result.stars ?? 0,
            cleared: result.cleared,
            ruleSetId: input.ruleSetId,
            rulesVersion: input.rulesVersion,
            seed: input.seed,
            replay: { actions: input.actions } as object,
            suspicious,
          },
          update: {
            layoutVersion: input.layoutVersion,
            bestScore: result.score,
            stars: result.stars ?? 0,
            cleared: result.cleared,
            ruleSetId: input.ruleSetId,
            rulesVersion: input.rulesVersion,
            seed: input.seed,
            replay: { actions: input.actions } as object,
            suspicious,
            attempts: { increment: 1 },
            updatedAt: new Date(),
          },
        })
      : await this.db.campaignProgress.update({ where: key, data: { attempts: { increment: 1 } } });
    // nagrade: partija (seed telefona → dnevni limit) + prva zvjezdica na nivou (jednom zauvijek)
    let reward = null;
    if (this.rewards) {
      reward = await this.rewards.grant(playerId, 'campaign', `${input.layoutId}:${input.seed}`, this.rewards.gameItems('peaks', { cleared: result.cleared }));
      if ((result.stars ?? 0) >= 1) {
        const first = await this.rewards.grant(playerId, 'campaign-star', input.layoutId, [{ ...this.rewards.rules.campaignFirstStar, reason: 'firstStar' }]);
        reward = { granted: { coins: reward.granted.coins + first.granted.coins, xp: reward.granted.xp + first.granted.xp, reasons: [...reward.granted.reasons, ...first.granted.reasons] }, wallet: first.wallet };
      }
    }
    // misije: partija (ako je prvi put nagrađena) + nove zvjezdice na nivou
    let completed: Completed[] = [];
    const newStars = better ? Math.max(0, (result.stars ?? 0) - (prev && prev.layoutVersion === input.layoutVersion ? prev.stars : 0)) : 0;
    const fresh = !!reward && (reward.granted.coins > 0 || reward.granted.xp > 0);
    if (this.missions && (fresh || newStars > 0)) {
      completed = await this.missions.record(playerId, { gameId: 'peaks', score: result.score, cleared: result.cleared, maxStreak: result.maxStreak, newStars, countsAsGame: fresh });
    }
    const wallet = completed.length ? walletOf(await this.db.player.findUniqueOrThrow({ where: { id: playerId } })) : reward?.wallet;
    return { progress: toRow(row), score: result.score, stars: result.stars, cleared: result.cleared, passed: levelPassed(result), improved: better, granted: reward?.granted, wallet, completed };
  }

  async progress(playerId: string): Promise<CampaignRow[]> {
    const rows = await this.db.campaignProgress.findMany({ where: { playerId } });
    return rows.map(toRow);
  }
}

function toRow(r: { layoutId: string; layoutVersion: number; bestScore: number; stars: number; cleared: boolean; attempts: number; updatedAt: Date }): CampaignRow {
  return { layoutId: r.layoutId, layoutVersion: r.layoutVersion, bestScore: r.bestScore, stars: r.stars, cleared: r.cleared, attempts: r.attempts, updatedAt: r.updatedAt.toISOString() };
}

export async function campaignRoutes(app: FastifyInstance, campaign: CampaignService, tokens: TokenService) {
  const playerOf = async (h: string | undefined) => (await tokens.verifyAccess(h?.startsWith('Bearer ') ? h.slice(7) : null))?.sub ?? null;

  app.get('/campaign/progress', async (req, reply) => {
    const id = await playerOf(req.headers.authorization);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    return campaign.progress(id);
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
