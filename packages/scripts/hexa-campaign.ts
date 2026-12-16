/**
 * Kampanja Saća "Med za košnicu" (PLAN A18.2, 2026-12-16): poglavlja po preprekama. Bez sporednih efekata, da
 * je generator (`gen-campaign.ts`) može uvesti. Ciljeve za zvjezdice predloži bot (`suggestHexaGoals`), a zadnji
 * nivo poglavlja od drugog postane boss (osa ostavlja kamenje).
 *
 * Početna tabla (`start.rows`, red po red odozgo, red ima onoliko znakova koliko polja): `.` prazno,
 * `1`–`7` šestougao, `#` kamen, `I` led, `H` med, `F` cvijet, `x` rupa. Nijedan red nije pun (bar dvije rupe).
 */
import { playHexaBot } from '@peakspin/bots';
import { hexGeometry } from '@peakspin/engine-hexa';
import { createRng } from '@peakspin/rng';
import { HEXA_DEFAULT_RULES, HexaRulesSchema, STARTER_CAMPAIGNS, mergeRules, withBoosters, type Campaign, type CampaignChapter, type CampaignLevel, type LocalizedText, type StoryScene } from '@peakspin/rules-schema';

const t = (bs: string, en: string): LocalizedText => ({ bs, en });
const say = (bs: string, en: string): StoryScene[number] => ({ text: t(bs, en) });
const show = (what: NonNullable<StoryScene[number]['show']>, bs: string, en: string): StoryScene[number] => ({ text: t(bs, en), show: what });

/** Oblici rupa: `corners` = šest uglova, `center` = središte, `ring` = prsten oko središta bez sredine. */
type HoleShape = 'none' | 'corners' | 'center' | 'ring' | 'spokes';

function holesOf(radius: number, shape: HoleShape): Set<number> {
  const g = hexGeometry(radius);
  const out = new Set<number>();
  g.cells.forEach(({ q, r }, i) => {
    const s = -q - r;
    const d = Math.max(Math.abs(q), Math.abs(r), Math.abs(s));
    if (shape === 'corners' && d === radius && [q, r, s].filter((v) => Math.abs(v) === radius).length === 2) out.add(i);
    if (shape === 'center' && d === 0) out.add(i);
    if (shape === 'ring' && d === 1) out.add(i);
    if (shape === 'spokes' && d >= 2 && d < radius && (q === 0 || r === 0 || s === 0)) out.add(i);
  });
  return out;
}

/**
 * Početna tabla: rupe po obliku, prvo prepreke (`put`, npr. 'HHF'), pa `fill` običnih polja (`stone` = kamen),
 * sve na nasumična polja iz id-a, a nijedan red ne dobije više od dužina − 2 zauzeta polja.
 * `low` = prepreke idu u donju polovinu table.
 */
export function hexBoard(id: string, put: string, fill: number, opts: { radius?: number; stone?: boolean; low?: boolean; holes?: HoleShape } = {}): { radius: number; rows: string[] } {
  const radius = opts.radius ?? 4;
  const g = hexGeometry(radius);
  const rng = createRng('hexa-campaign', id);
  const holes = holesOf(radius, opts.holes ?? 'none');
  const cells: string[] = g.cells.map((_, i) => (holes.has(i) ? 'x' : '.'));
  // redovi računaju samo polja koja nisu rupe
  const lines = g.lines.map((l) => l.cells.filter((i) => !holes.has(i)));
  const used = lines.map(() => 0);
  const linesOf = g.cells.map((_, i) => lines.flatMap((l, li) => (l.includes(i) ? [li] : [])));
  const order = rng.shuffle(g.cells.map((_, i) => i).filter((i) => !holes.has(i)));
  const lowFirst = opts.low ? [...order.filter((i) => g.cells[i]!.r > 0), ...order.filter((i) => g.cells[i]!.r <= 0)] : order;
  const take = (ch: string, from: number[]) => {
    for (const i of from) {
      if (cells[i] !== '.') continue;
      if (linesOf[i]!.some((li) => used[li]! >= lines[li]!.length - 2)) continue;
      cells[i] = ch;
      // cvijet je prazno polje: ne puni red
      if (ch !== 'F') for (const li of linesOf[i]!) used[li]!++;
      return;
    }
  };
  for (const ch of put) take(ch, lowFirst);
  for (let k = 0; k < fill; k++) take(opts.stone ? '#' : String(1 + rng.int(0, 6)), rng.shuffle(order));
  const rows: string[] = [];
  for (let row = 0; row < g.rows; row++) rows.push(g.cells.flatMap((c, i) => (c.r === row - radius ? [cells[i]!] : [])).join(''));
  return { radius, rows };
}

type Rules = Record<string, unknown>;
type Board = ReturnType<typeof hexBoard>;
const lv = (id: string, bs: string, en: string, rules: Rules): CampaignLevel => ({ id: `hx-${id}`, version: 1, name: t(bs, en), rules, goals: [] });
const target = (o: { lines?: number; honey?: number; flowers?: boolean; obstacles?: boolean }) => ({ score: 0, lines: o.lines ?? 0, honey: o.honey ?? 0, flowers: o.flowers ?? false, obstacles: o.obstacles ?? false });
const base = (b: Board, pieces: number) => ({ board: { radius: b.radius }, start: { rows: b.rows }, limits: { pieces } });
/** cilj: redovi */
const lines = (b: Board, n: number, pieces: number): Rules => ({ ...base(b, pieces), target: target({ lines: n }) });
/** cilj: ukloni sav med i led */
const clear = (b: Board, pieces: number): Rules => ({ ...base(b, pieces), target: target({ obstacles: true }) });
/** cilj: pokrij sve cvijeće */
const bloom = (b: Board, pieces: number, extra: { obstacles?: boolean } = {}): Rules => ({ ...base(b, pieces), target: target({ flowers: true, ...extra }) });

const chapter = (id: string, name: LocalizedText, levels: CampaignLevel[], intro: StoryScene, outro: StoryScene, reward: CampaignChapter['reward']): CampaignChapter => ({ id, name, starsToUnlock: 0, intro, outro, levels, reward });
const mixLine = (levels: CampaignLevel[], line: StoryScene[number]): CampaignLevel[] => levels.map((l, i) => (i === 0 ? { ...l, story: [line] } : l));
const MIX = say('Sad sve zajedno! Prije svakog komada pogledaj koji red je najbliži punom.', 'Now all together! Before every piece, look which line is closest to full.');

// ─────────────── poglavlja ───────────────

const kosnica = chapter(
  'kosnica',
  t('Košnica', 'The Hive'),
  [
    lv('med-1', 'Prva kap', 'First Drop', clear(hexBoard('med-1', 'HH', 3, { radius: 3, low: true }), 20)),
    lv('med-2', 'Saće', 'Honeycomb', clear(hexBoard('med-2', 'HHH', 4, { radius: 3, low: true }), 22)),
    lv('med-3', 'Ćup meda', 'Honey Pot', clear(hexBoard('med-3', 'HHHH', 6, { radius: 3 }), 24)),
    lv('med-4', 'Okvir', 'The Frame', clear(hexBoard('med-4', 'HHHH', 8), 26)),
    lv('med-5', 'Puna košnica', 'Full Hive', clear(hexBoard('med-5', 'HHHHH', 10), 28)),
    ...mixLine(
      [
        lv('med-6', 'Medni red', 'Honey Row', clear(hexBoard('med-6', 'HHHHH', 8, { stone: true }), 28)),
        lv('med-7', 'Medna kupka', 'Honey Bath', clear(hexBoard('med-7', 'HHHHHH', 8), 30)),
        lv('med-8', 'Pčelinji ples', 'Bee Dance', clear(hexBoard('med-8', 'HHHHHH', 12, { stone: true }), 32)),
        lv('med-9', 'Medna rijeka', 'Honey River', clear(hexBoard('med-9', 'HHHHHHH', 10), 34)),
        lv('med-10', 'Matičnjak', 'Royal Jelly', clear(hexBoard('med-10', 'HHHHHHHH', 8), 38)),
      ],
      say('Meda je sve više, a tu je i kamen. Kamen se čisti sa redom, kao i svako polje.', 'More and more honey, and some stone too. Stone clears with its line like any cell.'),
    ),
  ],
  [
    show('hxHoney', 'Vidiš zlatne kapi? To je med! Očisti red kroz med i med je tvoj.', 'See the golden drops? That’s honey! Clear a line through honey and it’s yours.'),
    say('Skupi sav med i nivo je pređen. Što manje komada potrošiš, to bolje.', 'Collect all the honey and the level is won. The fewer pieces you use, the better.'),
  ],
  [say('Ćupovi su puni! Ali cvijeće u vrtu čeka da ga obiđemo.', 'The pots are full! But the flowers in the garden are waiting for us.')],
  { coins: 200, xp: 100, hints: 2 },
);

const vrt = chapter(
  'cvjetni-vrt',
  t('Cvjetni vrt', 'The Flower Garden'),
  [
    lv('cvijet-1', 'Pupoljak', 'Bud', bloom(hexBoard('cvijet-1', 'FF', 3, { radius: 3, low: true }), 14)),
    lv('cvijet-2', 'Tratinčica', 'Daisy', bloom(hexBoard('cvijet-2', 'FFF', 4, { radius: 3 }), 16)),
    lv('cvijet-3', 'Ruža', 'Rose', bloom(hexBoard('cvijet-3', 'FFFF', 6), 20)),
    lv('cvijet-4', 'Lala', 'Tulip', bloom(hexBoard('cvijet-4', 'FFFFF', 8), 22)),
    lv('cvijet-5', 'Buket', 'Bouquet', bloom(hexBoard('cvijet-5', 'FFFFFF', 10), 26)),
    ...mixLine(
      [
        lv('cvijet-6', 'Medno cvijeće', 'Honey Blossom', bloom(hexBoard('cvijet-6', 'FFFFHH', 8), 28, { obstacles: true })),
        lv('cvijet-7', 'Leptir', 'Butterfly', bloom(hexBoard('cvijet-7', 'FFFFFHH', 8, { stone: true }), 30, { obstacles: true })),
        lv('cvijet-8', 'Vijenac', 'Garland', bloom(hexBoard('cvijet-8', 'FFFFFFHHH', 8), 32, { obstacles: true })),
        lv('cvijet-9', 'Cvjetna livada', 'Flower Field', bloom(hexBoard('cvijet-9', 'FFFFFFFHH', 10), 34, { obstacles: true })),
        lv('cvijet-10', 'Kraljica vrta', 'Garden Queen', bloom(hexBoard('cvijet-10', 'FFFFFFFFHHH', 8), 38, { obstacles: true })),
      ],
      say('Cvijeće i med zajedno: pokrij cvijeće i skupi sav med.', 'Flowers and honey together: cover the flowers and collect all the honey.'),
    ),
  ],
  [
    show('hxFlower', 'Cvijet je prazno polje sa nektarom. Spusti komad preko njega i pčele ga obiđu.', 'A flower is an empty cell full of nectar. Drop a piece on it and the bees visit it.'),
    say('Pokrij sve cvijeće i nivo je pređen. Cvijet daje bonus bodove.', 'Cover every flower and the level is won. A flower gives bonus points.'),
  ],
  [say('Kakav miris! Ali stiže mraz, a led ne voli pčele.', 'What a smell! But frost is coming, and ice doesn’t like bees.')],
  { coins: 230, xp: 110, hints: 3 },
);

const mraz = chapter(
  'mraz',
  t('Mraz', 'The Frost'),
  [
    lv('led-1', 'Inje', 'Rime', clear(hexBoard('led-1', 'II', 3, { radius: 3, low: true }), 20)),
    lv('led-2', 'Ledenica', 'Icicle', clear(hexBoard('led-2', 'III', 5, { radius: 3 }), 22)),
    lv('led-3', 'Smrznuto saće', 'Frozen Comb', clear(hexBoard('led-3', 'IIII', 6), 26)),
    lv('led-4', 'Ledeni cvijet', 'Ice Flower', clear(hexBoard('led-4', 'IIIII', 8), 28)),
    lv('led-5', 'Mećava', 'Blizzard', clear(hexBoard('led-5', 'IIIIII', 8), 32)),
    ...mixLine(
      [
        lv('led-6', 'Zaleđeni med', 'Frozen Honey', clear(hexBoard('led-6', 'IIIHH', 8), 30)),
        lv('led-7', 'Ledena kap', 'Ice Drop', clear(hexBoard('led-7', 'IIIIHH', 8, { stone: true }), 32)),
        lv('led-8', 'Mrazni cvijet', 'Frost Bloom', bloom(hexBoard('led-8', 'IIIIFFF', 8), 34, { obstacles: true })),
        lv('led-9', 'Ledeni prsten', 'Ice Ring', clear(hexBoard('led-9', 'IIIIIHHH', 8), 36)),
        lv('led-10', 'Zima', 'Winter', clear(hexBoard('led-10', 'IIIIIIHHH', 6, { stone: true }), 40)),
      ],
      MIX,
    ),
  ],
  [
    show('hxIce', 'Led je tvrdoglav: kad očistiš red kroz njega, led samo napukne i ostane.', 'Ice is stubborn: when you clear a line through it, it only cracks and stays.'),
    say('Očisti red kroz napukao led još jednom i nestane. Ukloni sav led i nivo je pređen.', 'Clear a line through the cracked ice once more and it’s gone. Remove all the ice and the level is won.'),
  ],
  [say('Proljeće je stiglo! Ali put do novih livada vodi kroz kamenjar.', 'Spring is here! But the way to new meadows goes through the rocky field.')],
  { coins: 260, xp: 120, hints: 3 },
);

const kamenjar = chapter(
  'kamenjar',
  t('Kamenjar', 'The Rocky Field'),
  [
    lv('kamen-1', 'Oblutak', 'Pebble', lines(hexBoard('kamen-1', '', 6, { stone: true, holes: 'corners' }), 4, 16)),
    lv('kamen-2', 'Rupa u sredini', 'Hole in the Middle', lines(hexBoard('kamen-2', '', 8, { stone: true, holes: 'center' }), 5, 18)),
    lv('kamen-3', 'Prsten', 'The Ring', lines(hexBoard('kamen-3', '', 8, { holes: 'ring' }), 6, 20)),
    lv('kamen-4', 'Žbice', 'Spokes', lines(hexBoard('kamen-4', '', 10, { stone: true, holes: 'spokes' }), 6, 22)),
    lv('kamen-5', 'Gromada', 'Boulder', lines(hexBoard('kamen-5', '', 14, { stone: true, holes: 'corners' }), 8, 24)),
    ...mixLine(
      [
        lv('kamen-6', 'Med u kamenu', 'Honey in Stone', clear(hexBoard('kamen-6', 'HHHI', 8, { stone: true, holes: 'corners' }), 30)),
        lv('kamen-7', 'Kameni vrt', 'Stone Garden', bloom(hexBoard('kamen-7', 'FFFFF', 10, { stone: true, holes: 'ring' }), 30)),
        lv('kamen-8', 'Pećina', 'The Cave', clear(hexBoard('kamen-8', 'IIIHH', 8, { holes: 'center' }), 32)),
        lv('kamen-9', 'Kamena staza', 'Stone Path', lines(hexBoard('kamen-9', '', 14, { stone: true, holes: 'spokes' }), 10, 30)),
        lv('kamen-10', 'Kameni div', 'Stone Giant', clear(hexBoard('kamen-10', 'IIIHHHH', 8, { stone: true, holes: 'ring' }), 38)),
      ],
      MIX,
    ),
  ],
  [
    show('hxHole', 'U kamenjaru tabla ima rupe: tu se ne može spustiti komad, a redovi idu preko njih.', 'In the rocky field the board has holes: no piece can go there, and lines run past them.'),
    say('Kraći redovi se brže pune. Iskoristi to!', 'Shorter lines fill faster. Use that!'),
  ],
  [say('Kamenjar je za nama. Ali čuješ li to zujanje? To nije pčela...', 'The rocky field is behind us. But do you hear that buzzing? That’s no bee...')],
  { coins: 280, xp: 130, hints: 3 },
);

const osinjak = chapter(
  'osinjak',
  t('Osinjak', 'The Wasp Nest'),
  [
    lv('osa-1', 'Zujanje', 'The Buzz', clear(hexBoard('osa-1', 'HHH', 6), 26)),
    lv('osa-2', 'Ubod', 'The Sting', bloom(hexBoard('osa-2', 'FFFF', 8), 24)),
    lv('osa-3', 'Osinje gnijezdo', 'Wasp Nest', clear(hexBoard('osa-3', 'IIIH', 8), 28)),
    lv('osa-4', 'Roj', 'The Swarm', lines(hexBoard('osa-4', '', 12, { stone: true }), 10, 28)),
    lv('osa-5', 'Bjekstvo', 'Getaway', clear(hexBoard('osa-5', 'HHHII', 10, { holes: 'corners' }), 32)),
    ...mixLine(
      [
        lv('osa-6', 'Straža', 'The Guard', bloom(hexBoard('osa-6', 'FFFFHH', 8), 30, { obstacles: true })),
        lv('osa-7', 'Opsada', 'The Siege', clear(hexBoard('osa-7', 'IIIHHH', 10, { stone: true }), 34)),
        lv('osa-8', 'Zamka', 'The Trap', clear(hexBoard('osa-8', 'IIHHH', 10, { holes: 'center' }), 34)),
        lv('osa-9', 'Osinji kralj', 'Wasp King', bloom(hexBoard('osa-9', 'FFFFFIII', 8), 36, { obstacles: true })),
        lv('osa-10', 'Kraljica osa', 'Wasp Queen', clear(hexBoard('osa-10', 'IIIIHHHH', 8, { stone: true }), 40)),
      ],
      MIX,
    ),
  ],
  [
    show('hxWasp', 'Osa! Svako malo ostavi kamen na prazno polje. Ne daj joj da zatrpa saće.', 'A wasp! Every so often it drops a stone onto an empty cell. Don’t let it bury the honeycomb.'),
    say('Kamen od ose se čisti sa redom. Brzo čisti i osa nema gdje da sleti.', 'A wasp’s stone clears with its line. Clear fast and the wasp has nowhere to land.'),
  ],
  [say('Ose su otišle! Ostalo je još samo da matica dobije svoju gozbu.', 'The wasps are gone! Now only the queen’s feast is left.')],
  { coins: 300, xp: 140, hints: 4 },
);

const matica = chapter(
  'matica',
  t('Matica', 'The Queen Bee'),
  [
    lv('matica-1', 'Poziv', 'The Call', clear(hexBoard('matica-1', 'IIHHH', 8), 30)),
    lv('matica-2', 'Gozba', 'The Feast', bloom(hexBoard('matica-2', 'FFFFFHH', 8, { stone: true }), 32, { obstacles: true })),
    lv('matica-3', 'Zlatni prsten', 'Golden Ring', clear(hexBoard('matica-3', 'HHHHHII', 8, { holes: 'ring' }), 34)),
    lv('matica-4', 'Kraljevski red', 'Royal Line', lines(hexBoard('matica-4', '', 16, { stone: true, holes: 'corners' }), 12, 32)),
    lv('matica-5', 'Ledeni dvor', 'Ice Court', clear(hexBoard('matica-5', 'IIIIIIH', 8), 38)),
    lv('matica-6', 'Cvijeće za maticu', 'Flowers for the Queen', bloom(hexBoard('matica-6', 'FFFFFFFII', 8), 36, { obstacles: true })),
    lv('matica-7', 'Medni toranj', 'Honey Tower', clear(hexBoard('matica-7', 'HHHHHHHI', 10, { holes: 'spokes' }), 40)),
    lv('matica-8', 'Kraljevsko saće', 'Royal Comb', bloom(hexBoard('matica-8', 'FFFFFIIIHH', 8, { stone: true }), 40, { obstacles: true })),
    lv('matica-9', 'Pred prijestoljem', 'Before the Throne', clear(hexBoard('matica-9', 'IIIIIHHHHH', 8, { holes: 'center' }), 42)),
    lv('matica-10', 'Kraljica košnice', 'Queen of the Hive', bloom(hexBoard('matica-10', 'FFFFFFIIIIHHHH', 6, { stone: true }), 46, { obstacles: true })),
  ],
  [say('Matica nas zove! Sve što si naučio, na jednom saću. Polako i pametno.', 'The queen is calling us! Everything you’ve learned, on one honeycomb. Slowly and wisely.')],
  [say('Matica je zadovoljna! Košnica je puna meda za cijelu zimu. Hvala ti, prijatelju!', 'The queen is pleased! The hive has honey for the whole winter. Thank you, friend!')],
  { coins: 400, xp: 200, hints: 5 },
);

/** Sva poglavlja: prvo (Livada) iz ugrađene kampanje, pa poglavlja po preprekama. */
export function hexaChapters(): CampaignChapter[] {
  return [STARTER_CAMPAIGNS.hexa.chapters[0]!, kosnica, vrt, mraz, kamenjar, osinjak, matica];
}

const q = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? 0;
};

/**
 * Ograničenje komada iz bot partija (od drugog poglavlja): bot odigra nivo bez ograničenja, pa je ograničenje
 * 120 % od p75 komada u pobjedama (+2). `extra` = boss pravilo zadnjeg nivoa.
 */
export function calibrateHexa(c: Campaign, runs: number, extra: (ci: number, li: number) => Record<string, unknown> = () => ({})): Campaign {
  return {
    ...c,
    chapters: c.chapters.map((ch, ci) =>
      ci === 0
        ? ch
        : {
            ...ch,
            levels: ch.levels.map((l) => {
              const level = mergeRules(l.rules ?? {}, extra(ci, ch.levels.indexOf(l)));
              const open = HexaRulesSchema.parse(mergeRules(mergeRules(HEXA_DEFAULT_RULES, level), { limits: { pieces: 0 } }));
              const rules = withBoosters(open, 'campaign');
              const placed: number[] = [];
              for (let i = 0; i < runs; i++) {
                const r = playHexaBot(rules, `cal-${l.id}-${i}`, { maxMoves: 200 });
                if (r.result?.targetReached) placed.push(r.result.placed);
              }
              const pieces = Math.ceil(q(placed.length ? placed : [30], 0.75) * 1.2) + 2;
              return { ...l, rules: mergeRules(l.rules ?? {}, { limits: { pieces } }) };
            }),
          },
    ),
  };
}
