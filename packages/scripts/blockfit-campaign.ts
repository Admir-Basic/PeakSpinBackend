/**
 * Kampanja Slagalice (PLAN A17 faza 5, 2026-12-15): poglavlja po preprekama. Bez sporednih efekata, da je
 * generator (`gen-campaign.ts`) i proba težine mogu uvesti. Ciljeve za zvjezdice predloži bot
 * (`suggestBlockFitGoals`), a zadnji nivo poglavlja od drugog postane boss (kamena kiša).
 *
 * Početna tabla (`start.rows`, odozgo): `.` prazno, `1`–`7` kocka, `#` kamen, `I` led, `G` zlato,
 * `B` bomba, `K` ključ, `L` lokot. Nijedan red ni kolona nisu puni (bar dvije rupe).
 */
import { playBlockFitBot } from '@peakspin/bots';
import { BlockFitEngine } from '@peakspin/engine-blockfit';
import { createRng } from '@peakspin/rng';
import { BLOCKFIT_DEFAULT_RULES, BlockFitRulesSchema, STARTER_CAMPAIGNS, mergeRules, withBoosters, type Campaign, type CampaignChapter, type CampaignLevel, type LocalizedText, type StoryScene } from '@peakspin/rules-schema';

const t = (bs: string, en: string): LocalizedText => ({ bs, en });
const say = (bs: string, en: string): StoryScene[number] => ({ text: t(bs, en) });
const show = (what: NonNullable<StoryScene[number]['show']>, bs: string, en: string): StoryScene[number] => ({ text: t(bs, en), show: what });
const N = BLOCKFIT_DEFAULT_RULES.board.size;

/**
 * Početna tabla: prvo prepreke (`put`, npr. 'IIG'), pa `fill` običnih kocki (`stone` = kamen umjesto boja),
 * sve na nasumična polja iz id-a, a nijedan red ni kolona ne dobije više od N − 2 zauzeta polja.
 * `low` = prepreke idu u donju polovinu table (lakše za prve nivoe).
 */
export function fitBoard(id: string, put: string, fill: number, opts: { stone?: boolean; low?: boolean } = {}): string[] {
  const rng = createRng('blockfit-campaign', id);
  const cells: string[] = Array.from({ length: N * N }, () => '.');
  const rows = new Array<number>(N).fill(0);
  const cols = new Array<number>(N).fill(0);
  const order = rng.shuffle(Array.from({ length: N * N }, (_, i) => i));
  const lowFirst = opts.low ? [...order.filter((i) => i >= (N * N) / 2), ...order.filter((i) => i < (N * N) / 2)] : order;
  const take = (ch: string, from: number[]) => {
    for (const i of from) {
      const y = Math.floor(i / N);
      const x = i % N;
      if (cells[i] !== '.' || rows[y]! >= N - 2 || cols[x]! >= N - 2) continue;
      cells[i] = ch;
      rows[y]!++;
      cols[x]!++;
      return;
    }
  };
  for (const ch of put) take(ch, lowFirst);
  for (let k = 0; k < fill; k++) take(opts.stone ? '#' : String(1 + rng.int(0, 6)), rng.shuffle(order));
  return Array.from({ length: N }, (_, y) => cells.slice(y * N, y * N + N).join(''));
}

type Rules = Record<string, unknown>;
const lv = (id: string, bs: string, en: string, rules: Rules): CampaignLevel => ({ id: `bf-${id}`, version: 1, name: t(bs, en), rules, goals: [] });
/** cilj: linije sa najviše `pieces` komada */
const lines = (rows: string[], n: number, pieces: number, extra: Rules = {}): Rules => ({ start: { rows }, target: { score: 0, lines: n, obstacles: false }, limits: { pieces }, ...extra });
/** cilj: ukloni sve prepreke sa najviše `pieces` komada */
const clear = (rows: string[], pieces: number, extra: Rules = {}): Rules => ({ start: { rows }, target: { score: 0, lines: 0, obstacles: true }, limits: { pieces }, ...extra });

const chapter = (id: string, name: LocalizedText, levels: CampaignLevel[], intro: StoryScene, outro: StoryScene, reward: CampaignChapter['reward']): CampaignChapter => ({
  id,
  name,
  starsToUnlock: 0,
  intro,
  outro,
  levels,
  reward,
});

/** Prvi nivo druge polovine dobije repliku. */
const mixLine = (levels: CampaignLevel[], line: StoryScene[number]): CampaignLevel[] => levels.map((l, i) => (i === 0 ? { ...l, story: [line] } : l));
const MIX = say('Sad sve zajedno! Prije svakog komada pogledaj koja je prepreka najbliža.', 'Now all together! Before every piece, look which obstacle is closest.');

// ─────────────── poglavlja ───────────────

const st = (id: string, fill: number) => fitBoard(id, '', fill, { stone: true });
const kamenolom = chapter(
  'kamenolom-slagalica',
  t('Kamenolom', 'The Quarry'),
  [
    lv('kamen-1', 'Prvi kamen', 'First Stone', lines(st('kamen-1', 6), 3, 20)),
    lv('kamen-2', 'Klesar', 'Stonecutter', lines(st('kamen-2', 9), 4, 22)),
    lv('kamen-3', 'Kamena ploča', 'Stone Slab', lines(st('kamen-3', 12), 5, 24)),
    lv('kamen-4', 'Usjek', 'The Cut', lines(st('kamen-4', 14), 6, 26)),
    lv('kamen-5', 'Duboki sloj', 'Deep Layer', lines(st('kamen-5', 16), 7, 28)),
    ...mixLine(
      [
        lv('kamen-6', 'Teretna kola', 'Cart Load', lines(st('kamen-6', 14), 8, 28)),
        lv('kamen-7', 'Kran', 'The Crane', lines(st('kamen-7', 16), 9, 30)),
        lv('kamen-8', 'Zid od kamena', 'Stone Wall', lines(st('kamen-8', 18), 10, 32)),
        lv('kamen-9', 'Mramor', 'Marble', lines(st('kamen-9', 20), 11, 34)),
        lv('kamen-10', 'Majstor klesar', 'Master Mason', lines(st('kamen-10', 22), 12, 36)),
      ],
      say('Isti kamen, a duži zadatak. Linija kroz kamen se čisti kao i svaka druga.', 'Same stone, longer task. A line through stone clears like any other.'),
    ),
  ],
  [
    show('bfStone', 'U kamenolomu tabla ne počinje prazna: po njoj je razbacano kamenje.', 'In the quarry the board doesn’t start empty: stones are scattered over it.'),
    say('Kamen nije prepreka, samo zauzima mjesto. Popuni njegov red ili kolonu i nestane.', 'Stone is not an obstacle, it only takes up space. Fill its row or column and it’s gone.'),
  ],
  [say('Kamen je očišćen! Ali u ledari iza kamenoloma sve se zaledilo.', 'The stone is cleared! But in the icehouse beyond the quarry everything is frozen.')],
  { coins: 200, xp: 100, hints: 2 },
);

const ledara = chapter(
  'ledara',
  t('Ledara', 'The Icehouse'),
  [
    lv('led-1', 'Inje', 'Frost', clear(fitBoard('led-1', 'II', 4, { low: true }), 20)),
    lv('led-2', 'Ledenica', 'Icicle', clear(fitBoard('led-2', 'III', 5, { low: true }), 22)),
    lv('led-3', 'Zaleđen potok', 'Frozen Brook', clear(fitBoard('led-3', 'IIII', 6, { low: true }), 26)),
    lv('led-4', 'Santa', 'Ice Floe', clear(fitBoard('led-4', 'IIII', 8), 26)),
    lv('led-5', 'Ledeni zid', 'Ice Wall', clear(fitBoard('led-5', 'IIIII', 8), 30)),
    ...mixLine(
      [
        lv('led-6', 'Kristal', 'Crystal', clear(fitBoard('led-6', 'IIIII', 6, { stone: true }), 30)),
        lv('led-7', 'Mećava', 'Blizzard', clear(fitBoard('led-7', 'IIIIII', 6, { stone: true }), 34)),
        lv('led-8', 'Ledeni most', 'Ice Bridge', clear(fitBoard('led-8', 'IIIIII', 6), 34)),
        lv('led-9', 'Srce leda', 'Heart of Ice', clear(fitBoard('led-9', 'IIIIIII', 6, { stone: true }), 38)),
        lv('led-10', 'Ledena kraljica', 'Ice Queen', clear(fitBoard('led-10', 'IIIIIIII', 4), 40)),
      ],
      say('Sad je leda više, a između njega kamen. Čisti linije koje prolaze kroz led.', 'Now there’s more ice, with stone in between. Clear the lines that run through ice.'),
    ),
  ],
  [
    show('bfIce', 'Led je tvrdoglav: kad očistiš liniju kroz njega, led samo napukne i ostane na mjestu.', 'Ice is stubborn: when you clear a line through it, the ice only cracks and stays in place.'),
    say('Očisti liniju kroz napukao led još jednom i nestane. Ukloni sav led i nivo je pređen.', 'Clear a line through the cracked ice once more and it’s gone. Remove all the ice and the level is won.'),
  ],
  [say('Ledara se otopila! Iza nje svjetluca nešto žuto...', 'The icehouse has melted! Behind it something yellow glitters...')],
  { coins: 230, xp: 110, hints: 3 },
);

const zila = chapter(
  'zlatna-zila',
  t('Zlatna žila', 'The Golden Vein'),
  [
    lv('zlato-1', 'Grumen', 'Nugget', clear(fitBoard('zlato-1', 'GG', 4, { low: true }), 18)),
    lv('zlato-2', 'Žila', 'The Vein', clear(fitBoard('zlato-2', 'GGG', 6, { low: true }), 22)),
    lv('zlato-3', 'Kolica', 'Mine Cart', clear(fitBoard('zlato-3', 'GGGG', 6), 24)),
    lv('zlato-4', 'Okno', 'The Shaft', clear(fitBoard('zlato-4', 'GGGG', 10, { stone: true }), 26)),
    lv('zlato-5', 'Zlatna žila', 'Golden Vein', clear(fitBoard('zlato-5', 'GGGGG', 10), 28)),
    ...mixLine(
      [
        lv('zlato-6', 'Rudar', 'The Miner', clear(fitBoard('zlato-6', 'GGII', 8), 28)),
        lv('zlato-7', 'Lampa', 'Miner’s Lamp', clear(fitBoard('zlato-7', 'GGGII', 10), 32)),
        lv('zlato-8', 'Duboko okno', 'Deep Shaft', clear(fitBoard('zlato-8', 'GGGIII', 8, { stone: true }), 34)),
        lv('zlato-9', 'Riznica', 'The Vault', clear(fitBoard('zlato-9', 'GGGGIII', 6), 38)),
        lv('zlato-10', 'Zlatna dvorana', 'Golden Hall', clear(fitBoard('zlato-10', 'GGGGIIII', 6, { stone: true }), 40)),
      ],
      MIX,
    ),
  ],
  [
    show('bfGold', 'Zlatne kocke su prepreka koja se isplati: očisti liniju kroz zlato i dobiješ bonus bodove.', 'Gold blocks are an obstacle worth having: clear a line through gold and you get bonus points.'),
    say('Skupi svo zlato i nivo je pređen. Što manje komada potrošiš, to bolje.', 'Collect all the gold and the level is won. The fewer pieces you use, the better.'),
  ],
  [say('Džepovi puni! Ali kovčeg sa alatom je pod lokotom.', 'Pockets full! But the toolbox is under a lock.')],
  { coins: 260, xp: 120, hints: 3 },
);

const kljuc = chapter(
  'kljucareva-radionica',
  t('Ključareva radionica', 'The Locksmith’s Shop'),
  [
    lv('kljuc-1', 'Brava', 'The Latch', clear(fitBoard('kljuc-1', 'KL', 4, { low: true }), 20)),
    lv('kljuc-2', 'Dvije brave', 'Two Latches', clear(fitBoard('kljuc-2', 'KLL', 5, { low: true }), 22)),
    lv('kljuc-3', 'Svežanj', 'Key Ring', clear(fitBoard('kljuc-3', 'KLLL', 6), 26)),
    lv('kljuc-4', 'Dva ključa', 'Two Keys', clear(fitBoard('kljuc-4', 'KKLL', 8), 28)),
    lv('kljuc-5', 'Kovčeg', 'The Chest', clear(fitBoard('kljuc-5', 'KKLLL', 8, { stone: true }), 30)),
    ...mixLine(
      [
        lv('kljuc-6', 'Zaleđena brava', 'Frozen Latch', clear(fitBoard('kljuc-6', 'KLLII', 8), 30)),
        lv('kljuc-7', 'Zlatni ključ', 'Golden Key', clear(fitBoard('kljuc-7', 'KLLGG', 10), 32)),
        lv('kljuc-8', 'Tajna vrata', 'Secret Door', clear(fitBoard('kljuc-8', 'KKLLLI', 8, { stone: true }), 36)),
        lv('kljuc-9', 'Riznica pod ključem', 'Locked Vault', clear(fitBoard('kljuc-9', 'KKLLGGI', 6), 38)),
        lv('kljuc-10', 'Majstor ključar', 'Master Locksmith', clear(fitBoard('kljuc-10', 'KKLLLGII', 6), 40)),
      ],
      MIX,
    ),
  ],
  [
    show('bfKey', 'Lokot se ne može očistiti dok je ključ na tabli. Prvo očisti liniju kroz ključ.', 'A lock can’t be cleared while the key is on the board. First clear a line through the key.'),
    say('Kad nestane zadnji ključ, lokoti postanu obično kamenje. Ukloni sve i nivo je pređen.', 'When the last key is gone, the locks turn into plain stone. Remove everything and the level is won.'),
  ],
  [say('Kovčeg je otvoren! U njemu... barut? Pažljivo sa ovim.', 'The chest is open! Inside... gunpowder? Careful with this.')],
  { coins: 280, xp: 130, hints: 3 },
);

const bomb = (n: number) => ({ obstacles: { bombMoves: n, goldPoints: 50 } });
const barutana = chapter(
  'barutana',
  t('Barutana', 'The Powder Room'),
  [
    lv('bomba-1', 'Fitilj', 'The Fuse', clear(fitBoard('bomba-1', 'B', 4, { low: true }), 20, bomb(12))),
    lv('bomba-2', 'Iskra', 'The Spark', clear(fitBoard('bomba-2', 'B', 8), 20, bomb(10))),
    lv('bomba-3', 'Dva fitilja', 'Two Fuses', clear(fitBoard('bomba-3', 'BB', 6), 24, bomb(14))),
    lv('bomba-4', 'Bure baruta', 'Powder Keg', clear(fitBoard('bomba-4', 'BB', 10, { stone: true }), 24, bomb(12))),
    lv('bomba-5', 'Kratak fitilj', 'Short Fuse', clear(fitBoard('bomba-5', 'BB', 10), 24, bomb(10))),
    ...mixLine(
      [
        lv('bomba-6', 'Zaleđeni barut', 'Frozen Powder', clear(fitBoard('bomba-6', 'BII', 8), 28, bomb(14))),
        lv('bomba-7', 'Zlatni fitilj', 'Golden Fuse', clear(fitBoard('bomba-7', 'BGGI', 10), 30, bomb(14))),
        lv('bomba-8', 'Zaključana bomba', 'Locked Bomb', clear(fitBoard('bomba-8', 'BKL', 10), 30, bomb(14))),
        lv('bomba-9', 'Vatromet', 'Fireworks', clear(fitBoard('bomba-9', 'BBGII', 8), 34, bomb(16))),
        lv('bomba-10', 'Velika eksplozija', 'The Big Bang', clear(fitBoard('bomba-10', 'BBKLGI', 6, { stone: true }), 36, bomb(16))),
      ],
      MIX,
    ),
  ],
  [
    show('bfBomb', 'Bomba broji komade. Svaki postavljen komad je jedan manje; na nuli nivo je izgubljen.', 'A bomb counts pieces. Every piece you place is one less; at zero the level is lost.'),
    say('Očisti liniju kroz bombu i bomba je ugašena. Kad ih ima više, sve dijele isto odbrojavanje.', 'Clear a line through the bomb and it’s defused. With several bombs, they share one countdown.'),
  ],
  [say('Barutana je sigurna! Ostao je još samo majstorski ispit.', 'The powder room is safe! Only the master’s exam is left.')],
  { coins: 300, xp: 140, hints: 4 },
);

const ispit = chapter(
  'majstorski-ispit',
  t('Majstorski ispit', 'The Master’s Exam'),
  [
    lv('ispit-1', 'Prvi zadatak', 'First Task', clear(fitBoard('ispit-1', 'IIGG', 8, { stone: true }), 30)),
    lv('ispit-2', 'Hladno zlato', 'Cold Gold', clear(fitBoard('ispit-2', 'IIIGGG', 6), 34)),
    lv('ispit-3', 'Ključ u ledu', 'Key in Ice', clear(fitBoard('ispit-3', 'KLLIII', 10), 36)),
    lv('ispit-4', 'Tihi fitilj', 'Quiet Fuse', clear(fitBoard('ispit-4', 'BIIGG', 10), 32, bomb(16))),
    lv('ispit-5', 'Pola puta', 'Halfway', lines(fitBoard('ispit-5', '', 22, { stone: true }), 14, 40)),
    lv('ispit-6', 'Sve brave', 'All the Locks', clear(fitBoard('ispit-6', 'KKLLLLG', 8), 40)),
    lv('ispit-7', 'Ledena bomba', 'Ice Bomb', clear(fitBoard('ispit-7', 'BBIIII', 10), 36, bomb(18))),
    lv('ispit-8', 'Zlatna brava', 'Golden Lock', clear(fitBoard('ispit-8', 'KLLGGGI', 6, { stone: true }), 40)),
    lv('ispit-9', 'Pred kraj', 'Almost There', clear(fitBoard('ispit-9', 'BKLLGIII', 6), 44, bomb(20))),
    lv('ispit-10', 'Majstorsko djelo', 'Masterpiece', clear(fitBoard('ispit-10', 'BBKKLLGGII', 4, { stone: true }), 48, bomb(20))),
  ],
  [say('Majstorski ispit: sve što si naučio, na jednoj tabli. Polako i pametno.', 'The master’s exam: everything you’ve learned, on one board. Slowly and wisely.')],
  [say('Položio si! Sad si pravi majstor slaganja. Radionica je tvoja.', 'You passed! Now you’re a true master of fitting. The workshop is yours.')],
  { coins: 400, xp: 200, hints: 5 },
);

/** Sva poglavlja: prvo (Radionica) iz ugrađene kampanje, pa poglavlja po preprekama. */
export function blockFitChapters(): CampaignChapter[] {
  return [STARTER_CAMPAIGNS.blockfit.chapters[0]!, kamenolom, ledara, zila, kljuc, barutana, ispit];
}

const q = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? 0;
};

/**
 * Ograničenje komada i odbrojavanje bombe iz bot partija (od drugog poglavlja; prvo je ugrađeno i ručno):
 * bot odigra nivo bez ograničenja, pa je ograničenje 120 % od p75 komada u pobjedama (+2), a bomba
 * 130 % od p75 trenutka kad je zadnja bomba ugašena (+2, bar 8). `extra` = boss pravilo zadnjeg nivoa.
 */
export function calibrateBlockFit(c: Campaign, runs: number, extra: (ci: number, li: number) => Record<string, unknown> = () => ({})): Campaign {
  return {
    ...c,
    chapters: c.chapters.map((ch, ci) =>
      ci === 0
        ? ch
        : {
            ...ch,
            levels: ch.levels.map((l, li) => {
              const level = mergeRules(l.rules ?? {}, extra(ci, li));
              const open = BlockFitRulesSchema.parse(mergeRules(mergeRules(BLOCKFIT_DEFAULT_RULES, level), { limits: { pieces: 0 }, obstacles: { bombMoves: 99 } }));
              const rules = withBoosters(open, 'campaign');
              const placed: number[] = [];
              const defuse: number[] = [];
              for (let i = 0; i < runs; i++) {
                const r = playBlockFitBot(rules, `cal-${l.id}-${i}`, { maxMoves: 200 });
                if (r.result?.targetReached) placed.push(r.result.placed);
                let s = BlockFitEngine.createGame({ rules, seed: r.state.seed, setup: {} });
                if (s.bombLeft === null) continue;
                for (const a of r.actions) {
                  const x = BlockFitEngine.applyAction(s, a);
                  if (!x.ok) break;
                  s = x.state;
                  if (s.bombLeft === null) {
                    defuse.push(s.placed);
                    break;
                  }
                }
              }
              const pieces = Math.ceil(q(placed.length ? placed : [30], 0.75) * 1.2) + 2;
              const patch: Record<string, unknown> = { limits: { pieces } };
              if (defuse.length) patch.obstacles = { bombMoves: Math.max(8, Math.ceil(q(defuse, 0.75) * 1.3) + 2), goldPoints: BLOCKFIT_DEFAULT_RULES.obstacles.goldPoints };
              return { ...l, rules: mergeRules(l.rules ?? {}, patch) };
            }),
          },
    ),
  };
}
