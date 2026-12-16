/**
 * Kampanja Pet u nizu, Turnir kamenčića (PLAN A18.3, 2026-12-16). Bez sporednih efekata, da je generator
 * (`gen-campaign.ts`) može uvesti. Prvo poglavlje (Klupa u parku) je ugrađeno (`FIVE_STARTER_CAMPAIGN`),
 * ostala uvode po jednu novinu: kamenje, pijesak, troje za stolom (četiri u nizu), zatečena partija
 * (početni kamenčići), četvorica za stolom, pa finale. Nivoi 1–5 poglavlja imaju samo novo, 6–10 miješaju.
 * Zadnji nivo od drugog poglavlja je boss: bot svaki n-ti potez igra dva kamenčića (`FIVE_BOSS`, `withBoss`).
 *
 * Ciljeve za zvjezdice predloži bot (`suggestFiveGoals`): "igrač" je srednji bot na mjestu 0.
 */
import { suggestFiveGoals as suggestFiveBotGoals } from '@peakspin/bots';
import { createRng } from '@peakspin/rng';
import { FiveRulesSchema, FIVE_DEFAULT_RULES, fiveLevelRules, mergeRules, type CampaignChapter, type CampaignGoal, type CampaignLevel, type LocalizedText, type StoryScene } from '@peakspin/rules-schema';

const t = (bs: string, en: string): LocalizedText => ({ bs, en });
const say = (bs: string, en: string): StoryScene[number] => ({ text: t(bs, en) });
const show = (what: NonNullable<StoryScene[number]['show']>, bs: string, en: string): StoryScene[number] => ({ text: t(bs, en), show: what });

type Level = 'easy' | 'medium' | 'hard';
type XY = { x: number; y: number };
/** šta nivo ima: broj kamenja, zvijezda, polja pijeska, početna pozicija, botovi */
interface Spec {
  bots?: number;
  level: Level;
  rocks?: number;
  stars?: number;
  sand?: number;
  /** zatečena partija: koliko kamenčića svako mjesto ima na početku */
  preset?: number;
  start?: number;
}

/**
 * Raspored prepreka iz id-a nivoa (stabilno): polja su u krugu oko sredine (do 4 polja), sredina ostaje slobodna,
 * nijedno polje se ne ponavlja. Kamenje dolazi u kratkim zidovima (2–3 zaredom), da zatvara puteve.
 */
export function fiveObstacles(id: string, sp: Spec): { stones: XY[]; stars: XY[]; sand: (XY & { until: number })[]; preset: (XY & { seat: number })[] } {
  const rng = createRng('five-campaign', id);
  const used = new Set<string>(['0,0']);
  const key = (p: XY) => `${p.x},${p.y}`;
  const R = sp.start && sp.start >= 11 ? 5 : 4;
  const free = (p: XY) => Math.abs(p.x) <= R && Math.abs(p.y) <= R && !used.has(key(p));
  const any = (minR = 1): XY => {
    for (let k = 0; k < 400; k++) {
      const p = { x: rng.int(-R, R), y: rng.int(-R, R) };
      if (Math.max(Math.abs(p.x), Math.abs(p.y)) >= minR && free(p)) return p;
    }
    return { x: R, y: -R };
  };
  const take = (p: XY) => {
    used.add(key(p));
    return p;
  };
  const stones: XY[] = [];
  const dirs = [
    [1, 0],
    [0, 1],
    [1, 1],
    [1, -1],
  ] as const;
  while (stones.length < (sp.rocks ?? 0)) {
    const a = any(1);
    const [dx, dy] = rng.pick([...dirs]);
    const len = Math.min((sp.rocks ?? 0) - stones.length, rng.int(1, 3));
    for (let k = 0; k < len; k++) {
      const p = { x: a.x + dx * k, y: a.y + dy * k };
      if (!free(p)) break;
      stones.push(take(p));
    }
  }
  const stars = Array.from({ length: sp.stars ?? 0 }, () => take(any(2)));
  // pijesak: otvara se postepeno (od 3. do ~14. kamenčića na tabli), blizu sredine, gdje se igra
  const sand = Array.from({ length: sp.sand ?? 0 }, (_, i) => ({ ...take(any(1)), until: 3 + Math.round((i * 11) / Math.max(1, (sp.sand ?? 1) - 1)) + rng.int(0, 2) }));
  // zatečena partija: igrač ima kratak niz (2–3), protivnici svoje kamenčiće oko njega
  const preset: (XY & { seat: number })[] = [];
  if (sp.preset) {
    const seats = (sp.bots ?? 1) + 1;
    const [dx, dy] = rng.pick([...dirs]);
    const run = Math.min(3, sp.preset);
    const base = { x: rng.int(-1, 0), y: rng.int(-1, 0) };
    for (let k = 0; k < run; k++) {
      const p = { x: base.x + dx * k, y: base.y + dy * k };
      if (free(p)) preset.push({ ...take(p), seat: 0 });
    }
    for (let s = 1; s < seats; s++) for (let k = 0; k < sp.preset; k++) preset.push({ ...take(any(1)), seat: s });
    for (let k = run; k < sp.preset; k++) preset.push({ ...take(any(1)), seat: 0 });
  }
  return { stones, stars, sand, preset };
}

const lv = (ch: string, i: number, name: LocalizedText, sp: Spec): CampaignLevel => {
  const id = `fv-${ch}-${i}`;
  const o = fiveObstacles(id, sp);
  return { id, version: 1, name, rules: fiveLevelRules({ bots: sp.bots ?? 1, level: sp.level, start: sp.start, ...o }), goals: [] };
};

const chapter = (id: string, name: LocalizedText, levels: CampaignLevel[], intro: StoryScene, outro: StoryScene, reward: CampaignChapter['reward']): CampaignChapter => ({ id, name, starsToUnlock: 0, intro, outro, levels, reward });
const first = (levels: CampaignLevel[], i: number, line: StoryScene[number]): CampaignLevel[] => levels.map((l, k) => (k === i ? { ...l, story: [line] } : l));
const MIX = say('Sad sve što si naučio, na jednoj tabli. Prije svakog poteza pogledaj i šta bot sprema.', 'Now everything you’ve learned, on one board. Before every move, look at what the bot is planning too.');
const names = (bs: string, en: string) => Array.from({ length: 10 }, (_, i) => t(`${bs} ${i + 1}`, `${en} ${i + 1}`));
const mk = (ch: string, label: [string, string], specs: Spec[]) => {
  const n = names(...label);
  return specs.map((sp, i) => lv(ch, i + 1, n[i]!, sp));
};

// 2. Kamenjar: kamenje zatvara polja (niz kroz kamen ne ide)
const kamenjar = chapter(
  'kamenjar',
  t('Kamenjar', 'The Rocky Yard'),
  first(
    mk('kamenjar', ['Stijena', 'Boulder'], [
      { level: 'easy', rocks: 3 },
      { level: 'easy', rocks: 5 },
      { level: 'easy', rocks: 6 },
      { level: 'medium', rocks: 5 },
      { level: 'medium', rocks: 7 },
      { level: 'medium', rocks: 6, stars: 2 },
      { level: 'easy', rocks: 8, stars: 2 },
      { level: 'medium', rocks: 8, stars: 1 },
      { level: 'medium', rocks: 9, stars: 2 },
      { level: 'medium', rocks: 10, stars: 2 },
    ]),
    5,
    MIX,
  ),
  [
    show('fvRock', 'Kamenjar! Sivo kamenje leži na tabli i tu niko ne može staviti kamenčić.', 'The rocky yard! Grey boulders lie on the board and nobody can place a stone there.'),
    say('Niz kroz kamen ne ide. Iskoristi stijene da zatvoriš put botu, a pazi da ne zatvore i tebe.', 'A line can’t pass through a boulder. Use the rocks to block the bot, and make sure they don’t block you.'),
  ],
  [say('Kamenje te ne plaši! Sljedeće: plaža, gdje je pijesak još mokar.', 'Boulders don’t scare you! Next: the beach, where the sand is still wet.')],
  { coins: 200, xp: 100, hints: 2 },
);

// 3. Plaža: pijesak (polje se otvara tek od zadanog poteza)
const plaza = chapter(
  'plaza',
  t('Plaža', 'The Beach'),
  first(
    mk('plaza', ['Talas', 'Wave'], [
      { level: 'medium', sand: 3 },
      { level: 'medium', sand: 4 },
      { level: 'medium', sand: 5 },
      { level: 'medium', sand: 5, stars: 1 },
      { level: 'medium', sand: 6, stars: 2 },
      { level: 'medium', sand: 4, rocks: 4 },
      { level: 'medium', sand: 5, rocks: 5, stars: 1 },
      { level: 'medium', sand: 6, rocks: 4, stars: 2 },
      { level: 'medium', sand: 6, rocks: 6, stars: 2 },
      { level: 'medium', sand: 7, rocks: 6, stars: 2 },
    ]),
    5,
    MIX,
  ),
  [
    show('fvSand', 'Plaža! Na mokrom pijesku se ne može stati. Broj na polju kaže od kojeg kamenčića na tabli se osuši.', 'The beach! You can’t stand on wet sand. The number on the field says from which stone on the board it dries.'),
    say('Kad se pijesak osuši, polje je kao svako drugo. Planiraj niz koji će tek tada proći!', 'Once the sand dries, the field is like any other. Plan a line that only works then!'),
  ],
  [say('Talasi su prošli! Za sljedećim stolom igraju trojica.', 'The waves have passed! At the next table, three play together.')],
  { coins: 220, xp: 110, hints: 2 },
);

// 4. Troje za stolom: tri igrača, pobjeđuje četiri u nizu
const troje = chapter(
  'troje-za-stolom',
  t('Troje za stolom', 'Three at the Table'),
  first(
    mk('troje', ['Trojka', 'Trio'], [
      { bots: 2, level: 'easy' },
      { bots: 2, level: 'easy', stars: 1 },
      { bots: 2, level: 'easy', rocks: 3 },
      { bots: 2, level: 'medium' },
      { bots: 2, level: 'medium', stars: 2 },
      { bots: 2, level: 'easy', rocks: 4, sand: 3 },
      { bots: 2, level: 'medium', rocks: 4, stars: 1 },
      { bots: 2, level: 'medium', sand: 4, stars: 2 },
      { bots: 2, level: 'medium', rocks: 5, sand: 3, stars: 1 },
      { bots: 2, level: 'medium', rocks: 6, sand: 4, stars: 2 },
    ]),
    5,
    MIX,
  ),
  [
    show('fvFour', 'Za ovim stolom igraju trojica! Kad je igrača više, dovoljno je četiri u nizu.', 'Three play at this table! With more players, four in a row is enough.'),
    say('Dva bota znače dvije prijetnje. Ponekad je bolje zatvoriti jednog nego graditi svoj niz.', 'Two bots mean two threats. Sometimes blocking one is better than building your own line.'),
  ],
  [say('Pobijedio si dvojicu odjednom! Sljedeće: partije koje su već počele bez tebe.', 'You beat two at once! Next: games that started without you.')],
  { coins: 240, xp: 120, hints: 2 },
);

// 5. Zatečena partija: tabla već ima kamenčiće (tvoje i botove), nastavi odatle
const zatecena = chapter(
  'zatecena-partija',
  t('Zatečena partija', 'A Game Already Going'),
  first(
    mk('zatecena', ['Nastavak', 'Resume'], [
      { level: 'medium', preset: 2 },
      { level: 'medium', preset: 3 },
      { level: 'medium', preset: 3, stars: 1 },
      { level: 'medium', preset: 4 },
      { level: 'hard', preset: 3 },
      { level: 'medium', preset: 3, rocks: 4 },
      { level: 'medium', preset: 4, sand: 3, stars: 1 },
      { bots: 2, level: 'medium', preset: 2 },
      { level: 'hard', preset: 4, rocks: 4 },
      { level: 'hard', preset: 4, rocks: 5, stars: 2 },
    ]),
    5,
    MIX,
  ),
  [
    show('fvLine', 'Ovdje su partije već počele: na tabli su tvoji kamenčići i botovi. Ti nastavljaš!', 'These games have already started: your stones and the bot’s are on the board. You carry on!'),
    say('Prvo pogledaj šta već imaš. Možda je pobjeda bliže nego što misliš.', 'First look at what you already have. The win may be closer than you think.'),
  ],
  [say('Sjajno nastavljaš tuđe partije! Sljedeći sto je najveći: četvorica.', 'You pick up games beautifully! The next table is the biggest: four players.')],
  { coins: 260, xp: 130, hints: 2 },
);

// 6. Velika tabla: četiri igrača, veća tabla na početku
const velika = chapter(
  'velika-tabla',
  t('Velika tabla', 'The Big Board'),
  first(
    mk('velika', ['Četvorka', 'Foursome'], [
      { bots: 3, level: 'easy', start: 11 },
      { bots: 3, level: 'easy', start: 11, stars: 2 },
      { bots: 3, level: 'easy', start: 11, rocks: 5 },
      { bots: 3, level: 'medium', start: 11 },
      { bots: 3, level: 'medium', start: 11, stars: 2 },
      { bots: 3, level: 'easy', start: 11, rocks: 6, sand: 4 },
      { bots: 3, level: 'medium', start: 11, rocks: 5, stars: 2 },
      { bots: 3, level: 'medium', start: 11, sand: 5, stars: 2 },
      { bots: 3, level: 'medium', start: 11, rocks: 7, sand: 4, stars: 1 },
      { bots: 3, level: 'medium', start: 11, rocks: 8, sand: 5, stars: 2 },
    ]),
    5,
    MIX,
  ),
  [
    show('fvGrow', 'Velika tabla za četvoricu! Tabla je veća od početka i raste kad se igra uz rub.', 'A big board for four! It starts larger and grows when you play near the edge.'),
    say('Tri bota, tri boje. Prati sve, a niz od četiri gradi tamo gdje te niko ne gleda.', 'Three bots, three colours. Watch them all, and build your four where nobody is looking.'),
  ],
  [say('Pobijedio si trojicu! Ostalo je samo finale turnira.', 'You beat three of them! Only the tournament final is left.')],
  { coins: 280, xp: 140, hints: 3 },
);

// 7. Finale: težak bot, sve prepreke
const finale = chapter(
  'finale',
  t('Finale', 'The Final'),
  mk('finale', ['Finale', 'Final'], [
    { level: 'hard', rocks: 4 },
    { level: 'hard', sand: 4, stars: 1 },
    { level: 'hard', rocks: 5, stars: 2 },
    { bots: 2, level: 'medium', rocks: 5, sand: 3 },
    { level: 'hard', preset: 3, rocks: 4 },
    { level: 'hard', rocks: 6, sand: 4, stars: 2 },
    { bots: 2, level: 'hard', stars: 2 },
    { level: 'hard', rocks: 7, sand: 5, stars: 2 },
    { bots: 3, level: 'medium', start: 11, rocks: 6, sand: 4, stars: 2 },
    { level: 'hard', rocks: 8, sand: 5, stars: 3 },
  ]),
  [
    show('fvStar', 'Finale Turnira kamenčića! Ovdje igraju najbolji botovi, a tabla ima sve: kamenje, pijesak i zvijezde.', 'The Pebble Tournament final! The best bots play here, and the board has everything: boulders, sand and stars.'),
    say('Težak bot vidi dva poteza unaprijed. Napravi dvije prijetnje odjednom, jednu ne može zatvoriti.', 'The hard bot sees two moves ahead. Make two threats at once: it can’t block both.'),
  ],
  [say('Ti si prvak Turnira kamenčića! Ja, Kamenko, ti predajem pehar. Vidimo se za istim stolom!', 'You are the Pebble Tournament champion! I, Pebble, hand you the trophy. See you at the same table!')],
  { coins: 400, xp: 200, hints: 3 },
);

/** Poglavlja 2–7 (prvo je ugrađeno u `FIVE_STARTER_CAMPAIGN`). */
export function fiveChapters(): CampaignChapter[] {
  return [kamenjar, plaza, troje, zatecena, velika, finale];
}

/** Boss nivo (zadnji u poglavlju od drugog): bot svaki 4. potez igra dva kamenčića zaredom. */
export const FIVE_BOSS = { boss: { doubleEvery: 4 } };

/** Ciljevi nivoa (★) iz bota (`suggestFiveGoals` u `@peakspin/bots`, isto u dashboardu). */
export function suggestFiveGoals(levelRules: Record<string, unknown>, runs: number, seed: string): { goals: CampaignGoal[]; summary: string[] } {
  return suggestFiveBotGoals(FiveRulesSchema.parse(mergeRules(FIVE_DEFAULT_RULES, levelRules)), runs, seed);
}
