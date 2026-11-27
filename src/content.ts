import type { Db } from './db';
import { hashJson } from '@peakspin/net';
import {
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

/** Pravila bilo koje igre. */
export type GameRules = PeaksRules | SpinYambRules | FreeCellRules | KockiceRules | SpiderRules;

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

/** GET /content: pravila po igri i modu + nivoi. */
export interface ClientContent {
  rules: {
    peaks: { quick: ClientRules; race: ClientRules; campaign: ClientRules };
    spinyamb: { quick: ClientRules; race: ClientRules };
    freecell: { quick: ClientRules; race: ClientRules };
    kockice: { quick: ClientRules; race: ClientRules };
    spider: { quick: ClientRules; race: ClientRules };
  };
  layouts: PeaksLayout[];
}

export const RuleSetInputSchema = z.object({
  game: z.enum(['peaks', 'spinyamb', 'freecell', 'kockice', 'spider']),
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
  game === 'peaks' ? PeaksRulesSchema : game === 'freecell' ? FreeCellRulesSchema : game === 'kockice' ? KockiceRulesSchema : game === 'spider' ? SpiderRulesSchema : SpinYambRulesSchema;

/** Ugrađena pravila (id 'builtin', v0) kad nema objavljenog RuleSeta; isto u aplikaciji. FreeCell utrka i turnir: bez undo. */
export function builtinRules(game: GameId, mode: GameMode): GameRules {
  if (game === 'peaks') return PEAKS_DEFAULT_RULES;
  if (game === 'freecell') return mode === 'race' || mode === 'tournament' ? FREECELL_MULTIPLAYER_RULES : FREECELL_DEFAULT_RULES;
  if (game === 'kockice') return KOCKICE_DEFAULT_RULES;
  if (game === 'spider') return mode === 'race' || mode === 'tournament' ? SPIDER_MULTIPLAYER_RULES : SPIDER_DEFAULT_RULES;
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

  private constructor(private readonly db: Db) {}

  /** Učita sadržaj iz baze; prvo pokretanje: objavljeni defaulti iz rules-schema i nivoi iz packages/docs/examples. */
  static async load(db: Db, seedLayouts: PeaksLayout[]): Promise<ContentStore> {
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
    // prvi start: svi nivoi iz primjera; poslije: nivoi načina koji u bazi još nema (npr. Golf i Piramida)
    // i nivoi sa preprekama (oznaka 'obstacles', A1.11) kojih u bazi nema
    const have = new Set([...store.layouts.values()].map((l) => l.variant));
    for (const l of seedLayouts)
      if (!have.has(l.variant) || (l.tags.includes('obstacles') && !store.layouts.has(l.id))) await store.persistLayout(l);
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
   * `etag` se mijenja samo kad se sadržaj promijeni (objava pravila, snimljen nivo).
   */
  clientContent(): { etag: string; body: ClientContent } {
    const pick = (rs: StoredRuleSet) => ({ id: rs.id, version: rs.version, rulesHash: rs.rulesHash, rules: rs.rules });
    const body: ClientContent = {
      rules: {
        peaks: { quick: pick(this.resolve('peaks', 'quick')), race: pick(this.resolve('peaks', 'race')), campaign: pick(this.resolve('peaks', 'campaign')) },
        spinyamb: { quick: pick(this.resolve('spinyamb', 'quick')), race: pick(this.resolve('spinyamb', 'race')) },
        freecell: { quick: pick(this.resolve('freecell', 'quick')), race: pick(this.resolve('freecell', 'race')) },
        kockice: { quick: pick(this.resolve('kockice', 'quick')), race: pick(this.resolve('kockice', 'race')) },
        spider: { quick: pick(this.resolve('spider', 'quick')), race: pick(this.resolve('spider', 'race')) },
      },
      layouts: this.listLayouts().filter((l) => l.pools.includes('quick') || l.pools.includes('campaign')),
    };
    return { etag: `"${hashJson(body)}"`, body };
  }

  private async persistLayout(l: PeaksLayout) {
    const data = { version: l.version, data: l as object, updatedAt: new Date() };
    await this.db.layout.upsert({ where: { id: l.id }, create: { id: l.id, ...data }, update: data });
    this.layouts.set(l.id, l);
  }
}
