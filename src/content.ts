import type { Db } from './db';
import { hashJson } from '@peakspin/net';
import { withImageVersions } from './theme-assets';
import {
  CampaignSchema,
  type EconomyRules,
  STARTER_CAMPAIGNS,
  campaignEngine,
  campaignFromLayouts,
  mergeRules,
  type Campaign,
  type CampaignGame,
  PEAKS_DEFAULT_RULES,
  PeaksLayoutDraftSchema,
  PeaksLayoutSchema,
  PeaksRulesSchema,
  RuleSetTargetSchema,
  SPINYAMB_DEFAULT_RULES,
  SpinYambRulesSchema,
  FREECELL_DEFAULT_RULES,
  FREECELL_MULTIPLAYER_RULES,
  FreeCellRulesSchema,
  KOCKICE_DEFAULT_RULES,
  KockiceRulesSchema,
  BLOCKS_DEFAULT_RULES,
  BLOCKS_RACE_RULES,
  BlocksRulesSchema,
  type BlocksRules,
  BLOCKFIT_DEFAULT_RULES,
  BLOCKFIT_RACE_RULES,
  BlockFitRulesSchema,
  type BlockFitRules,
  HEXA_DEFAULT_RULES,
  HEXA_RACE_RULES,
  HexaRulesSchema,
  type HexaRules,
  LUDO_DEFAULT_RULES,
  LUDO_CAMPAIGN_RULES,
  FIVE_DEFAULT_RULES,
  FiveRulesSchema,
  type FiveRules,
  TICTAC_DEFAULT_RULES,
  TictacRulesSchema,
  type TictacRules,
  LUDO_RACE_RULES,
  LudoRulesSchema,
  type LudoRules,
  SPIDER_DEFAULT_RULES,
  SPIDER_MULTIPLAYER_RULES,
  SpiderRulesSchema,
  type FreeCellRules,
  type KockiceRules,
  type SpiderRules,
  compileLayout,
  resolveRuleSet,
  validateLayoutForRules,
  type GameId,
  type GameMode,
  type PeaksLayout,
  type PeaksRules,
  type PeaksVariant,
  type RuleSetTarget,
  type SpinYambRules,
} from '@peakspin/rules-schema';
import { z } from 'zod';
import { currentRewardRules } from './rewards';

/** Pravila bilo koje igre. */
export type GameRules = PeaksRules | SpinYambRules | FreeCellRules | KockiceRules | SpiderRules | BlocksRules | BlockFitRules | LudoRules | HexaRules | FiveRules | TictacRules;

/** RuleSet kako ga čuva server (jedan zapis po verziji; objavljena verzija se ne mijenja). */
export interface StoredRuleSet {
  id: string;
  game: GameId;
  version: number;
  status: 'draft' | 'published' | 'archived';
  name: string;
  target: RuleSetTarget;
  validFrom?: string;
  validTo?: string;
  rulesHash: string;
  rules: GameRules;
  updatedAt: string;
  publishedAt?: string;
}

export interface ClientRules {
  id: string;
  version: number;
  rulesHash: string;
  rules: unknown;
}

/** GET /content: pravila po igri i modu + nivoi + kampanje (po jedna objavljena za svaku igru). */
export interface ClientContent {
  rules: Record<GameId, { quick: ClientRules; race: ClientRules; campaign: ClientRules }>;
  layouts: PeaksLayout[];
  campaigns: Campaign[];
  /** PLAN A9: energija i prodavnica za coinse (iz pravila nagrada) */
  economy: EconomyRules;
}

/** Kampanja kako je čuva server (jedan zapis po verziji; objavljena se ne mijenja, kao RuleSet). */
export interface StoredCampaign {
  id: string;
  game: CampaignGame;
  version: number;
  status: 'draft' | 'published' | 'archived';
  campaign: Campaign;
  updatedAt: string;
  publishedAt?: string;
}

export const RuleSetInputSchema = z.object({
  game: z.enum(['peaks', 'spinyamb', 'freecell', 'kockice', 'spider', 'blocks', 'blockfit', 'ludo', 'hexa', 'five', 'tictac']),
  name: z.string().trim().min(1).max(80),
  target: RuleSetTargetSchema,
  validFrom: z.iso.datetime().optional(),
  validTo: z.iso.datetime().optional(),
  rules: z.unknown(),
});
export type RuleSetInput = z.infer<typeof RuleSetInputSchema>;

export class ContentError extends Error {
  constructor(
    readonly code: 'NOT_FOUND' | 'INVALID' | 'NOT_DRAFT' | 'CONFLICT',
    message: string,
    readonly issues?: unknown,
  ) {
    super(message);
  }
}

const rulesSchemaFor = (game: GameId) =>
  game === 'peaks' ? PeaksRulesSchema : game === 'freecell' ? FreeCellRulesSchema : game === 'kockice' ? KockiceRulesSchema : game === 'spider' ? SpiderRulesSchema : game === 'blocks' ? BlocksRulesSchema : game === 'blockfit' ? BlockFitRulesSchema : game === 'ludo' ? LudoRulesSchema : game === 'hexa' ? HexaRulesSchema : game === 'five' ? FiveRulesSchema : game === 'tictac' ? TictacRulesSchema : SpinYambRulesSchema;

/** Ugrađena pravila (id 'builtin', v0) kad nema objavljenog RuleSeta; isto u aplikaciji. FreeCell utrka i turnir: bez undo. */
export function builtinRules(game: GameId, mode: GameMode): GameRules {
  if (game === 'peaks') return PEAKS_DEFAULT_RULES;
  if (game === 'freecell') return mode === 'race' || mode === 'tournament' ? FREECELL_MULTIPLAYER_RULES : FREECELL_DEFAULT_RULES;
  if (game === 'kockice') return KOCKICE_DEFAULT_RULES;
  if (game === 'spider') return mode === 'race' || mode === 'tournament' ? SPIDER_MULTIPLAYER_RULES : SPIDER_DEFAULT_RULES;
  // blokovi (PLAN A16): utrka i dvoboj 2 min, solo 3 min
  if (game === 'blocks') return mode === 'race' || mode === 'tournament' ? BLOCKS_RACE_RULES : BLOCKS_DEFAULT_RULES;
  // Slagalica (PLAN A17): solo dok ima mjesta, utrka 3 min bez pomoći table
  if (game === 'blockfit') return mode === 'race' || mode === 'tournament' ? BLOCKFIT_RACE_RULES : BLOCKFIT_DEFAULT_RULES;
  // Ne ljuti se (PLAN A16.8): klasična pravila, sat poteza 15 s u sobi (solo ga u aplikaciji isključi)
  if (game === 'ludo') return mode === 'race' || mode === 'tournament' ? LUDO_RACE_RULES : mode === 'campaign' ? LUDO_CAMPAIGN_RULES : LUDO_DEFAULT_RULES;
  // Saće (PLAN A18.2): solo dok ima mjesta, utrka 3 min bez pomoći table
  if (game === 'hexa') return mode === 'race' || mode === 'tournament' ? HEXA_RACE_RULES : HEXA_DEFAULT_RULES;
  // Pet u nizu (PLAN A18.3): ista pravila za solo i sobu (solo u aplikaciji isključi sat poteza)
  if (game === 'five') return FIVE_DEFAULT_RULES;
  if (game === 'tictac') return TICTAC_DEFAULT_RULES;
  return SPINYAMB_DEFAULT_RULES;
}
function withDefaults(game: GameId, rules: unknown): GameRules {
  const p = rulesSchemaFor(game).safeParse(rules);
  return p.success ? p.data : (rules as GameRules);
}
const now = () => new Date().toISOString();
const slug = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'ruleset';

/**
 * Sadržaj koji uređuje admin: RuleSetovi i Peaks nivoi, u bazi (RuleSet, Layout).
 * Drži i kopiju u memoriji, pa soba bira pravila bez upita bazi (jedan server proces).
 */
export class ContentStore {
  private rulesets: StoredRuleSet[] = [];
  private layouts = new Map<string, PeaksLayout>();
  private campaigns: StoredCampaign[] = [];

  private constructor(private readonly db: Db) {}

  /** Učita sadržaj iz baze; prvo pokretanje: objavljeni defaulti iz rules-schema i nivoi iz packages/docs/examples. */
  static async load(db: Db, seedLayouts: PeaksLayout[], campaignSeed: { layouts: PeaksLayout[]; campaigns: unknown[] } = { layouts: [], campaigns: [] }): Promise<ContentStore> {
    const store = new ContentStore(db);
    for (const r of await db.ruleSet.findMany()) {
      store.rulesets.push({
        id: r.id,
        game: r.game as GameId,
        version: r.version,
        status: r.status as StoredRuleSet['status'],
        name: r.name,
        target: r.target as RuleSetTarget,
        validFrom: r.validFrom?.toISOString(),
        validTo: r.validTo?.toISOString(),
        rulesHash: r.rulesHash,
        // stara pravila nemaju nova polja (npr. golf, pyramid): šema doda defaulte
        rules: withDefaults(r.game as GameId, r.rules),
        updatedAt: r.updatedAt.toISOString(),
        publishedAt: r.publishedAt?.toISOString(),
      });
    }
    // stari nivoi nemaju `variant`: šema doda default (tripeaks)
    for (const l of await db.layout.findMany()) {
      const p = PeaksLayoutSchema.safeParse(l.data);
      store.layouts.set(l.id, p.success ? p.data : (l.data as PeaksLayout));
    }
    if (store.rulesets.length === 0) {
      await store.seed('peaks', 'Peaks: osnovna pravila', PEAKS_DEFAULT_RULES);
      // solo pravila (tajmer na prvu vrtnju); utrka sama forsira startsOn = roundStart (RoomHost)
      await store.seed('spinyamb', 'Spin Yamb: osnovna pravila', SPINYAMB_DEFAULT_RULES);
    }
    // FreeCell (dodan kasnije): osnovna pravila + utrka i turnir bez undo
    if (!store.rulesets.some((r) => r.game === 'freecell')) {
      await store.seed('freecell', 'FreeCell: osnovna pravila', FREECELL_DEFAULT_RULES);
      await store.seed('freecell', 'FreeCell: utrka i turnir', FREECELL_MULTIPLAYER_RULES, { type: 'modes', modes: ['race', 'tournament'] }, 'freecell-multiplayer');
    }
    // Kockice (PLAN A6, dodane kasnije): ista pravila za sve modove (nema pomagala)
    if (!store.rulesets.some((r) => r.game === 'kockice')) await store.seed('kockice', 'Kockice: osnovna pravila', KOCKICE_DEFAULT_RULES);
    // Spider (PLAN A7): osnovna pravila + utrka i turnir bez undo
    if (!store.rulesets.some((r) => r.game === 'spider')) {
      await store.seed('spider', 'Spider: osnovna pravila', SPIDER_DEFAULT_RULES);
      await store.seed('spider', 'Spider: utrka i turnir', SPIDER_MULTIPLAYER_RULES, { type: 'modes', modes: ['race', 'tournament'] }, 'spider-multiplayer');
    }
    // padajući blokovi (PLAN A16): solo 3 min, utrka i dvoboj 2 min
    if (!store.rulesets.some((r) => r.game === 'blocks')) {
      await store.seed('blocks', 'Blokovi: osnovna pravila', BLOCKS_DEFAULT_RULES);
      await store.seed('blocks', 'Blokovi: utrka i dvoboj', BLOCKS_RACE_RULES, { type: 'modes', modes: ['race', 'tournament'] }, 'blocks-race');
    }
    // Slagalica (PLAN A17): solo dok ima mjesta, utrka 3 min
    if (!store.rulesets.some((r) => r.game === 'blockfit')) {
      await store.seed('blockfit', 'Slagalica: osnovna pravila', BLOCKFIT_DEFAULT_RULES);
      await store.seed('blockfit', 'Slagalica: utrka', BLOCKFIT_RACE_RULES, { type: 'modes', modes: ['race', 'tournament'] }, 'blockfit-race');
    }
    // Ne ljuti se (PLAN A16.8): klasična pravila za solo i sobu
    if (!store.rulesets.some((r) => r.game === 'ludo')) await store.seed('ludo', 'Ne ljuti se: klasična pravila', LUDO_DEFAULT_RULES);
    // Saće (PLAN A18.2): solo dok ima mjesta, utrka 3 min
    if (!store.rulesets.some((r) => r.game === 'hexa')) {
      await store.seed('hexa', 'Saće: osnovna pravila', HEXA_DEFAULT_RULES);
      await store.seed('hexa', 'Saće: utrka', HEXA_RACE_RULES, { type: 'modes', modes: ['race', 'tournament'] }, 'hexa-race');
    }
    // Pet u nizu (PLAN A18.3): ista pravila za solo i sobu
    if (!store.rulesets.some((r) => r.game === 'five')) await store.seed('five', 'Pet u nizu: osnovna pravila', FIVE_DEFAULT_RULES);
    if (!store.rulesets.some((r) => r.game === 'tictac')) await store.seed('tictac', 'Iks-oks: osnovna pravila', TICTAC_DEFAULT_RULES);
    // prvi start: svi nivoi iz primjera; poslije: nivoi načina koji u bazi još nema (npr. Golf i Piramida)
    // i nivoi sa preprekama (oznaka 'obstacles', A1.11) kojih u bazi nema; nivo iz primjera sa većom verzijom
    // od one u bazi zamijeni stari (npr. proto-3 v3 bez lanca, 2026-12-04); izmjena iz dashboarda dobije veću verziju
    const have = new Set([...store.layouts.values()].map((l) => l.variant));
    for (const l of seedLayouts) {
      const inDb = store.layouts.get(l.id);
      if (!have.has(l.variant) || (l.tags.includes('obstacles') && !inDb) || (inDb && inDb.version < l.version)) await store.persistLayout(l);
    }
    // kampanje (PLAN A8); igra bez kampanje u bazi dobije ugrađeno prvo poglavlje (Peaks i Mahjong: iz rasporeda)
    for (const r of await db.campaign.findMany()) {
      const p = CampaignSchema.safeParse(r.data);
      if (!p.success) continue; // neispravan zapis se preskače (ne ruši server)
      store.campaigns.push({ id: r.id, game: r.game as CampaignGame, version: r.version, status: r.status as StoredCampaign['status'], campaign: p.data, updatedAt: r.updatedAt.toISOString(), publishedAt: r.publishedAt?.toISOString() });
    }
    for (const c of Object.values(STARTER_CAMPAIGNS))
      if (!store.campaigns.some((x) => x.game === c.game)) await store.writeCampaign({ id: c.id, game: c.game, version: 1, status: 'published', campaign: c, updatedAt: now(), publishedAt: now() });
    await store.seedCampaigns(campaignSeed);
    return store;
  }

  private async seed(game: GameId, name: string, rules: GameRules, target: RuleSetTarget = { type: 'global' }, id = `${game}-default`) {
    const rs: StoredRuleSet = {
      id,
      game,
      version: 1,
      status: 'published',
      name,
      target,
      rulesHash: hashJson(rules),
      rules,
      updatedAt: now(),
      publishedAt: now(),
    };
    await this.write(rs);
  }

  private async write(rs: StoredRuleSet) {
    const data = {
      game: rs.game,
      status: rs.status,
      name: rs.name,
      target: rs.target as object,
      validFrom: rs.validFrom ? new Date(rs.validFrom) : null,
      validTo: rs.validTo ? new Date(rs.validTo) : null,
      rulesHash: rs.rulesHash,
      rules: rs.rules as object,
      updatedAt: new Date(rs.updatedAt),
      publishedAt: rs.publishedAt ? new Date(rs.publishedAt) : null,
    };
    await this.db.ruleSet.upsert({ where: { id_version: { id: rs.id, version: rs.version } }, create: { id: rs.id, version: rs.version, ...data }, update: data });
    this.rulesets = this.rulesets.filter((x) => !(x.id === rs.id && x.version === rs.version));
    this.rulesets.push(rs);
  }

  // ─────────────────────────── RuleSet ───────────────────────────

  /** Najnovija verzija svakog RuleSeta (za listu u adminu). */
  listRuleSets(game?: GameId): StoredRuleSet[] {
    const latest = new Map<string, StoredRuleSet>();
    for (const rs of this.rulesets) {
      if (game && rs.game !== game) continue;
      const cur = latest.get(rs.id);
      if (!cur || rs.version > cur.version) latest.set(rs.id, rs);
    }
    return [...latest.values()].sort((a, b) => a.game.localeCompare(b.game) || a.name.localeCompare(b.name));
  }

  versions(id: string): StoredRuleSet[] {
    return this.rulesets.filter((r) => r.id === id).sort((a, b) => b.version - a.version);
  }

  getRuleSet(id: string, version?: number): StoredRuleSet {
    const v = this.versions(id);
    const rs = version === undefined ? v[0] : v.find((x) => x.version === version);
    if (!rs) throw new ContentError('NOT_FOUND', `RuleSet ${id} ne postoji`);
    return rs;
  }

  private checkRules(game: GameId, rules: unknown) {
    const r = rulesSchemaFor(game).safeParse(rules);
    if (!r.success) throw new ContentError('INVALID', 'Pravila nisu ispravna', r.error.issues);
    return r.data as GameRules;
  }

  async createRuleSet(input: RuleSetInput): Promise<StoredRuleSet> {
    const rules = this.checkRules(input.game, input.rules);
    let id = `${input.game}-${slug(input.name)}`;
    for (let i = 2; this.rulesets.some((r) => r.id === id); i++) id = `${input.game}-${slug(input.name)}-${i}`;
    const rs: StoredRuleSet = { id, game: input.game, version: 1, status: 'draft', name: input.name, target: input.target, validFrom: input.validFrom, validTo: input.validTo, rulesHash: hashJson(rules), rules, updatedAt: now() };
    await this.write(rs);
    return rs;
  }

  /** Mijenja nacrt. Ako je zadnja verzija objavljena, pravi novi nacrt (verzija + 1). */
  async updateRuleSet(id: string, input: Omit<RuleSetInput, 'game'>): Promise<StoredRuleSet> {
    const cur = this.getRuleSet(id);
    const rules = this.checkRules(cur.game, input.rules);
    const version = cur.status === 'draft' ? cur.version : cur.version + 1;
    const rs: StoredRuleSet = { ...cur, version, status: 'draft', name: input.name, target: input.target, validFrom: input.validFrom, validTo: input.validTo, rulesHash: hashJson(rules), rules, updatedAt: now(), publishedAt: undefined };
    await this.write(rs);
    return rs;
  }

  /** Objava: nacrt postaje objavljen i nepromjenjiv, prethodna objavljena verzija se arhivira. */
  async publishRuleSet(id: string): Promise<StoredRuleSet> {
    const cur = this.getRuleSet(id);
    if (cur.status !== 'draft') throw new ContentError('NOT_DRAFT', 'Objavljuje se samo nacrt');
    this.checkRules(cur.game, cur.rules);
    for (const old of this.versions(id)) if (old.status === 'published') await this.write({ ...old, status: 'archived' });
    const rs: StoredRuleSet = { ...cur, status: 'published', publishedAt: now(), updatedAt: now() };
    await this.write(rs);
    return rs;
  }

  /** Pravila za meč: objavljena i važeća, najspecifičniji target pobjeđuje (resolveRuleSet). */
  resolve(game: 'peaks', mode: GameMode): StoredRuleSet & { rules: PeaksRules };
  resolve(game: 'spinyamb', mode: GameMode): StoredRuleSet & { rules: SpinYambRules };
  resolve(game: 'freecell', mode: GameMode): StoredRuleSet & { rules: FreeCellRules };
  resolve(game: 'kockice', mode: GameMode): StoredRuleSet & { rules: KockiceRules };
  resolve(game: 'spider', mode: GameMode): StoredRuleSet & { rules: SpiderRules };
  resolve(game: 'blocks', mode: GameMode): StoredRuleSet & { rules: BlocksRules };
  resolve(game: 'blockfit', mode: GameMode): StoredRuleSet & { rules: BlockFitRules };
  resolve(game: 'ludo', mode: GameMode): StoredRuleSet & { rules: LudoRules };
  resolve(game: 'hexa', mode: GameMode): StoredRuleSet & { rules: HexaRules };
  resolve(game: 'five', mode: GameMode): StoredRuleSet & { rules: FiveRules };
  resolve(game: 'tictac', mode: GameMode): StoredRuleSet & { rules: TictacRules };
  resolve(game: GameId, mode: GameMode): StoredRuleSet {
    const pick = resolveRuleSet(
      this.rulesets.filter((r) => r.game === game),
      { mode, now: now() },
    ) as StoredRuleSet | undefined;
    if (pick) return pick;
    // isto kao ugrađena pravila u aplikaciji i SoloService ('builtin', v0): replay se tako može provjeriti
    const rules = builtinRules(game, mode);
    return { id: 'builtin', game, version: 0, status: 'published', name: 'builtin', target: { type: 'global' }, rulesHash: hashJson(rules), rules, updatedAt: now() };
  }

  // ─────────────────────────── kampanje (PLAN A8) ───────────────────────────

  private async writeCampaign(c: StoredCampaign) {
    const data = { game: c.game, status: c.status, data: c.campaign as object, updatedAt: new Date(c.updatedAt), publishedAt: c.publishedAt ? new Date(c.publishedAt) : null };
    await this.db.campaign.upsert({ where: { id_version: { id: c.id, version: c.version } }, create: { id: c.id, version: c.version, ...data }, update: data });
    this.campaigns = this.campaigns.filter((x) => !(x.id === c.id && x.version === c.version));
    this.campaigns.push(c);
  }

  /**
   * Sadržaj iz `pnpm gen:campaign` (PLAN A8.4): rasporedi kampanja kojih nema (ili su stariji), pa kampanja
   * čija je verzija veća od zadnje u bazi postane objavljena. Izmjena iz dashboarda ima veću verziju, pa je ne pregazi.
   */
  private async seedCampaigns(seed: { layouts: PeaksLayout[]; campaigns: unknown[] }) {
    for (const l of seed.layouts) if ((this.layouts.get(l.id)?.version ?? 0) < l.version) await this.persistLayout(l);
    for (const raw of seed.campaigns) {
      let c: Campaign;
      try {
        c = this.checkCampaign(raw);
      } catch (e) {
        console.warn('[content] kampanja iz primjera nije ispravna, preskačem:', (e as ContentError).issues ?? e);
        continue;
      }
      const cur = this.campaignVersions(c.id)[0];
      if (cur && cur.version >= c.version) continue;
      for (const old of this.campaigns.filter((x) => x.game === c.game && x.status === 'published')) await this.writeCampaign({ ...old, status: 'archived' });
      await this.writeCampaign({ id: c.id, game: c.game, version: c.version, status: 'published', campaign: c, updatedAt: now(), publishedAt: now() });
    }
  }

  /** Najnovija verzija svake kampanje (admin). */
  listCampaigns(): StoredCampaign[] {
    const latest = new Map<string, StoredCampaign>();
    for (const c of this.campaigns) if ((latest.get(c.id)?.version ?? 0) < c.version) latest.set(c.id, c);
    return [...latest.values()].sort((a, b) => a.game.localeCompare(b.game) || a.id.localeCompare(b.id));
  }

  campaignVersions(id: string): StoredCampaign[] {
    return this.campaigns.filter((c) => c.id === id).sort((a, b) => b.version - a.version);
  }

  getStoredCampaign(id: string, version?: number): StoredCampaign {
    const v = this.campaignVersions(id);
    const c = version === undefined ? v[0] : v.find((x) => x.version === version);
    if (!c) throw new ContentError('NOT_FOUND', `Kampanja ${id} ne postoji`);
    return c;
  }

  /**
   * Objavljena kampanja igre (najnovija objava). Peaks i Mahjong bez objavljene kampanje: iz rasporeda
   * sa pool-om `campaign`, pa novi nivo iz editora odmah ulazi u kampanju (kao prije A8).
   */
  campaign(game: CampaignGame): Campaign | null {
    const pub = this.campaigns.filter((c) => c.game === game && c.status === 'published').sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? ''))[0];
    if (pub) return pub.campaign;
    return game === 'peaks' || game === 'mahjong' ? campaignFromLayouts(game, this.listLayouts()) : null;
  }

  /** Šema + pravila svakog nivoa (spojena sa pravilima kampanje te igre) + rasporedi Peaksa i Mahjonga. */
  private checkCampaign(input: unknown): Campaign {
    const p = CampaignSchema.safeParse(input);
    if (!p.success) throw new ContentError('INVALID', 'Kampanja nije ispravna', p.error.issues);
    const c = p.data;
    const engine = campaignEngine(c.game);
    const base = this.resolve(engine as 'peaks', 'campaign').rules;
    const issues: string[] = [];
    for (const l of c.chapters.flatMap((ch) => ch.levels)) {
      const r = rulesSchemaFor(engine).safeParse(mergeRules(base, l.rules));
      if (!r.success) issues.push(`${l.id}: pravila nisu ispravna (${r.error.issues.map((i) => i.path.join('.')).join(', ')})`);
      if (l.layoutId) {
        const layout = this.layouts.get(l.layoutId);
        if (!layout) issues.push(`${l.id}: raspored ${l.layoutId} ne postoji`);
        else if ((layout.variant === 'mahjong') !== (c.game === 'mahjong')) issues.push(`${l.id}: raspored ${l.layoutId} nije za ${c.game}`);
      }
    }
    if (issues.length) throw new ContentError('INVALID', 'Kampanja nije ispravna', issues);
    return c;
  }

  /** Snima nacrt kampanje. Ako je zadnja verzija objavljena (ili arhivirana), pravi novi nacrt (verzija + 1). */
  async saveCampaign(input: unknown): Promise<StoredCampaign> {
    const c = this.checkCampaign(input);
    const cur = this.campaignVersions(c.id)[0];
    if (cur && cur.game !== c.game) throw new ContentError('CONFLICT', `Kampanja ${c.id} je za ${cur.game}`);
    const version = !cur ? 1 : cur.status === 'draft' ? cur.version : cur.version + 1;
    const stored: StoredCampaign = { id: c.id, game: c.game, version, status: 'draft', campaign: { ...c, version }, updatedAt: now() };
    await this.writeCampaign(stored);
    return stored;
  }

  /** Objava: nacrt postaje objavljen; prethodno objavljena kampanja iste igre se arhivira (jedna po igri). */
  async publishCampaign(id: string): Promise<StoredCampaign> {
    const cur = this.getStoredCampaign(id);
    if (cur.status !== 'draft') throw new ContentError('NOT_DRAFT', 'Objavljuje se samo nacrt');
    this.checkCampaign(cur.campaign);
    for (const old of this.campaigns.filter((x) => x.game === cur.game && x.status === 'published')) await this.writeCampaign({ ...old, status: 'archived' });
    const stored: StoredCampaign = { ...cur, status: 'published', publishedAt: now(), updatedAt: now() };
    await this.writeCampaign(stored);
    return stored;
  }

  // ─────────────────────────── Peaks nivoi ───────────────────────────

  listLayouts(): PeaksLayout[] {
    return [...this.layouts.values()].sort((a, b) => (a.campaignOrder ?? 999) - (b.campaignOrder ?? 999) || a.id.localeCompare(b.id));
  }

  getLayout(id: string): PeaksLayout {
    const l = this.layouts.get(id);
    if (!l) throw new ContentError('NOT_FOUND', `Nivo ${id} ne postoji`);
    return l;
  }

  /** Snima nivo iz editora: nacrt → compileLayout (ko koga pokriva) → provjera za trenutna pravila. */
  async saveLayout(draft: unknown): Promise<{ layout: PeaksLayout; warnings: string[] }> {
    const d = PeaksLayoutDraftSchema.safeParse(draft);
    if (!d.success) throw new ContentError('INVALID', 'Nivo nije ispravan', d.error.issues);
    let layout: PeaksLayout;
    try {
      const prev = this.layouts.get(d.data.id);
      layout = compileLayout({ ...d.data, version: prev ? prev.version + 1 : d.data.version });
    } catch (e) {
      throw new ContentError('INVALID', 'Raspored nije ispravan', (e as { issues?: unknown }).issues ?? String(e));
    }
    const warnings = validateLayoutForRules(layout, this.resolve('peaks', 'quick').rules.deck.deckCount);
    await this.persistLayout(layout);
    return { layout, warnings };
  }

  async deleteLayout(id: string) {
    this.getLayout(id);
    await this.db.layout.delete({ where: { id } });
    this.layouts.delete(id);
  }

  /** Nivoi za utrku i brzu igru (pool "quick"); sa `variant` samo taj način. */
  quickLayouts(variant?: PeaksVariant): PeaksLayout[] {
    return this.listLayouts().filter((l) => l.pools.includes('quick') && (!variant || l.variant === variant));
  }

  /**
   * Sve što aplikacija treba za solo i LAN: pravila po igri i modu + nivoi (brza igra i kampanja).
   * `etag` se mijenja samo kad se sadržaj promijeni (objava pravila ili kampanje, snimljen nivo).
   */
  clientContent(): { etag: string; body: ClientContent } {
    const pick = (rs: StoredRuleSet) => ({ id: rs.id, version: rs.version, rulesHash: rs.rulesHash, rules: rs.rules });
    const modes = (g: GameId) => ({ quick: pick(this.resolve(g as 'peaks', 'quick')), race: pick(this.resolve(g as 'peaks', 'race')), campaign: pick(this.resolve(g as 'peaks', 'campaign')) });
    const games: CampaignGame[] = ['peaks', 'mahjong', 'freecell', 'spider', 'kockice', 'spinyamb', 'blocks', 'blockfit', 'ludo', 'hexa', 'five', 'tictac'];
    const body: ClientContent = {
      rules: { peaks: modes('peaks'), spinyamb: modes('spinyamb'), freecell: modes('freecell'), kockice: modes('kockice'), spider: modes('spider'), blocks: modes('blocks'), blockfit: modes('blockfit'), ludo: modes('ludo'), hexa: modes('hexa'), five: modes('five'), tictac: modes('tictac') },
      layouts: this.listLayouts().filter((l) => l.pools.includes('quick') || l.pools.includes('campaign')),
      campaigns: games.map((g) => this.campaign(g)).filter((c): c is Campaign => !!c),
      // teme iz kataloga dobiju verziju slika sa servera (manifest.json), pa nove slike imaju novu adresu
      economy: (() => {
        const e = currentRewardRules().economy;
        return e.catalogThemes.length ? { ...e, catalogThemes: withImageVersions(e.catalogThemes) } : e;
      })(),
    };
    return { etag: `"${hashJson(body)}"`, body };
  }

  private async persistLayout(l: PeaksLayout) {
    const data = { version: l.version, data: l as object, updatedAt: new Date() };
    await this.db.layout.upsert({ where: { id: l.id }, create: { id: l.id, ...data }, update: data });
    this.layouts.set(l.id, l);
  }
}
