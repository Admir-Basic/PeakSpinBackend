import { verifyMatch, type MatchInfo, type MatchReplay, type MatchVerdict } from '@peakspin/net';
import type { RankingRow } from '@peakspin/protocol';
import type { Db } from './db';

export interface MatchSummary {
  matchId: string;
  gameId: string;
  transport: 'online' | 'lan';
  /** online: server je bio autoritet i replay je prošao; lan: seed je dao domaćin (nikad za rangirano) */
  verified: boolean;
  /** bar jedan igrač ima sumnjiv tempo (ide u admin red) */
  suspicious: boolean;
  endedAt: string;
  ranking: RankingRow[];
  verdicts: { playerId: string; valid: boolean; reason?: string; detail?: string; fastestRun: number; suspicious: boolean }[];
}

/**
 * Rezultati mečeva u bazi (Match + MatchPlayer sa replayem svakog igrača).
 * `accountIds`: koji playerId u meču su nalozi (online), da se veže MatchPlayer.playerId.
 */
export class ResultStore {
  constructor(private readonly db: Db) {}

  async record(info: MatchInfo, transport: MatchSummary['transport'], ranking: RankingRow[], replays: MatchReplay[], accountIds: ReadonlySet<string> = new Set()): Promise<MatchSummary> {
    const verdicts = verifyMatch(info, replays);
    const verified = transport === 'online' && verdicts.every((v) => v.verdict.valid);
    const suspicious = verdicts.some((v) => v.timing.suspicious);
    const byId = new Map(verdicts.map((v) => [v.playerId, v]));
    const rankOf = new Map(ranking.map((r) => [r.playerId, r]));

    const m = await this.db.match.create({
      data: {
        id: info.matchId,
        gameId: info.match.gameId,
        transport,
        verified,
        suspicious,
        ruleSetId: info.ruleSetId ?? null,
        rulesVersion: info.rulesVersion,
        seed: info.seed,
        setup: info.match as object,
        ranking: ranking as object,
        players: {
          create: replays.map((r) => {
            const v = flatVerdict(byId.get(r.playerId)!);
            const rank = rankOf.get(r.playerId);
            return {
              playerRef: r.playerId,
              playerId: accountIds.has(r.playerId) ? r.playerId : null,
              name: r.name,
              place: rank?.place ?? 0,
              score: Math.round(rank?.score ?? 0),
              valid: v.valid,
              reason: v.reason ?? null,
              suspicious: v.suspicious,
              fastestRun: v.fastestRun,
              replay: { actions: r.actions, claimedResult: r.claimedResult, ...(r.seed ? { seed: r.seed } : {}) } as object,
            };
          }),
        },
      },
      include: { players: true },
    });
    return toSummary(m);
  }

  async get(matchId: string): Promise<MatchSummary | null> {
    const m = await this.db.match.findUnique({ where: { id: matchId }, include: { players: true } });
    return m ? toSummary(m) : null;
  }

  async list(limit = 100): Promise<MatchSummary[]> {
    const rows = await this.db.match.findMany({ orderBy: { endedAt: 'desc' }, take: limit, include: { players: true } });
    return rows.map(toSummary);
  }
}

type MatchRow = {
  id: string;
  gameId: string;
  transport: string;
  verified: boolean;
  suspicious: boolean;
  endedAt: Date;
  ranking: unknown;
  players: { playerRef: string; valid: boolean; reason: string | null; fastestRun: number; suspicious: boolean }[];
};

function toSummary(m: MatchRow): MatchSummary {
  return {
    matchId: m.id,
    gameId: m.gameId,
    transport: m.transport as MatchSummary['transport'],
    verified: m.verified,
    suspicious: m.suspicious,
    endedAt: m.endedAt.toISOString(),
    ranking: m.ranking as RankingRow[],
    verdicts: m.players.map((p) => ({ playerId: p.playerRef, valid: p.valid, ...(p.reason ? { reason: p.reason } : {}), fastestRun: p.fastestRun, suspicious: p.suspicious })),
  };
}

export function flatVerdict(v: MatchVerdict) {
  return {
    playerId: v.playerId,
    valid: v.verdict.valid,
    ...(v.verdict.valid ? {} : { reason: v.verdict.reason, detail: v.verdict.detail }),
    fastestRun: v.timing.fastestRun,
    suspicious: v.timing.suspicious,
  };
}
