import { BoardIdSchema, RANK_LIST_SIZE, boardSums, DEFAULT_REWARD_RULES, RewardRulesSchema, boostersTotal, energyChange, energyNow, isThemeKey, levelFromXp, setThemeCatalog, themeDef, type BoardId, type RewardRules, type WalletBooster } from '@peakspin/rules-schema';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { displayName, type TokenService } from './auth/tokens';
import { Prisma, type Db } from './db';

export type RewardSource =
  | 'solo'
  | 'offline'
  | 'campaign'
  | 'campaign-star'
  | 'campaign-chapter'
  | 'campaign-3star'
  | 'campaign-boss'
  | 'hint-spend'
  | 'booster-spend'
  | 'race'
  | 'mission'
  | 'achievement'
  | 'group-challenge'
  | 'league'
  | 'tournament'
  | 'tournament-prize'
  | 'season-prize'
  | 'daily'
  | 'daily-gift'
  | 'pass'
  | 'theme-stars';

/** Šta je dodijeljeno (0 ako je već dodijeljeno). */
export interface Granted {
  coins: number;
  xp: number;
  hints: number;
  reasons: string[];
  /** teme koje je igrač ovim dobio (PLAN A12; nema ih kad je već ima) */
  themes?: string[];
}

/** Ko još treba znati za XP (lige). */
export interface XpListener {
  addPoints(playerId: string, xp: number): Promise<void>;
}
export interface RewardItem {
  coins: number;
  xp: number;
  /** pomoći "pokaži potez" (PLAN A8.6) */
  hints?: number;
  /** boosteri (PLAN A10) */
  boosters?: Partial<Record<WalletBooster, number>>;
  /** teme (PLAN A12): nagrada poglavlja, mjesto u sezoni; u ledgeru kao `theme:<id>` u razlogu (povrat kupovine je ne skida) */
  themes?: string[];
  /** energija (PLAN A19: dnevni poklon, propusnica); smije preći maksimum do `energyHardCap` */
  energy?: number;
  reason: string;
}

/** Boosteri u novčaniku (PLAN A10). */
export type WalletBoosters = Record<WalletBooster, number>;
const BOOST_COLUMN = { addTime: 'boostAddTime', undo: 'boostUndo', wildToPile: 'boostWild', hammer: 'boostHammer', shuffle: 'boostShuffle' } as const;
/** Prisma `increment` za kolone boostera (prazno kad nema ničega). */
export function boosterIncrement(b: Partial<Record<WalletBooster, number>> | undefined, sign = 1): Record<string, { increment: number }> {
  const out: Record<string, { increment: number }> = {};
  for (const [k, col] of Object.entries(BOOST_COLUMN)) {
    const n = (b?.[k as WalletBooster] ?? 0) * sign;
    if (n) out[col] = { increment: n };
  }
  return out;
}

export interface Wallet {
  coins: number;
  xp: number;
  /** pomoći "pokaži potez" (PLAN A8.6) */
  hints: number;
  /** energija sada (PLAN A9.1) i od kada teče punjenje (ms, server); telefon dalje računa sam (`energyNow`) */
  energy: number;
  energyAt: number;
  /** ms do sljedeće ⚡ (null kad je puna) */
  energyNextInMs: number | null;
  /** neograničena energija do (ms, sat servera) i ms do kraja; null = nema (PLAN A9) */
  energyUnlimitedUntil: number | null;
  energyUnlimitedMs: number | null;
  /** kupljeno "Bez reklama" (PLAN A9.4) */
  noAds: boolean;
  /** promjene nadimka koje igrač ima (prva besplatna) */
  nameChanges: number;
  /** boosteri (PLAN A10) */
  boosters: WalletBoosters;
  /** izgled igre (PLAN A12): kupljene teme i izabrana */
  themes: string[];
  theme: string;
  /** proba teme (PLAN A12.3): ms do kraja po temi; 0 = proba je bila i istekla (svaka tema jednom) */
  themeTrialMs: Record<string, number>;
  /** PLAN A19.5: ms do kraja ponude početnog paketa (0 = istekla); null = ponuda bez roka */
  starterMs: number | null;
  level: number;
  xpIntoLevel: number;
  xpForNext: number;
}

/** Pravila nagrada koja trenutno važe (admin ih mijenja; RewardService ih drži ažurnim). */
let current: RewardRules = DEFAULT_REWARD_RULES;
export const currentRewardRules = () => current;
/** boosteri novog igrača (PLAN A10): `boostersStart` od svake vrste */
export const startBoosters = () => {
  const n = current.boostersStart;
  return { boostAddTime: n, boostUndo: n, boostWild: n, boostHammer: n, boostShuffle: n };
};

/** probe tema iz baze ({ tema: kraj u ms }; PLAN A12.3) */
export function themeTrialsOf(j: unknown): Record<string, number> {
  if (!j || typeof j !== 'object' || Array.isArray(j)) return {};
  return Object.fromEntries(Object.entries(j as Record<string, unknown>).filter((e): e is [string, number] => typeof e[1] === 'number'));
}

/** Da li igrač može koristiti temu: besplatna, kupljena ili proba koja još traje. */
export function hasTheme(p: { themes: string[]; themeTrials?: unknown }, theme: string, now = Date.now()): boolean {
  if (themeDef(theme)?.free) return true;
  return p.themes.includes(theme) || (themeTrialsOf(p.themeTrials)[theme] ?? 0) > now;
}

export const walletOf = (
  p: { coins: number; xp: number; hints?: number; energy?: number; energyAt?: Date; energyUnlimitedUntil?: Date | null; noAds?: boolean; nameChanges?: number; boostAddTime?: number; boostUndo?: number; boostWild?: number; boostHammer?: number; boostShuffle?: number; themes?: string[]; theme?: string; themeTrials?: unknown; createdAt?: Date },
  rules: RewardRules = current,
): Wallet => {
  const now = Date.now();
  const e = energyNow(p.energy ?? rules.economy.energyMax, p.energyAt?.getTime() ?? now, now, rules.economy);
  const until = p.energyUnlimitedUntil && p.energyUnlimitedUntil.getTime() > now ? p.energyUnlimitedUntil.getTime() : null;
  return {
    coins: p.coins,
    xp: p.xp,
    hints: p.hints ?? 0,
    energy: e.energy,
    energyAt: e.at,
    energyNextInMs: e.nextInMs,
    energyUnlimitedUntil: until,
    energyUnlimitedMs: until ? until - now : null,
    noAds: p.noAds ?? false,
    nameChanges: p.nameChanges ?? 1,
    boosters: { addTime: p.boostAddTime ?? 0, undo: p.boostUndo ?? 0, wildToPile: p.boostWild ?? 0, hammer: p.boostHammer ?? 0, shuffle: p.boostShuffle ?? 0 },
    themes: p.themes ?? [],
    // izabrana tema čija je proba istekla (a nije kupljena) crta se kao osnovna
    theme: p.theme && hasTheme({ themes: p.themes ?? [], themeTrials: p.themeTrials }, p.theme, now) ? p.theme : 'classic',
    themeTrialMs: Object.fromEntries(Object.entries(themeTrialsOf(p.themeTrials)).map(([t, until]) => [t, Math.max(0, until - now)])),
    starterMs: rules.economy.starterHours > 0 && p.createdAt ? Math.max(0, p.createdAt.getTime() + rules.economy.starterHours * 3_600_000 - now) : null,
    ...levelFromXp(p.xp, rules.xpPerLevel),
  };
};

export class RewardRulesError extends Error {
  constructor(readonly issues: unknown) {
    super('INVALID');
  }
}

/**
 * Energija do maksimuma (PLAN A19.2: novi nivo igrača, završeno poglavlje). Jednom po (source, sourceId);
 * energija iznad maksimuma (kupljena) ostaje. null = već dato.
 */
export async function refillEnergy(db: Db, playerId: string, source: string, sourceId: string, reason: string) {
  try {
    return await db.$transaction(async (tx) => {
      const p = await tx.player.findUniqueOrThrow({ where: { id: playerId } });
      const E = current.economy;
      const now = Date.now();
      const cur = energyChange(p.energy, p.energyAt.getTime(), now, 0, E).energy;
      const c = energyChange(p.energy, p.energyAt.getTime(), now, Math.max(0, E.energyMax - cur), E);
      await tx.rewardLedger.create({ data: { playerId, source, sourceId, coins: 0, xp: 0, hints: 0, energy: c.applied, reason } });
      return tx.player.update({ where: { id: playerId }, data: { energy: c.energy, energyAt: new Date(c.at) } });
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return null;
    throw e;
  }
}

/** Izvori sa seedom sa telefona: zajednički dnevni limit coinsa (ne može se farmati izmišljenim partijama). */
const CAPPED: RewardSource[] = ['offline', 'campaign'];

/**
 * Dodjela nagrada. Jedna partija (source + sourceId) daje nagradu samo jednom (RewardLedger je jedinstven),
 * pa ponovno slanje istog replaya ne daje ništa.
 */
/** važeća pravila; uz njih i katalog tema (teme iz kataloga važe za kupovinu, izbor, probu i nagrade) */
function setCurrent(rules: RewardRules) {
  current = rules;
  setThemeCatalog(rules.economy.catalogThemes);
}

export class RewardService {
  constructor(
    private readonly db: Db,
    rules: RewardRules = DEFAULT_REWARD_RULES,
  ) {
    setCurrent(rules);
  }

  get rules(): RewardRules {
    return current;
  }

  private xpListener: XpListener | null = null;
  onXp(l: XpListener) {
    this.xpListener = l;
  }

  /** Učitaj zadnju verziju iz baze (Setting 'rewards'); bez nje važi default iz rules-schema. */
  async load() {
    const row = await this.db.setting.findFirst({ where: { key: 'rewards' }, orderBy: { version: 'desc' } });
    const parsed = row ? RewardRulesSchema.safeParse(row.value) : null;
    setCurrent(parsed?.success ? parsed.data : DEFAULT_REWARD_RULES);
    return { version: row?.version ?? 0, rules: current, updatedAt: row?.updatedAt.toISOString() ?? null };
  }

  /** Admin: nova verzija pravila nagrada (važi odmah za nove partije). */
  async update(raw: unknown) {
    const r = RewardRulesSchema.safeParse(raw);
    if (!r.success) throw new RewardRulesError(r.error.issues);
    const last = await this.db.setting.findFirst({ where: { key: 'rewards' }, orderBy: { version: 'desc' } });
    const row = await this.db.setting.create({ data: { key: 'rewards', version: (last?.version ?? 0) + 1, value: r.data as object } });
    setCurrent(r.data);
    return { version: row.version, rules: current, updatedAt: row.updatedAt.toISOString() };
  }

  /** Vraća dodijeljeno (0 ako je već dodijeljeno) i novi novčanik. */
  async grant(playerId: string, source: RewardSource, sourceId: string, items: RewardItem[]): Promise<{ granted: Granted; wallet: Wallet }> {
    let coins = items.reduce((n, i) => n + i.coins, 0);
    const xp = items.reduce((n, i) => n + i.xp, 0);
    const hints = items.reduce((n, i) => n + (i.hints ?? 0), 0);
    const energy = items.reduce((n, i) => n + (i.energy ?? 0), 0);
    const boosters: WalletBoosters = { addTime: 0, undo: 0, wildToPile: 0, hammer: 0, shuffle: 0 };
    for (const i of items) for (const k of Object.keys(boosters) as WalletBooster[]) boosters[k] += i.boosters?.[k] ?? 0;
    const hasBoosters = boostersTotal(boosters) > 0;
    const reasons = items.filter((i) => i.coins || i.xp || i.hints || i.energy || (i.boosters && boostersTotal(i.boosters) > 0) || i.themes?.length).map((i) => i.reason);
    // nepoznata tema (npr. uklonjena iz kataloga) se ne daje
    const wantThemes = [...new Set(items.flatMap((i) => i.themes ?? []))].filter((t) => isThemeKey(t) && !themeDef(t)?.free);
    let themes: string[] = [];
    try {
      let player = await this.db.$transaction(async (tx) => {
        if (wantThemes.length) {
          const p = await tx.player.findUniqueOrThrow({ where: { id: playerId }, select: { themes: true } });
          themes = wantThemes.filter((t) => !p.themes.includes(t));
        }
        if (CAPPED.includes(source) && coins > 0) {
          const dayStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate()));
          const today = await tx.rewardLedger.aggregate({ where: { playerId, source: { in: CAPPED }, createdAt: { gte: dayStart } }, _sum: { coins: true } });
          coins = Math.max(0, Math.min(coins, this.rules.offlineDailyCapCoins - (today._sum.coins ?? 0)));
        }
        let energyData = {};
        let energyApplied = 0;
        if (energy > 0) {
          const p = await tx.player.findUniqueOrThrow({ where: { id: playerId }, select: { energy: true, energyAt: true } });
          const c = energyChange(p.energy, p.energyAt.getTime(), Date.now(), energy, this.rules.economy);
          energyApplied = c.applied;
          energyData = { energy: c.energy, energyAt: new Date(c.at) };
        }
        await tx.rewardLedger.create({ data: { playerId, source, sourceId, coins, xp, hints, energy: energyApplied, ...(hasBoosters ? { boosters } : {}), reason: [...reasons, ...themes.map((t) => `theme:${t}`)].join(',') || 'none' } });
        return tx.player.update({ where: { id: playerId }, data: { coins: { increment: coins }, xp: { increment: xp }, hints: { increment: hints }, ...energyData, ...boosterIncrement(boosters), ...(themes.length ? { themes: { push: themes } } : {}) } });
      });
      if (xp > 0) await this.xpListener?.addPoints(playerId, xp).catch((e) => console.error('[league]', e));
      // PLAN A19.2: novi nivo igrača napuni energiju (jednom po nivou)
      if (xp > 0 && this.rules.economy.refillOnLevelUp) {
        const after = levelFromXp(player.xp, this.rules.xpPerLevel).level;
        if (after > levelFromXp(player.xp - xp, this.rules.xpPerLevel).level) player = (await refillEnergy(this.db, playerId, 'energy-levelup', `level:${after}`, 'levelUp')) ?? player;
      }
      return { granted: { coins, xp, hints, reasons, ...(themes.length ? { themes } : {}) }, wallet: walletOf(player, this.rules) };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const p = await this.db.player.findUniqueOrThrow({ where: { id: playerId } });
        return { granted: { coins: 0, xp: 0, hints: 0, reasons: [] }, wallet: walletOf(p, this.rules) };
      }
      throw e;
    }
  }

  /**
   * Potrošene pomoći u partiji (PLAN A8.6): telefon ih javi uz replay, server ih oduzme (nikad ispod 0).
   * `sourceId` je otisak partije, pa ponovno slanje istog rezultata ne troši dvaput.
   */
  async spendHints(playerId: string, sourceId: string, used: number): Promise<Wallet | null> {
    if (used <= 0) return null;
    try {
      const player = await this.db.$transaction(async (tx) => {
        const p = await tx.player.findUniqueOrThrow({ where: { id: playerId } });
        const take = Math.min(used, p.hints);
        await tx.rewardLedger.create({ data: { playerId, source: 'hint-spend', sourceId, coins: 0, xp: 0, hints: -take, reason: 'hints' } });
        return tx.player.update({ where: { id: playerId }, data: { hints: { decrement: take } } });
      });
      return walletOf(player, this.rules);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return null;
      throw e;
    }
  }

  /**
   * Potrošeni boosteri (PLAN A10): server ih izbroji u replayu (`countBoosters`) i oduzme (nikad ispod 0).
   * `sourceId` je otisak partije, pa ponovno slanje istog rezultata ne troši dvaput.
   */
  async spendBoosters(playerId: string, sourceId: string, used: Partial<Record<WalletBooster, number>>): Promise<Wallet | null> {
    if (boostersTotal(used) <= 0) return null;
    try {
      const player = await this.db.$transaction(async (tx) => {
        const p = await tx.player.findUniqueOrThrow({ where: { id: playerId } });
        const have: WalletBoosters = { addTime: p.boostAddTime, undo: p.boostUndo, wildToPile: p.boostWild, hammer: p.boostHammer, shuffle: p.boostShuffle };
        const take: WalletBoosters = { addTime: 0, undo: 0, wildToPile: 0, hammer: 0, shuffle: 0 };
        for (const k of Object.keys(take) as WalletBooster[]) take[k] = Math.min(used[k] ?? 0, have[k]);
        const neg = Object.fromEntries(Object.entries(take).map(([k, v]) => [k, -v]));
        // manjak (telefon je imao boostere koje server još nije upisao) ostaje zabilježen u razlogu
        const short = boostersTotal(used) - boostersTotal(take);
        await tx.rewardLedger.create({ data: { playerId, source: 'booster-spend', sourceId, coins: 0, xp: 0, hints: 0, boosters: neg, reason: short > 0 ? `boosters,short:${short}` : 'boosters' } });
        return tx.player.update({ where: { id: playerId }, data: boosterIncrement(take, -1) });
      });
      return walletOf(player, this.rules);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return null;
      throw e;
    }
  }

  /** Nagrade za završenu partiju (solo, kampanja). */
  gameItems(gameId: 'peaks' | 'spinyamb' | 'freecell' | 'kockice' | 'spider' | 'blocks' | 'blockfit' | 'ludo' | 'hexa' | 'five' | 'tictac', r: { cleared?: boolean; solved?: boolean; goalsReached?: number; targetReached?: boolean; difficulty?: 'easy' | 'medium' | 'hard'; lines?: number; ludoWin?: boolean; fiveWin?: boolean; tictacWin?: boolean }): RewardItem[] {
    const R = this.rules;
    const items: RewardItem[] = [{ ...R.soloFinished, reason: 'finished' }];
    if (gameId === 'peaks' && r.cleared) items.push({ ...R.peaksCleared, reason: 'cleared' });
    // Spider i FreeCell: nagrada po težini brze igre (lako manje, teško više)
    if (gameId === 'freecell' && r.solved) items.push({ ...(r.difficulty === 'easy' ? R.freecellSolvedEasy : r.difficulty === 'hard' ? R.freecellSolvedHard : R.freecellSolved), reason: 'solved' });
    if (gameId === 'kockice' && r.targetReached) items.push({ ...R.kockiceTarget, reason: 'target' });
    if (gameId === 'ludo' && r.ludoWin) items.push({ ...R.ludoWin, reason: 'win' });
    if (gameId === 'five' && r.fiveWin) items.push({ ...R.fiveWin, reason: 'win' });
    if (gameId === 'tictac' && r.tictacWin) items.push({ ...R.tictacWin, reason: 'win' });
    if (gameId === 'spider' && r.solved) items.push({ ...(r.difficulty === 'easy' ? R.spiderSolvedEasy : r.difficulty === 'hard' ? R.spiderSolvedHard : R.spiderSolved), reason: 'solved' });
    // Blokovi (PLAN A16 faza 5): za svakih 10 obrisanih redova
    const tens = gameId === 'blocks' ? Math.floor((r.lines ?? 0) / 10) : 0;
    if (tens > 0) items.push({ coins: R.blocksLines10.coins * tens, xp: R.blocksLines10.xp * tens, reason: `lines×${tens * 10}` });
    // Slagalica (PLAN A17 faza 3): za svakih 10 očišćenih linija
    const fitTens = gameId === 'blockfit' ? Math.floor((r.lines ?? 0) / 10) : 0;
    if (fitTens > 0) items.push({ coins: R.blockfitLines10.coins * fitTens, xp: R.blockfitLines10.xp * fitTens, reason: `lines×${fitTens * 10}` });
    // Saće (PLAN A18.2): za svakih 10 očišćenih redova
    const hexTens = gameId === 'hexa' ? Math.floor((r.lines ?? 0) / 10) : 0;
    if (hexTens > 0) items.push({ coins: R.hexaLines10.coins * hexTens, xp: R.hexaLines10.xp * hexTens, reason: `lines×${hexTens * 10}` });
    if (gameId === 'spinyamb' && r.goalsReached) items.push({ coins: R.spinGoalReached.coins * r.goalsReached, xp: R.spinGoalReached.xp * r.goalsReached, reason: `goals×${r.goalsReached}` });
    return items;
  }

  /** Dnevni izazov: nagrada za odigran izazov dana (uz gameItems). */
  dailyItems(): RewardItem[] {
    return [{ ...this.rules.dailyPlayed, reason: 'daily' }];
  }

  /** Online utrka: svako ko je završio (verifikovan replay) + pobjednik(ci) po broju igrača. */
  async grantRace(matchId: string, rows: { playerId: string; place: number; valid: boolean }[], accounts: ReadonlySet<string>) {
    const R = this.rules;
    const winCoins = R.raceWin.coinsByPlayers[Math.min(Math.max(rows.length, 2), 6) - 2] ?? 0;
    for (const r of rows) {
      if (!r.valid || !accounts.has(r.playerId)) continue;
      const items: RewardItem[] = [{ ...R.raceFinished, reason: 'raceFinished' }];
      if (r.place === 1 && rows.length > 1) items.push({ coins: winCoins, xp: R.raceWin.xp, reason: 'raceWin' });
      await this.grant(r.playerId, 'race', matchId, items);
    }
  }
}

// ─────────────────────────── rang liste ───────────────────────────

export type Period = 'day' | 'week' | 'all';
export type Scope = 'global' | 'friends' | 'group';

export function periodStart(period: Period, now = new Date()): Date | null {
  if (period === 'all') return null;
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  if (period === 'week') d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); // ponedjeljak
  return d;
}

export interface LeaderboardRow {
  rank: number;
  playerId: string;
  name: string;
  score: number;
}

/** Najbolji rezultat po igraču u periodu (Peaks: bodovi partije, Spin Yamb: ukupno). */
export class LeaderboardService {
  constructor(private readonly db: Db) {}

  /** Upis rezultata (isti seed drugi put se zanemari). */
  async add(playerId: string, board: BoardId, score: number, seed: string): Promise<void> {
    try {
      await this.db.scoreEntry.create({ data: { playerId, gameId: board, score, seed } });
    } catch (e) {
      if ((e as { code?: string }).code !== 'P2002') throw e;
    }
  }

  /** Igrači u opsegu (null = svi); i za sezone. */
  async scopeIds(me: string | null, scope: Scope, groupId?: string): Promise<string[] | null> {
    if (scope === 'global') return null;
    if (!me) throw new Error('UNAUTHORIZED');
    if (scope === 'friends') {
      const f = await this.db.friendship.findMany({ where: { status: 'accepted', OR: [{ requesterId: me }, { addresseeId: me }] } });
      return [me, ...f.map((x) => (x.requesterId === me ? x.addresseeId : x.requesterId))];
    }
    if (!groupId || !(await this.db.groupMember.findUnique({ where: { groupId_playerId: { groupId, playerId: me } } }))) throw new Error('NOT_MEMBER');
    return (await this.db.groupMember.findMany({ where: { groupId } })).map((m) => m.playerId);
  }

  /** `gameId` = rang lista (BoardId): peaks, peaks-golf, peaks-pyramid, peaks-mahjong, spinyamb, freecell, kockice, spider. */
  async board(input: { gameId: BoardId; period: Period; scope: Scope; groupId?: string; me: string | null; limit?: number }) {
    const since = periodStart(input.period);
    const ids = await this.scopeIds(input.me, input.scope, input.groupId);
    const own: Prisma.ScoreEntryWhereInput = { gameId: input.gameId, ...(since ? { createdAt: { gte: since } } : {}) };
    // na listi su samo igrači koji su to izabrali (Player.rankListed); `me` ima mjesto koje bi imao i kad nije na listi
    const where: Prisma.ScoreEntryWhereInput = { ...own, player: { rankListed: true }, ...(ids ? { playerId: { in: ids } } : {}) };
    // Ne ljuti se (`boardSums`): zbir bodova u periodu; ostale liste: najbolji rezultat
    const sum = boardSums(input.gameId);
    const best = sum
      ? (await this.db.scoreEntry.groupBy({ by: ['playerId'], where, _sum: { score: true }, orderBy: { _sum: { score: 'desc' } }, take: input.limit ?? RANK_LIST_SIZE })).map((b) => ({ playerId: b.playerId, score: b._sum.score ?? 0 }))
      : (await this.db.scoreEntry.groupBy({ by: ['playerId'], where, _max: { score: true }, orderBy: { _max: { score: 'desc' } }, take: input.limit ?? RANK_LIST_SIZE })).map((b) => ({ playerId: b.playerId, score: b._max.score ?? 0 }));
    const players = await this.db.player.findMany({ where: { id: { in: best.map((b) => b.playerId) } } });
    const byId = new Map(players.map((p) => [p.id, p]));
    // isti rezultat = isto mjesto
    const rows: LeaderboardRow[] = best
      .map((b) => ({ rank: 0, playerId: b.playerId, name: displayName(byId.get(b.playerId)!), score: b.score }))
      .sort((x, y) => y.score - x.score || x.name.localeCompare(y.name)); // stabilan redoslijed kod istog rezultata
    rows.forEach((r, i) => (r.rank = i > 0 && rows[i - 1]!.score === r.score ? rows[i - 1]!.rank : i + 1));

    let me: LeaderboardRow | null = rows.find((r) => r.playerId === input.me) ?? null;
    if (!me && input.me) {
      const mine = await this.db.scoreEntry.aggregate({ where: { ...own, playerId: input.me }, _max: { score: true }, _sum: { score: true } });
      const myBest = sum ? mine._sum.score : mine._max.score;
      if (myBest !== null) {
        const better = await this.db.scoreEntry.groupBy({ by: ['playerId'], where, having: { score: sum ? { _sum: { gt: myBest } } : { _max: { gt: myBest } } } });
        const p = await this.db.player.findUniqueOrThrow({ where: { id: input.me } });
        me = { rank: better.length + 1, playerId: input.me, name: displayName(p), score: myBest };
      }
    }
    return { gameId: input.gameId, period: input.period, scope: input.scope, since: since?.toISOString() ?? null, rows, me };
  }
}

export async function leaderboardRoutes(app: FastifyInstance, boards: LeaderboardService, tokens: TokenService) {
  const Q = z.object({
    game: BoardIdSchema,
    period: z.enum(['day', 'week', 'all']).default('week'),
    scope: z.enum(['global', 'friends', 'group']).default('global'),
    groupId: z.uuid().optional(),
  });
  app.get('/leaderboard', async (req, reply) => {
    const q = Q.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: 'BAD_REQUEST', issues: q.error.issues });
    const h = req.headers.authorization;
    const me = (await tokens.verifyAccess(h?.startsWith('Bearer ') ? h.slice(7) : null))?.sub ?? null;
    try {
      return await boards.board({ gameId: q.data.game, period: q.data.period, scope: q.data.scope, groupId: q.data.groupId, me });
    } catch (e) {
      const m = (e as Error).message;
      if (m === 'UNAUTHORIZED') return reply.code(401).send({ error: m });
      if (m === 'NOT_MEMBER') return reply.code(403).send({ error: m });
      throw e;
    }
  });
}
