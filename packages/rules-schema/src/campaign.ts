import { z } from 'zod';
import { LocalizedTextSchema, m, type LocalizedText } from './meta';
import { themeKeySchema } from './cosmetics';
import type { PeaksLayout } from './peaks-layout';

/**
 * Kampanje (PLAN A8): svaka igra ima svoju kampanju (poglavlja → nivoi) i svoju priču.
 * Nivo mijenja pravila kampanje te igre (`rules`). Od 2026-12-01 nivo ima uslov pobjede (`win`, bez njega
 * zadani za igru: očišćen sto, riješeno, dostignut cilj) koji otvara sljedeći nivo, i do tri cilja (`goals`)
 * od kojih svaki ispunjen daje jednu zvjezdicu (i u izgubljenoj partiji). Sve ovdje je čisto (bez I/O),
 * pa aplikacija i server računaju isto.
 */

/** Igre sa kampanjom. Mahjong je tehnički Peaks, ali ima svoju kampanju i priču. Nova igra = nova vrijednost. */
export const CampaignGameSchema = z.enum(['peaks', 'mahjong', 'freecell', 'spider', 'kockice', 'spinyamb', 'blocks', 'blockfit', 'ludo', 'hexa', 'five', 'tictac']);
export type CampaignGame = z.infer<typeof CampaignGameSchema>;

/** Engine iza igre kampanje (Mahjong = Peaks engine sa `variant: 'mahjong'`). */
export const campaignEngine = (g: CampaignGame) => (g === 'mahjong' ? 'peaks' : g);

/** Polja rezultata enginea po kojima se mogu zadati ciljevi (isti nazivi kao u `*Result`). */
export const CAMPAIGN_METRICS = {
  // tilesLeft = tilesTotal − tilesCleared (izvedeno u `campaignFacts`)
  peaks: ['score', 'cleared', 'maxStreak', 'timeLeftMs', 'moves', 'tilesCleared', 'tilesLeft', 'deckLeft', 'wrongTaps'],
  mahjong: ['score', 'cleared', 'maxStreak', 'timeLeftMs', 'moves', 'tilesCleared', 'tilesLeft', 'wrongTaps'],
  freecell: ['solved', 'score', 'moves', 'timeLeftMs', 'undosUsed', 'homeCards', 'maxCombo'],
  spider: ['solved', 'score', 'runs', 'moves', 'timeLeftMs', 'undosUsed'],
  kockice: ['targetReached', 'score', 'total', 'turnsPlayed', 'busts', 'bestTurn', 'hotDice'],
  spinyamb: ['totalScore', 'goalsReached'],
  // padajući blokovi (PLAN A16 faza 4): cleared = nestale sve prepreke, targetReached = obrisan cilj redova
  blocks: ['targetReached', 'cleared', 'score', 'lines', 'timeLeftMs', 'goldCollected', 'obstaclesLeft', 'maxCombo', 'quads', 'pieces'],
  // Slagalica (PLAN A17 faza 5): targetReached = ispunjen cilj nivoa (bodovi, linije, prepreke), placed = postavljeni komadi
  blockfit: ['targetReached', 'score', 'lines', 'goldCollected', 'obstaclesLeft', 'maxCombo', 'perfectClears', 'placed'],
  // Ne ljuti se, Planinska staza (PLAN A16.8 faza 6): igrač je mjesto 0; won = prvi doveo sve figure na vrh,
  // captured = koliko puta su mu pojeli figuru, rolls = njegova bacanja, home = figure na vrhu
  ludo: ['won', 'place', 'captured', 'captures', 'rolls', 'crystals', 'home'],
  // Saće (PLAN A18.2): honeyCollected = sakupljen med, flowersLeft = nepokriveno cvijeće
  hexa: ['targetReached', 'score', 'lines', 'honeyCollected', 'flowersLeft', 'obstaclesLeft', 'maxCombo', 'perfectClears', 'placed'],
  // Pet u nizu (PLAN A18.3): igrač je mjesto 0; moves = njegovi kamenčići (samo uz pobjedu), starsTaken = uzete zvijezde,
  // longest = najduži niz, draw = neriješeno
  five: ['won', 'place', 'draw', 'moves', 'starsTaken', 'longest'],
  // Iks-oks (PLAN A18.4): igrač je X (mjesto 0); lost = izgubio (neriješeno nije poraz), moves = njegovi potezi
  // (samo uz pobjedu), boards = osvojene male table, covers = pokrivene figure (Babuške)
  tictac: ['won', 'draw', 'lost', 'moves', 'boards', 'covers'],
} as const satisfies Record<CampaignGame, readonly string[]>;

/** Mjere kod kojih je manje bolje (za prepoznavanje obrnutih ciljeva). */
const LOWER_BETTER = new Set(['moves', 'undosUsed', 'busts', 'wrongTaps', 'turnsPlayed', 'tilesLeft', 'obstaclesLeft', 'pieces', 'placed', 'captured', 'rolls', 'place', 'flowersLeft', 'lost']);
/** Da/ne mjere (1 = da). */
export const YES_NO_METRICS = new Set(['cleared', 'solved', 'targetReached', 'won', 'draw']);

export const CampaignMetricSchema = z.enum([...new Set(Object.values(CAMPAIGN_METRICS).flat())] as [string, ...string[]]);

export const CampaignGoalSchema = z.object({
  metric: CampaignMetricSchema.meta(m('Mjera', 'Metric', { helpBs: 'Polje rezultata partije (da/ne polja: 1 = da).', helpEn: 'Result field (yes/no fields: 1 = yes).' })),
  op: z.enum(['gte', 'lte', 'eq']).default('gte').meta(m('Uslov', 'Condition', { helpBs: 'gte = najmanje, lte = najviše, eq = tačno', helpEn: 'gte = at least, lte = at most, eq = exactly' })),
  value: z.number().meta(m('Vrijednost', 'Value')),
});
export type CampaignGoal = z.infer<typeof CampaignGoalSchema>;

/** Jedna replika priče. Bez `speaker` govori vodič kampanje. */
/** Šta se nacrta uz repliku (uvod poglavlja koje uvodi novu prepreku ili način igre). */
export const STORY_SHOWS = ['key', 'ice', 'gold', 'clock', 'lock', 'bomb', 'wild', 'golf', 'pyramid', 'tower', 'shuffle', 'cells', 'kingColumn', 'noUndo', 'suitBuild', 'suits2', 'suits4', 'dice6', 'dice5', 'opening', 'straight', 'reelHold', 'spins', 'reelWild', 'blStone', 'blIce', 'blGold', 'blKey', 'blBomb', 'blRise', 'bfStone', 'bfIce', 'bfGold', 'bfKey', 'bfBomb', 'bfLimit', 'ldTrail', 'ldCamp', 'ldRock', 'ldIce', 'ldBridge', 'ldLift', 'ldWind', 'ldFog', 'ldCrystal', 'ldAvalanche', 'hxLine', 'hxHoney', 'hxFlower', 'hxIce', 'hxStone', 'hxWasp', 'hxHole', 'fvLine', 'fvFour', 'fvRock', 'fvStar', 'fvSand', 'fvDouble', 'fvGrow', 'ttLine', 'ttBlock', 'ttPuzzle', 'ttSponge', 'ttDolls', 'ttCover', 'ttReveal', 'ttUltimate', 'ttSend', 'ttBoard'] as const;
export const StoryLineSchema = z.object({
  speaker: LocalizedTextSchema.optional().meta(m('Ko govori', 'Speaker', { helpBs: 'Prazno = vodič kampanje', helpEn: 'Empty = campaign guide' })),
  text: LocalizedTextSchema.meta(m('Tekst', 'Text')),
  /** dodano poslije (2026-11-30): crtež prepreke ili načina igre uz repliku */
  show: z.enum(STORY_SHOWS).optional().meta(m('Crtež uz repliku', 'Picture with the line')),
});
export const StorySceneSchema = z.array(StoryLineSchema).min(1).max(8);
export type StoryScene = z.infer<typeof StorySceneSchema>;

const idSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,63}$/)
  .meta(m('Oznaka', 'Id', { helpBs: 'mala slova, brojevi i crtica', helpEn: 'lowercase, digits and dashes' }));

export const CampaignLevelSchema = z.object({
  id: idSchema,
  /** raste kad se nivo promijeni (stari replay više ne važi) */
  version: z.number().int().min(1).meta(m('Verzija', 'Version')),
  name: LocalizedTextSchema.meta(m('Naziv', 'Name')),
  /** Peaks i Mahjong: raspored iz editora nivoa */
  layoutId: z.string().min(1).optional().meta(m('Raspored', 'Layout', { helpBs: 'Solitaire i Mahjong', helpEn: 'Solitaire and Mahjong' })),
  /** FreeCell i Spider: fiksno dijeljenje (isto u svakom pokušaju) */
  seed: z.string().min(1).max(64).optional().meta(m('Seed', 'Seed', { helpBs: 'FreeCell i Spider: isto dijeljenje u svakom pokušaju', helpEn: 'FreeCell and Spider: same deal on every attempt' })),
  /** izmjena pravila kampanje te igre (spaja se duboko; nizovi se zamijene) */
  rules: z.record(z.string(), z.unknown()).optional().meta(m('Izmjena pravila', 'Rules override')),
  /** uslov pobjede (svi moraju biti ispunjeni); bez njega zadani za igru (`DEFAULT_WIN`). Pobjeda otvara sljedeći nivo. */
  win: z
    .array(CampaignGoalSchema)
    .min(1)
    .max(3)
    .optional()
    .meta(m('Uslov pobjede', 'Win condition', { helpBs: 'Prazno = očisti sto / riješi / dostigni cilj. Može biti i obrnut (npr. ostavi tačno 2 karte).', helpEn: 'Empty = clear / solve / reach the target. Can be a twist (e.g. leave exactly 2 cards).' })),
  /** do tri cilja; svaki ispunjen daje jednu zvjezdicu (i bez pobjede) */
  goals: z.array(CampaignGoalSchema).max(3).meta(m('Ciljevi za zvjezdice', 'Star goals', { helpBs: 'Svaki ispunjen cilj = 1★ (redom od lakšeg)', helpEn: 'Each goal met = 1★ (easiest first)' })),
  story: StorySceneSchema.optional().meta(m('Replika prije nivoa', 'Line before level')),
  /** boss nivo (PLAN A11): posebno pravilo je u `rules` (npr. boss.avalancheSec), ova oznaka je za mapu i prozor prije nivoa */
  boss: z.boolean().optional().meta(m('Boss nivo', 'Boss level', { helpBs: 'Pravilo bossa ide u izmjenu pravila (npr. boss.avalancheSec, scoring.noTriples).', helpEn: 'The boss rule goes into the rules override (e.g. boss.avalancheSec, scoring.noTriples).' })),
});
export type CampaignLevel = z.infer<typeof CampaignLevelSchema>;

/** Boss pravilo (PLAN A11) iz izmjene pravila nivoa. */
export type CampaignBoss =
  | { kind: 'avalanche'; sec: number }
  | { kind: 'fog' }
  | { kind: 'lockedCell'; cards: number }
  | { kind: 'autoDeal'; moves: number }
  | { kind: 'noTriples' }
  | { kind: 'requiredCombo'; combo: string }
  | { kind: 'rise'; sec: number }
  | { kind: 'stones'; every: number; count: number }
  | { kind: 'snowslide'; every: number; zone: number }
  | { kind: 'wasp'; every: number; count: number }
  | { kind: 'double'; every: number }
  | { kind: 'sponge'; keep: number }
  | { kind: 'botFirst' };

export function campaignBoss(game: CampaignGame, level: Pick<CampaignLevel, 'rules'>): CampaignBoss | null {
  const r = (level.rules ?? {}) as { boss?: Record<string, unknown>; scoring?: Record<string, unknown> };
  const b = r.boss ?? {};
  if (game === 'peaks' && typeof b.avalancheSec === 'number' && b.avalancheSec > 0) return { kind: 'avalanche', sec: b.avalancheSec };
  if (game === 'mahjong' && b.fog === true) return { kind: 'fog' };
  if (game === 'freecell' && typeof b.lockedCellUntilHome === 'number' && b.lockedCellUntilHome > 0) return { kind: 'lockedCell', cards: b.lockedCellUntilHome };
  if (game === 'spider' && typeof b.autoDealMoves === 'number' && b.autoDealMoves > 0) return { kind: 'autoDeal', moves: b.autoDealMoves };
  if (game === 'kockice' && r.scoring?.noTriples === true) return { kind: 'noTriples' };
  if (game === 'spinyamb' && typeof b.requiredCombo === 'string' && b.requiredCombo) return { kind: 'requiredCombo', combo: b.requiredCombo };
  if (game === 'blocks' && typeof b.riseSec === 'number' && b.riseSec > 0) return { kind: 'rise', sec: b.riseSec };
  if (game === 'blockfit' && typeof b.stoneEvery === 'number' && b.stoneEvery > 0) return { kind: 'stones', every: b.stoneEvery, count: typeof b.stones === 'number' ? b.stones : 2 };
  if (game === 'hexa' && typeof b.stoneEvery === 'number' && b.stoneEvery > 0) return { kind: 'wasp', every: b.stoneEvery, count: typeof b.stones === 'number' ? b.stones : 1 };
  if (game === 'five' && typeof b.doubleEvery === 'number' && b.doubleEvery > 0) return { kind: 'double', every: b.doubleEvery };
  if (game === 'tictac') {
    // Spužva, ili pametan bot (srednji / težak) koji igra prvi (lak bot koji počinje je običan nivo)
    const tr = r as { fade?: unknown; first?: unknown; opponents?: { level?: unknown } };
    if (typeof tr.fade === 'number' && tr.fade > 0) return { kind: 'sponge', keep: tr.fade };
    if (tr.first === 1 && (tr.opponents?.level === 'medium' || tr.opponents?.level === 'hard')) return { kind: 'botFirst' };
  }
  if (game === 'ludo') {
    const av = ((level.rules ?? {}) as { trail?: { avalanche?: { every?: unknown; zone?: unknown } } }).trail?.avalanche;
    if (av && typeof av.every === 'number' && av.every > 0) return { kind: 'snowslide', every: av.every, zone: typeof av.zone === 'number' ? av.zone : 6 };
  }
  return null;
}

/** Naziv i opis boss pravila; `comboName` = naziv kombinacije za Spin Yamb (iz pravila igre). */
export function bossText(b: CampaignBoss, lang: GoalLang, comboName?: string): { name: string; text: string } {
  const bs = lang === 'bs';
  switch (b.kind) {
    case 'avalanche':
      return bs
        ? { name: 'Lavina', text: `Ako ${b.sec} s nema poteza, karta iz špila sama ode na odlagalište i prekine niz.` }
        : { name: 'Avalanche', text: `If you make no move for ${b.sec} s, a stock card goes to the pile by itself and breaks the streak.` };
    case 'fog':
      return bs ? { name: 'Magla', text: 'Vide se samo slobodne pločice; ostale su okrenute dok se ne oslobode.' } : { name: 'Fog', text: 'Only free tiles are shown; the rest stay face down until they are freed.' };
    case 'lockedCell':
      return bs
        ? { name: 'Zaključana ćelija', text: `Jedna slobodna ćelija je zaključana dok ${b.cards} karata ne ode u kuće.` }
        : { name: 'Locked cell', text: `One free cell stays locked until ${b.cards} cards are home.` };
    case 'autoDeal':
      return bs
        ? { name: 'Pauk žuri', text: `Poslije ${b.moves} poteza bez dijeljenja špil sam podijeli novi red.` }
        : { name: 'Hasty spider', text: `After ${b.moves} moves without a deal, the stock deals a new row by itself.` };
    case 'noTriples':
      return bs ? { name: 'Zabranjena trojka', text: 'Tri i više istih ne boduju kao kombinacija; jedinice i petice i dalje boduju same.' } : { name: 'No three of a kind', text: 'Three or more of a kind score nothing as a combination; ones and fives still score alone.' };
    case 'requiredCombo':
      return bs
        ? { name: 'Obavezna kombinacija', text: `Cilj runde važi tek kad u rundi upišeš: ${comboName ?? b.combo}.` }
        : { name: 'Required combination', text: `A round goal only counts once you score: ${comboName ?? b.combo}.` };
    case 'rise':
      return bs
        ? { name: 'Plima kamenja', text: `Svakih ${b.sec} s odozdo izađe red kamenja sa jednom rupom i digne cijelu tablu.` }
        : { name: 'Rising stone', text: `Every ${b.sec} s a row of stone with one gap rises from below and lifts the whole board.` };
    case 'stones':
      return bs
        ? { name: 'Kamena kiša', text: `Poslije svakog ${b.every}. komada na tablu padne ${b.count} ${plural(b.count, 'kamen', 'kamena', 'kamenova')}.` }
        : { name: 'Stone rain', text: `After every ${b.every}th piece, ${b.count} stone${b.count === 1 ? '' : 's'} fall onto the board.` };
    case 'wasp':
      return bs
        ? { name: 'Osa', text: `Poslije svakog ${b.every}. komada osa ostavi ${b.count} ${plural(b.count, 'kamen', 'kamena', 'kamenova')} na prazno polje. Kamen se čisti sa redom.` }
        : { name: 'The wasp', text: `After every ${b.every}th piece the wasp drops ${b.count} stone${b.count === 1 ? '' : 's'} onto an empty cell. Stones clear with their line.` };
    case 'double':
      return bs
        ? { name: 'Dupli potez', text: `Svaki ${b.every}. potez bot stavi dva kamenčića zaredom. Blokiraj na vrijeme!` }
        : { name: 'Double move', text: `Every ${b.every}th turn the bot places two stones in a row. Block early!` };
    case 'sponge':
      return bs
        ? { name: 'Spužva', text: `Svako drži najviše ${b.keep} znaka. Kad nacrtaš sljedeći, spužva obriše tvoj najstariji.` }
        : { name: 'Sponge', text: `Each player keeps at most ${b.keep} marks. When you draw another, the sponge wipes your oldest.` };
    case 'botFirst':
      return bs ? { name: 'Direktor igra prvi', text: 'Pametan protivnik počinje partiju. Prvo se brani, pa napadni.' } : { name: 'The principal moves first', text: 'A smart opponent opens the game. Defend first, then attack.' };
    case 'snowslide':
      return bs
        ? { name: 'Lavina', text: `Svakih ${b.every} ${plural(b.every, 'krug', 'kruga', 'krugova')} lavina vrati sve figure sa zadnjih ${b.zone} polja ispod vrha do kampa ispod. Na kampu si siguran.` }
        : { name: 'Avalanche', text: `Every ${b.every} round${b.every === 1 ? '' : 's'} an avalanche sweeps every piece on the last ${b.zone} fields below the summit down to the camp below. A camp keeps you safe.` };
  }
}

export const CampaignRewardSchema = z.object({
  coins: z.number().int().min(0).default(0).meta(m('Coinsi', 'Coins')),
  xp: z.number().int().min(0).default(0).meta(m('XP', 'XP')),
  hints: z.number().int().min(0).default(0).meta(m('Pomoći', 'Hints')),
  /** PLAN A12: tema koju poglavlje daje (npr. finale kampanje); igrač koji je već ima ne dobija ništa više */
  theme: themeKeySchema('Tema (nagrada)', 'Theme (reward)', { helpBs: 'Završeno poglavlje daje ovu temu zauvijek (npr. zadnje poglavlje kampanje).', helpEn: 'Finishing the chapter gives this theme for good (e.g. the last chapter of a campaign).' }).optional(),
});

export const CampaignChapterSchema = z.object({
  id: idSchema,
  name: LocalizedTextSchema.meta(m('Naziv', 'Name')),
  /** zvjezdice iz ove kampanje potrebne za ulazak (uz pređeno prethodno poglavlje) */
  starsToUnlock: z.number().int().min(0).default(0).meta(m('Zvjezdica za otključavanje', 'Stars to unlock', { unit: 'count' })),
  intro: StorySceneSchema.optional().meta(m('Uvod', 'Intro')),
  outro: StorySceneSchema.optional().meta(m('Kraj', 'Outro')),
  levels: z.array(CampaignLevelSchema).min(1).max(60),
  /** jednom, kad su pređeni svi nivoi poglavlja */
  reward: CampaignRewardSchema.default({ coins: 0, xp: 0, hints: 0 }),
  /** izgled poglavlja (PLAN A12.3): kupovna tema u kojoj se poglavlje igra, kao izlog prodavnice */
  theme: themeKeySchema('Tema poglavlja', 'Chapter theme', { helpBs: 'Poglavlje se igra u ovoj temi (karte i sto); igrač je vidi i prije kupovine.', helpEn: 'The chapter is played in this theme (cards and table); players see it before buying.' }).optional(),
});
export type CampaignChapter = z.infer<typeof CampaignChapterSchema>;

export const CampaignGuideSchema = z.object({
  id: idSchema,
  name: LocalizedTextSchema.meta(m('Ime vodiča', 'Guide name')),
});

export const CampaignSchema = z
  .object({
    id: idSchema,
    game: CampaignGameSchema,
    version: z.number().int().min(1),
    name: LocalizedTextSchema.meta(m('Naziv kampanje', 'Campaign name')),
    guide: CampaignGuideSchema,
    chapters: z.array(CampaignChapterSchema).min(1).max(50),
  })
  .superRefine((c, ctx) => {
    const allowed = new Set<string>(CAMPAIGN_METRICS[c.game]);
    const seen = new Set<string>();
    c.chapters.forEach((ch, ci) =>
      ch.levels.forEach((l, li) => {
        const path = ['chapters', ci, 'levels', li];
        if (seen.has(l.id)) ctx.addIssue({ code: 'custom', path: [...path, 'id'], message: `Nivo ${l.id} se ponavlja` });
        seen.add(l.id);
        for (const [gi, g] of l.goals.entries())
          if (!allowed.has(g.metric)) ctx.addIssue({ code: 'custom', path: [...path, 'goals', gi, 'metric'], message: `${g.metric} ne postoji u igri ${c.game}` });
        for (const [gi, g] of (l.win ?? []).entries())
          if (!allowed.has(g.metric)) ctx.addIssue({ code: 'custom', path: [...path, 'win', gi, 'metric'], message: `${g.metric} ne postoji u igri ${c.game}` });
        const peaksLike = c.game === 'peaks' || c.game === 'mahjong';
        if (peaksLike && !l.layoutId) ctx.addIssue({ code: 'custom', path: [...path, 'layoutId'], message: 'Peaks/Mahjong nivo treba raspored' });
        if ((c.game === 'freecell' || c.game === 'spider') && !l.seed) ctx.addIssue({ code: 'custom', path: [...path, 'seed'], message: 'FreeCell/Spider nivo treba seed' });
      }),
    );
  });
export type Campaign = z.infer<typeof CampaignSchema>;
export type CampaignInput = z.input<typeof CampaignSchema>;

// ─────────────────────────── pravila nivoa ───────────────────────────

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Duboko spajanje: objekti se spajaju, sve ostalo (i nizovi) se zamijeni. Rezultat treba provjeriti šemom igre. */
export function mergeRules<T>(base: T, patch: Record<string, unknown> | undefined): T {
  if (!patch) return base;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch)) out[k] = isPlain(v) && isPlain(out[k]) ? mergeRules(out[k], v) : v;
  return out as T;
}

// ─────────────────────────── ciljevi i zvjezdice ───────────────────────────

/** Činjenice partije za ciljeve: brojevi iz rezultata enginea (da/ne → 1/0), samo dozvoljena polja igre. */
export function campaignFacts(game: CampaignGame, result: object): Record<string, number> {
  if (game === 'ludo') return ludoFacts(result);
  if (game === 'five') return fiveFacts(result);
  if (game === 'tictac') return tictacFacts(result);
  const r = { ...(result as Record<string, unknown>) };
  if (typeof r.tilesTotal === 'number' && typeof r.tilesCleared === 'number') r.tilesLeft = r.tilesTotal - r.tilesCleared;
  const out: Record<string, number> = {};
  for (const k of CAMPAIGN_METRICS[game]) {
    const v = r[k];
    if (typeof v === 'number') out[k] = v;
    else if (typeof v === 'boolean') out[k] = v ? 1 : 0;
  }
  // blokovi: vrijeme na satu i broj komada vrijede samo kad je cilj ispunjen (redovi ili sve prepreke);
  // inače bi eksplozija bombe ili rano punjenje table dalo zvjezdice za "brzo" i "malo komada"
  if (game === 'blocks' && !out.targetReached && !out.cleared) {
    delete out.timeLeftMs;
    delete out.pieces;
  }
  // Slagalica: "malo komada" vrijedi samo uz ispunjen cilj (izgubljena partija bi inače dala zvjezdicu)
  if ((game === 'blockfit' || game === 'hexa') && !out.targetReached) delete out.placed;
  return out;
}

/** Ne ljuti se (staza): igrač je mjesto 0. "Malo bacanja" i "bez pojedene figure" vrijede samo uz pobjedu. */
function ludoFacts(result: object): Record<string, number> {
  const r = result as { places?: number[]; home?: number[]; stats?: { captured: number; captures: number; rolls: number; crystals?: number }[] };
  const me = r.stats?.[0];
  if (!r.places || !me) return {};
  const won = r.places[0] === 1 ? 1 : 0;
  const out: Record<string, number> = { won, place: r.places[0]!, captures: me.captures, crystals: me.crystals ?? 0, home: r.home?.[0] ?? 0 };
  if (won) {
    out.captured = me.captured;
    out.rolls = me.rolls;
  }
  return out;
}

/** Pet u nizu: igrač je mjesto 0. "Malo poteza" vrijedi samo uz pobjedu. */
function fiveFacts(result: object): Record<string, number> {
  const r = result as { places?: number[]; draw?: boolean; moves?: number[]; stars?: number[]; longest?: number[] };
  if (!r.places) return {};
  const won = r.places[0] === 1 && !r.draw ? 1 : 0;
  const out: Record<string, number> = { won, place: r.places[0]!, draw: r.draw ? 1 : 0, starsTaken: r.stars?.[0] ?? 0, longest: r.longest?.[0] ?? 0 };
  if (won) out.moves = r.moves?.[0] ?? 0;
  return out;
}

/** Iks-oks: igrač je mjesto 0. "Malo poteza" vrijedi samo uz pobjedu. */
function tictacFacts(result: object): Record<string, number> {
  const r = result as { places?: number[]; draw?: boolean; moves?: number[]; boards?: number[]; covers?: number[] };
  if (!r.places) return {};
  const won = r.places[0] === 1 && !r.draw ? 1 : 0;
  const out: Record<string, number> = { won, draw: r.draw ? 1 : 0, lost: !won && !r.draw ? 1 : 0, boards: r.boards?.[0] ?? 0, covers: r.covers?.[0] ?? 0 };
  if (won) out.moves = r.moves?.[0] ?? 0;
  return out;
}

export const goalMet = (g: CampaignGoal, facts: Record<string, number>) => {
  const v = facts[g.metric];
  if (v === undefined) return false;
  return g.op === 'lte' ? v <= g.value : g.op === 'eq' ? v === g.value : v >= g.value;
};

/** Zadani uslov pobjede po igri (kad nivo nema `win`). */
export const DEFAULT_WIN: Record<CampaignGame, CampaignGoal[]> = {
  peaks: [{ metric: 'cleared', op: 'gte', value: 1 }],
  mahjong: [{ metric: 'cleared', op: 'gte', value: 1 }],
  freecell: [{ metric: 'solved', op: 'gte', value: 1 }],
  spider: [{ metric: 'solved', op: 'gte', value: 1 }],
  kockice: [{ metric: 'targetReached', op: 'gte', value: 1 }],
  spinyamb: [{ metric: 'goalsReached', op: 'gte', value: 1 }],
  blocks: [{ metric: 'targetReached', op: 'gte', value: 1 }],
  blockfit: [{ metric: 'targetReached', op: 'gte', value: 1 }],
  ludo: [{ metric: 'won', op: 'gte', value: 1 }],
  hexa: [{ metric: 'targetReached', op: 'gte', value: 1 }],
  five: [{ metric: 'won', op: 'gte', value: 1 }],
  tictac: [{ metric: 'won', op: 'gte', value: 1 }],
};

/** Uslov pobjede nivoa (svoj ili zadani za igru). */
export const campaignWin = (game: CampaignGame, level: Pick<CampaignLevel, 'win'>): CampaignGoal[] => level.win ?? DEFAULT_WIN[game];

/** Pobjeda: svi uslovi pobjede ispunjeni. Samo pobjeda otvara sljedeći nivo. */
export const campaignWon = (game: CampaignGame, level: Pick<CampaignLevel, 'win'>, facts: Record<string, number>) => campaignWin(game, level).every((g) => goalMet(g, facts));

/** 0–3: svaki ispunjen cilj daje jednu zvjezdicu, i kad partija nije pobijeđena. */
export function campaignStars(level: Pick<CampaignLevel, 'goals'>, facts: Record<string, number>): 0 | 1 | 2 | 3 {
  return Math.min(3, level.goals.filter((g) => goalMet(g, facts)).length) as 0 | 1 | 2 | 3;
}

/** Ispunjeni ciljevi za zvjezdice kao bitovi (1 = prvi, 2 = drugi, 4 = treći); aplikacija ih označi ✓. */
export function campaignGoalsMask(level: Pick<CampaignLevel, 'goals'>, facts: Record<string, number>): number {
  return level.goals.reduce((m, g, i) => (i < 3 && goalMet(g, facts) ? m | (1 << i) : m), 0);
}

/**
 * Obrnut cilj (crveno u aplikaciji): traži ono što je inače loše, npr. ostavi karte na stolu,
 * napravi pogrešne dodire, najviše N bodova, ne očisti sto.
 */
export function goalTwist(g: CampaignGoal): boolean {
  if (LOWER_BETTER.has(g.metric)) return g.op !== 'lte' && g.value > 0;
  if (YES_NO_METRICS.has(g.metric)) return g.op === 'lte' || (g.op === 'eq' && g.value < 1);
  return g.op === 'lte' || g.op === 'eq';
}

// ─────────────────────────── tekst ciljeva (aplikacija i dashboard) ───────────────────────────

type GoalLang = 'bs' | 'en';

/** bs množina: 1 cilj, 2–4 cilja, 5+ ciljeva (11–14 = ciljeva). */
export function plural(n: number, one: string, few: string, many: string): string {
  const d = n % 10;
  const dd = n % 100;
  if (d === 1 && dd !== 11) return one;
  if (d >= 2 && d <= 4 && (dd < 12 || dd > 14)) return few;
  return many;
}

const clock = (ms: number) => {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** "najmanje / najviše / tačno" ispred broja */
function amount(g: CampaignGoal, bs: boolean): string {
  if (g.op === 'eq') return bs ? 'tačno' : 'exactly';
  if (g.op === 'lte') return bs ? 'najviše' : 'at most';
  return bs ? 'bar' : 'at least';
}

/** Tekst cilja za ekran rezultata i mapu ("Najviše 90 poteza"). Mahjong: pločice umjesto karata. */
export function goalText(g: CampaignGoal, lang: GoalLang, fmt: (n: number) => string = String, game?: CampaignGame): string {
  const bs = lang === 'bs';
  const v = g.value;
  const atLeast = g.op === 'gte';
  const no = YES_NO_METRICS.has(g.metric) && (g.op === 'lte' || (g.op === 'eq' && v < 1));
  const mj = game === 'mahjong';
  const bl = game === 'blocks';
  const bf = game === 'blockfit';
  const hx = game === 'hexa';
  const fv = game === 'five';
  const tt = game === 'tictac';
  const cards = (n: number) => (bs ? (mj ? plural(n, 'pločicu', 'pločice', 'pločica') : plural(n, 'kartu', 'karte', 'karata')) : mj ? (n === 1 ? 'tile' : 'tiles') : n === 1 ? 'card' : 'cards');
  switch (g.metric) {
    case 'cleared':
      if (bl) return no ? (bs ? 'Ne uklanjaj sve prepreke' : 'Do not remove every obstacle') : bs ? 'Ukloni sve prepreke' : 'Remove every obstacle';
      if (no) return bs ? 'Ne čisti sto do kraja' : 'Do not clear the table';
      return bs ? 'Očisti sto' : 'Clear the table';
    case 'solved':
      if (no) return bs ? 'Ne rješavaj partiju' : 'Do not solve the deal';
      return bs ? 'Riješi partiju' : 'Solve the deal';
    case 'targetReached':
      if (bl) return no ? (bs ? 'Ne dostigni cilj redova' : 'Do not reach the line target') : bs ? 'Obriši zadane redove' : 'Clear the target lines';
      if (bf || hx) return no ? (bs ? 'Ne ispuni zadatak nivoa' : 'Do not complete the level task') : bs ? 'Ispuni zadatak nivoa' : 'Complete the level task';
      if (no) return bs ? 'Ne dostigni cilj' : 'Do not reach the target';
      return bs ? 'Dostigni cilj' : 'Reach the target';
    case 'tilesLeft':
      if (g.op === 'lte' && v <= 0) return bs ? 'Očisti sto' : 'Clear the table';
      // "najviše N" = skini sve osim njih (nije obrnut cilj): "Završi sa najviše 8 karata na stolu"
      if (g.op === 'lte')
        return bs
          ? `Završi sa najviše ${v} ${mj ? plural(v, 'pločicom', 'pločice', 'pločica') : plural(v, 'kartom', 'karte', 'karata')} na stolu`
          : `Finish with at most ${v} ${cards(v)} on the table`;
      return bs ? `Ostavi ${amount(g, bs)} ${v} ${cards(v)} na stolu` : `Leave ${amount(g, bs)} ${v} ${cards(v)} on the table`;
    case 'tilesCleared':
      return bs ? `Skini ${amount(g, bs)} ${v} ${cards(v)}` : `Clear ${amount(g, bs)} ${v} ${cards(v)}`;
    case 'deckLeft':
      return bs ? `Završi sa ${amount(g, bs)} ${v} ${plural(v, 'kartom', 'karte', 'karata')} u špilu` : `Finish with ${amount(g, bs)} ${v} card${v === 1 ? '' : 's'} in the deck`;
    case 'wrongTaps':
      if (g.op === 'lte' && v <= 0) return bs ? 'Bez pogrešnog dodira' : 'No wrong taps';
      return bs ? `Napravi ${amount(g, bs)} ${v} ${plural(v, 'pogrešan dodir', 'pogrešna dodira', 'pogrešnih dodira')}` : `Make ${amount(g, bs)} ${v} wrong tap${v === 1 ? '' : 's'}`;
    case 'hotDice':
      return bs ? `Iskoristi sve kocke ${amount(g, bs)} ${v} ${plural(v, 'put', 'puta', 'puta')}` : `Use all dice ${amount(g, bs)} ${v} time${v === 1 ? '' : 's'}`;
    case 'maxCombo':
      if (hx) return bs ? `Niz od ${amount(g, bs)} ${v} ${plural(v, 'čišćenja', 'čišćenja', 'čišćenja')} saća zaredom` : `Clear the comb ${amount(g, bs)} ${v} times in a row`;
      if (bl || bf) return bs ? `Niz od ${amount(g, bs)} ${v} ${plural(v, bf ? 'čišćenja' : 'brisanja', bf ? 'čišćenja' : 'brisanja', bf ? 'čišćenja' : 'brisanja')} zaredom` : `Clear ${amount(g, bs)} ${v} times in a row`;
      return bs ? `Niz od ${amount(g, bs)} ${v} karata u kuću` : `Run of ${amount(g, bs)} ${v} cards home`;
    case 'score':
    case 'totalScore':
      return atLeast ? (bs ? `Najmanje ${fmt(v)} bodova` : `At least ${fmt(v)} points`) : bs ? `Najviše ${fmt(v)} bodova` : `At most ${fmt(v)} points`;
    case 'timeLeftMs':
      return bs ? `Završi sa bar ${clock(v)} na satu` : `Finish with ${clock(v)} left`;
    case 'moves':
      if (tt) return atLeast ? (bs ? `Pobijedi tek poslije ${v} poteza` : `Win only after ${v} moves`) : bs ? `Pobijedi u najviše ${v} ${plural(v, 'potezu', 'poteza', 'poteza')}` : `Win in at most ${v} move${v === 1 ? '' : 's'}`;
      if (fv) return atLeast ? (bs ? `Pobijedi tek poslije ${v} kamenčića` : `Win only after ${v} stones`) : bs ? `Pobijedi sa najviše ${v} ${plural(v, 'kamenčićem', 'kamenčića', 'kamenčića')}` : `Win with at most ${v} stone${v === 1 ? '' : 's'}`;
      return atLeast ? (bs ? `Bar ${v} poteza` : `At least ${v} moves`) : bs ? `Najviše ${v} poteza` : `At most ${v} moves`;
    case 'undosUsed':
      if (g.op !== 'lte') return bs ? `Vrati potez ${amount(g, bs)} ${v} ${plural(v, 'put', 'puta', 'puta')}` : `Undo ${amount(g, bs)} ${v} time${v === 1 ? '' : 's'}`;
      if (v <= 0) return bs ? 'Bez vraćanja poteza' : 'No undo';
      return bs ? `Najviše ${v} ${plural(v, 'vraćanje', 'vraćanja', 'vraćanja')}` : `At most ${v} undo${v === 1 ? '' : 's'}`;
    case 'maxStreak':
      return mj ? (bs ? `Niz od bar ${v} parova` : `Streak of ${v}+ pairs`) : bs ? `Niz od bar ${v} karata` : `Streak of ${v}+ cards`;
    case 'homeCards':
      return bs ? `Bar ${v} karata u kućama` : `At least ${v} cards home`;
    case 'runs':
      return bs ? `Složi ${v} ${plural(v, 'niz', 'niza', 'nizova')}` : `Complete ${v} run${v === 1 ? '' : 's'}`;
    case 'turnsPlayed':
      return bs ? `U najviše ${v} poteza` : `Within ${v} turns`;
    case 'busts':
      if (g.op !== 'lte') return bs ? `Padni ${amount(g, bs)} ${v} ${plural(v, 'put', 'puta', 'puta')}` : `Bust ${amount(g, bs)} ${v} time${v === 1 ? '' : 's'}`;
      if (v <= 0) return bs ? 'Bez pada' : 'No busts';
      return bs ? `Najviše ${v} ${plural(v, 'pad', 'pada', 'padova')}` : `At most ${v} bust${v === 1 ? '' : 's'}`;
    case 'total':
      return bs ? `Ukupno bar ${fmt(v)}` : `Total of ${fmt(v)}+`;
    case 'bestTurn':
      return bs ? `Potez od bar ${fmt(v)} bodova` : `A turn worth ${fmt(v)}+`;
    case 'lines':
      if (hx) return bs ? `Očisti ${amount(g, bs)} ${v} ${plural(v, 'red', 'reda', 'redova')} saća` : `Clear ${amount(g, bs)} ${v} honeycomb line${v === 1 ? '' : 's'}`;
      if (bf) return bs ? `Očisti ${amount(g, bs)} ${v} ${plural(v, 'liniju', 'linije', 'linija')}` : `Clear ${amount(g, bs)} ${v} line${v === 1 ? '' : 's'}`;
      return bs ? `Obriši ${amount(g, bs)} ${v} ${plural(v, 'red', 'reda', 'redova')}` : `Clear ${amount(g, bs)} ${v} line${v === 1 ? '' : 's'}`;
    case 'honeyCollected':
      return bs ? `Skupi ${amount(g, bs)} ${v} ${plural(v, 'kap meda', 'kapi meda', 'kapi meda')}` : `Collect ${amount(g, bs)} ${v} honey drop${v === 1 ? '' : 's'}`;
    case 'flowersLeft':
      if (g.op === 'lte' && v <= 0) return bs ? 'Pokrij sve cvijeće' : 'Cover every flower';
      return bs ? `Ostavi ${amount(g, bs)} ${v} ${plural(v, 'cvijet', 'cvijeta', 'cvjetova')}` : `Leave ${amount(g, bs)} ${v} flower${v === 1 ? '' : 's'}`;
    case 'goldCollected':
      return bs ? `Skupi ${amount(g, bs)} ${v} ${plural(v, 'zlatnu kocku', 'zlatne kocke', 'zlatnih kocki')}` : `Collect ${amount(g, bs)} ${v} gold block${v === 1 ? '' : 's'}`;
    case 'obstaclesLeft':
      if (g.op === 'lte' && v <= 0) return bs ? 'Ukloni sve prepreke' : 'Remove every obstacle';
      return bs ? `Ostavi ${amount(g, bs)} ${v} ${plural(v, 'prepreku', 'prepreke', 'prepreka')}` : `Leave ${amount(g, bs)} ${v} obstacle${v === 1 ? '' : 's'}`;
    case 'quads':
      return bs ? `Obriši četiri reda odjednom ${amount(g, bs)} ${v} ${plural(v, 'put', 'puta', 'puta')}` : `Clear four lines at once ${amount(g, bs)} ${v} time${v === 1 ? '' : 's'}`;
    case 'pieces':
      return atLeast ? (bs ? `Spusti bar ${v} komada` : `Drop at least ${v} pieces`) : bs ? `Uspij sa najviše ${v} komada` : `Do it with at most ${v} pieces`;
    case 'placed':
      return atLeast ? (bs ? `Postavi bar ${v} komada` : `Place at least ${v} pieces`) : bs ? `Uspij sa najviše ${v} komada` : `Do it with at most ${v} pieces`;
    case 'perfectClears':
      if (hx) return bs ? `Isprazni saće ${amount(g, bs)} ${v} ${plural(v, 'put', 'puta', 'puta')}` : `Empty the comb ${amount(g, bs)} ${v} time${v === 1 ? '' : 's'}`;
      return bs ? `Isprazni tablu ${amount(g, bs)} ${v} ${plural(v, 'put', 'puta', 'puta')}` : `Empty the board ${amount(g, bs)} ${v} time${v === 1 ? '' : 's'}`;
    case 'won':
      if (tt) return no ? (bs ? 'Ne pobijedi' : 'Do not win') : bs ? 'Pobijedi: tri u nizu prije bota' : 'Win: three in a row before the bot';
      if (fv) return no ? (bs ? 'Ne pobijedi' : 'Do not win') : bs ? 'Pobijedi: složi niz prije bota' : 'Win: make your line before the bot';
      return no ? (bs ? 'Pusti nekog drugog na vrh' : 'Let someone else reach the summit first') : bs ? 'Prvi dovedi sve figure na vrh' : 'Be first to bring every piece to the summit';
    case 'starsTaken':
      return bs ? `Uzmi ${amount(g, bs)} ${v} ${plural(v, 'zvijezdu', 'zvijezde', 'zvijezda')}` : `Take ${amount(g, bs)} ${v} star${v === 1 ? '' : 's'}`;
    case 'longest':
      return bs ? `Složi niz od ${amount(g, bs)} ${v} kamenčića` : `Make a line of ${amount(g, bs)} ${v} stones`;
    case 'lost':
      if (g.op === 'lte' && v <= 0) return bs ? 'Ne izgubi (neriješeno se računa)' : 'Do not lose (a draw counts)';
      return bs ? 'Izgubi partiju' : 'Lose the game';
    case 'boards':
      return bs ? `Osvoji ${amount(g, bs)} ${v} ${plural(v, 'malu tablu', 'male table', 'malih tabli')}` : `Win ${amount(g, bs)} ${v} small board${v === 1 ? '' : 's'}`;
    case 'covers':
      return bs ? `Pokrij ${amount(g, bs)} ${v} ${plural(v, 'figuru', 'figure', 'figura')}` : `Cover ${amount(g, bs)} ${v} piece${v === 1 ? '' : 's'}`;
    case 'draw':
      return no ? (bs ? 'Bez neriješenog' : 'No draw') : bs ? 'Završi neriješeno' : 'End in a draw';
    case 'place':
      if (fv) return v <= 1 ? (bs ? 'Budi prvi' : 'Finish first') : bs ? `Završi do ${v}. mjesta` : `Finish in the top ${v}`;
      if (v <= 1) return bs ? 'Budi prvi na vrhu' : 'Be first on the summit';
      return bs ? `Završi do ${v}. mjesta` : `Finish in the top ${v}`;
    case 'captured':
      if (g.op === 'lte' && v <= 0) return bs ? 'Pobijedi bez pojedene figure' : 'Win without losing a piece';
      if (g.op === 'lte') return bs ? `Pobijedi, a pojedeni najviše ${v} ${plural(v, 'put', 'puta', 'puta')}` : `Win, captured at most ${v} time${v === 1 ? '' : 's'}`;
      return bs ? `Neka ti pojedu figuru ${amount(g, bs)} ${v} ${plural(v, 'put', 'puta', 'puta')}` : `Get captured ${amount(g, bs)} ${v} time${v === 1 ? '' : 's'}`;
    case 'captures':
      return bs ? `Pojedi ${amount(g, bs)} ${v} ${plural(v, 'figuru', 'figure', 'figura')}` : `Capture ${amount(g, bs)} ${v} piece${v === 1 ? '' : 's'}`;
    case 'rolls':
      return atLeast ? (bs ? `Baci kocku bar ${v} puta` : `Roll at least ${v} times`) : bs ? `Pobijedi za najviše ${v} ${plural(v, 'bacanje', 'bacanja', 'bacanja')}` : `Win in at most ${v} roll${v === 1 ? '' : 's'}`;
    case 'crystals':
      return bs ? `Skupi ${amount(g, bs)} ${v} ${plural(v, 'kristal', 'kristala', 'kristala')}` : `Collect ${amount(g, bs)} ${v} crystal${v === 1 ? '' : 's'}`;
    case 'home':
      return bs ? `Dovedi ${amount(g, bs)} ${v} ${plural(v, 'figuru', 'figure', 'figura')} na vrh` : `Bring ${amount(g, bs)} ${v} piece${v === 1 ? '' : 's'} to the summit`;
    case 'goalsReached':
      return bs ? `Dostigni ${v} ${plural(v, 'cilj', 'cilja', 'ciljeva')} rundi` : `Reach ${v} round goal${v === 1 ? '' : 's'}`;
    default:
      return `${g.metric} ${g.op === 'eq' ? '=' : atLeast ? '≥' : '≤'} ${fmt(v)}`;
  }
}

// ─────────────────────────── napredak i otključavanje ───────────────────────────

/** Najbolji rezultat na nivou (telefon i server, isti oblik). */
export interface CampaignLevelProgress {
  levelId: string;
  levelVersion: number;
  stars: number;
  bestScore: number;
  /** nivo je bar jednom pobijeđen (od 2026-12-01; stari zapis bez polja: pređen = bar 1★) */
  won?: boolean;
  /** ispunjeni ciljevi za zvjezdice, bitovi iz svih partija ove verzije nivoa (`campaignGoalsMask`; od 2026-12-02) */
  goals?: number;
}
export type CampaignProgressMap = Readonly<Record<string, CampaignLevelProgress | undefined>>;

/** Nivo je pređen kad je bar jednom pobijeđen (može i sa 0★). Izmjena nivoa ne briše prelazak. */
export const campaignLevelPassed = (p: CampaignLevelProgress | undefined) => !!p && (p.won ?? p.stars >= 1);

export const campaignTotalStars = (c: Campaign, progress: CampaignProgressMap) =>
  c.chapters.reduce((n, ch) => n + ch.levels.reduce((k, l) => k + Math.min(3, progress[l.id]?.stars ?? 0), 0), 0);

export const campaignMaxStars = (c: Campaign) => c.chapters.reduce((n, ch) => n + ch.levels.length * 3, 0);

/**
 * Zvjezdice poglavlja (PLAN A19.3: tema poglavlja za sve ★): koliko igrač ima i koliko se najviše može
 * (nivo daje onoliko ★ koliko ima ciljeva, najviše 3).
 */
export function chapterStars(ch: Pick<CampaignChapter, 'levels'>, progress: CampaignProgressMap): { have: number; max: number } {
  let have = 0;
  let max = 0;
  for (const l of ch.levels) {
    const most = Math.min(3, l.goals.length);
    max += most;
    have += Math.min(most, progress[l.id]?.stars ?? 0);
  }
  return { have, max };
}

export const chapterComplete = (ch: CampaignChapter, progress: CampaignProgressMap) => ch.levels.every((l) => campaignLevelPassed(progress[l.id]));

/** Prvo poglavlje je otvoreno; ostala kad je prethodno pređeno i ima dovoljno zvjezdica. */
export function chapterUnlocked(c: Campaign, chapterIndex: number, progress: CampaignProgressMap): boolean {
  if (chapterIndex <= 0) return true;
  const prev = c.chapters[chapterIndex - 1];
  const ch = c.chapters[chapterIndex];
  if (!prev || !ch) return false;
  return chapterComplete(prev, progress) && campaignTotalStars(c, progress) >= ch.starsToUnlock;
}

/** Nivo je otvoren kad je poglavlje otvoreno i prethodni nivo u poglavlju pređen. */
export function campaignLevelUnlocked(c: Campaign, chapterIndex: number, levelIndex: number, progress: CampaignProgressMap): boolean {
  if (!chapterUnlocked(c, chapterIndex, progress)) return false;
  if (levelIndex <= 0) return true;
  const prev = c.chapters[chapterIndex]?.levels[levelIndex - 1];
  return !!prev && campaignLevelPassed(progress[prev.id]);
}

/** Gdje je nivo u kampanji. */
export function findCampaignLevel(c: Campaign, levelId: string): { chapter: CampaignChapter; chapterIndex: number; level: CampaignLevel; levelIndex: number } | null {
  for (const [chapterIndex, chapter] of c.chapters.entries()) {
    const levelIndex = chapter.levels.findIndex((l) => l.id === levelId);
    if (levelIndex >= 0) return { chapter, chapterIndex, level: chapter.levels[levelIndex]!, levelIndex };
  }
  return null;
}

// ─────────────────────────── Peaks i Mahjong iz rasporeda ───────────────────────────

const t = (bs: string, en: string): LocalizedText => ({ bs, en });

/** Vodiči (PLAN A8.5). */
export const CAMPAIGN_GUIDES = {
  peaks: { id: 'kazaljka', name: t('Kazaljka', 'Needle') },
  mahjong: { id: 'majstor-zad', name: t('Majstor Žad', 'Master Jade') },
  freecell: { id: 'kapetanica-bura', name: t('Kapetanica Bura', 'Captain Gale') },
  spider: { id: 'pletilja', name: t('Pletilja', 'Weaver') },
  kockice: { id: 'kocko', name: t('Kocko', 'Dicey') },
  spinyamb: { id: 'zmajko', name: t('Zmajko', 'Kitey') },
  blocks: { id: 'zidarka', name: t('Zidarka Ciglica', 'Bricky the Builder') },
  blockfit: { id: 'stolar', name: t('Drvoslav', 'Timber') },
  // planinar sa štapom i konopcem (faza 6); ime čeka Admirovu potvrdu
  ludo: { id: 'kremen', name: t('Kremen', 'Flint') },
  // pčela sa kacigom pčelara (PLAN A18.2)
  hexa: { id: 'zuja', name: t('Zuja', 'Buzzy') },
  // okrugli sjajni kamenčić sa šalom (PLAN A18.3)
  five: { id: 'kamenko', name: t('Kamenko', 'Pebble') },
  // komad krede sa naočalama i spužvom (PLAN A18.4)
  tictac: { id: 'kreda', name: t('Kreda', 'Chalky') },
} as const satisfies Record<CampaignGame, { id: string; name: LocalizedText }>;

/** Ciljevi iz starih pragova zvjezdica rasporeda (bodovi), inače očišćen sto. */
export function goalsFromLayout(layout: Pick<PeaksLayout, 'stars'>): CampaignGoal[] {
  if (!layout.stars) return [{ metric: 'cleared', op: 'gte', value: 1 }];
  return layout.stars.map((v) => ({ metric: 'score', op: 'gte' as const, value: v }));
}

/**
 * Peaks ili Mahjong kampanja iz rasporeda sa pool-om `campaign` (redom po `campaignOrder`), dok admin
 * ne objavi pravu kampanju. Id nivoa = id rasporeda, pa stari napredak ostaje.
 */
export function campaignFromLayouts(game: 'peaks' | 'mahjong', layouts: readonly PeaksLayout[]): Campaign | null {
  const levels = layouts
    .filter((l) => l.pools.includes('campaign') && (l.variant === 'mahjong') === (game === 'mahjong'))
    .sort((a, b) => (a.campaignOrder ?? 999) - (b.campaignOrder ?? 999) || a.id.localeCompare(b.id))
    .map((l): CampaignLevel => ({ id: l.id, version: l.version, name: l.name, layoutId: l.id, goals: goalsFromLayout(l) }));
  if (levels.length === 0) return null;
  const peaks = game === 'peaks';
  return {
    id: `${game}-layouts`,
    game,
    version: 1,
    name: peaks ? t('Vrhovi koji spavaju', 'Sleeping Peaks') : t('Hram na brdu', 'Temple on the Hill'),
    guide: CAMPAIGN_GUIDES[game],
    chapters: [
      {
        id: peaks ? 'prvi-uspon' : 'vrata-hrama',
        name: peaks ? t('Prvi uspon', 'First Climb') : t('Vrata hrama', 'Temple Gates'),
        starsToUnlock: 0,
        intro: peaks
          ? [
              { text: t('Ej, putniče! Ja sam Kazaljka. Malo zarđala, ali uvijek pokazujem gore.', 'Hey, traveller! I am Needle. A bit rusty, but I always point up.') },
              { text: t('Planine su zaspale pod snijegom. Svaki očišćen sto pali vatru na jednom vrhu.', 'The mountains fell asleep under the snow. Every cleared table lights a fire on one peak.') },
            ]
          : [
              { text: t('Dobro došao. Ja sam Majstor Žad, čuvar ovog hrama.', 'Welcome. I am Master Jade, keeper of this temple.') },
              { text: t('Sjećanja hrama su zaključana u pločicama. Svaki par oslobodi jedno. Polako se daleko stiže.', 'The temple’s memories are sealed in the tiles. Every pair frees one. Slowly, one goes far.') },
            ],
        levels,
        reward: { coins: 200, xp: 100, hints: 3 },
      },
    ],
  };
}
