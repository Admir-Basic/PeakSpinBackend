/**
 * Kampanja padajućih blokova (PLAN A16 faza 4): poglavlja po preprekama. Bez sporednih efekata, da je
 * generator (`gen-campaign.ts`) i proba težine mogu uvesti. Ciljevi se ovdje ne zadaju: generator ih
 * predloži botom (`suggestBlocksGoals`), a zadnji nivo poglavlja postane boss (red kamenja odozdo).
 *
 * Početni redovi: `.` prazno, `#` kamen, `I` led, `B` bomba, `G` zlato, `K` ključ, `L` lokot (odozgo prema dnu).
 */
import { createRng } from '@peakspin/rng';
import { BLOCKS_DEFAULT_RULES, STARTER_CAMPAIGNS, mergeRules, type CampaignChapter, type CampaignLevel, type LocalizedText, type StoryScene } from '@peakspin/rules-schema';

const t = (bs: string, en: string): LocalizedText => ({ bs, en });
const say = (bs: string, en: string): StoryScene[number] => ({ text: t(bs, en) });
const show = (what: NonNullable<StoryScene[number]['show']>, bs: string, en: string): StoryScene[number] => ({ text: t(bs, en), show: what });
const COLS = BLOCKS_DEFAULT_RULES.board.cols;

/**
 * Početni redovi (odozgo): gornji red ima `gaps` praznih polja, a svaki niži red samo dio rupa reda iznad
 * (najdonji jednu), pa je svaka rupa dostupna odozgo (bunar za uspravan I komad). Ostalo je kamen, a
 * prepreke iz `put(i)` (npr. 'I', 'GG', 'K') stanu na kamena polja reda (nasumično iz id-a). Red nikad nije pun.
 */
export function blockRows(id: string, n: number, put: (i: number) => string = () => '', gaps = 3): string[] {
  const order = createRng('blocks-campaign', id).shuffle(Array.from({ length: COLS }, (_, x) => x));
  return Array.from({ length: n }, (_, i) => {
    const k = n <= 1 ? gaps : gaps - Math.floor((i * (gaps - 1)) / (n - 1));
    const cells = Array.from({ length: COLS }, () => '#');
    for (const x of order.slice(0, k)) cells[x] = '.';
    const stones = createRng('blocks-campaign', id, i).shuffle(order.slice(k));
    [...put(i)].forEach((ch, j) => {
      const x = stones[j];
      if (x !== undefined) cells[x] = ch;
    });
    return cells.join('');
  });
}

type Rules = Record<string, unknown>;
const lv = (id: string, bs: string, en: string, rules: Rules): CampaignLevel => ({ id: `bl-${id}`, version: 1, name: t(bs, en), rules, goals: [] });
const lines = (n: number, sec = 180): Rules => ({ target: { lines: n }, time: { limitSec: sec } });
/** nivo sa preprekama: pobjeda = nestanu sve prepreke (`cleared`) */
const clear = (rows: string[], sec = 180, extra: Rules = {}): Rules => mergeRules({ target: { lines: 0 }, time: { limitSec: sec }, start: { rows, garbageRows: 0 }, obstacles: { clearToWin: true } } as Rules, extra);
const WIN_CLEAR = [{ metric: 'cleared', op: 'gte' as const, value: 1 }];
const withWin = (l: CampaignLevel): CampaignLevel => ((l.rules as { obstacles?: { clearToWin?: boolean } }).obstacles?.clearToWin ? { ...l, win: WIN_CLEAR } : l);

const chapter = (id: string, name: LocalizedText, levels: CampaignLevel[], intro: StoryScene, outro: StoryScene, reward: CampaignChapter['reward']): CampaignChapter => ({
  id,
  name,
  starsToUnlock: 0,
  intro,
  outro,
  levels: levels.map(withWin),
  reward,
});

/** Prvi nivo druge polovine dobije repliku "sad sve zajedno". */
const mixLine = (levels: CampaignLevel[], line: StoryScene[number]): CampaignLevel[] => levels.map((l, i) => (i === 0 ? { ...l, story: [line] } : l));

const MIX = say('Sad sve zajedno! Prije svakog komada pogledaj gdje je najbliža prepreka.', 'Now all together! Before every piece, look where the nearest obstacle is.');

// ─────────────── poglavlja ───────────────

const stone = (g: number, n: number, sec = 180): Rules => ({ ...lines(n, sec), start: { rows: [], garbageRows: g } });

const kamenolom = chapter(
  'kamenolom',
  t('Kamenolom', 'The Quarry'),
  [
    lv('kamen-1', 'Prvi blok', 'First Block', stone(2, 6)),
    lv('kamen-2', 'Klesar', 'Stonecutter', stone(3, 8)),
    lv('kamen-3', 'Kamena ploča', 'Stone Slab', stone(4, 8)),
    lv('kamen-4', 'Usjek', 'The Cut', stone(5, 10)),
    lv('kamen-5', 'Duboki sloj', 'Deep Layer', stone(6, 10)),
    ...mixLine(
      [
        lv('kamen-6', 'Teretna kola', 'Cart Load', stone(4, 12, 150)),
        lv('kamen-7', 'Kran', 'The Crane', stone(5, 12, 150)),
        lv('kamen-8', 'Zid od kamena', 'Stone Wall', stone(6, 14, 150)),
        lv('kamen-9', 'Mramor', 'Marble', stone(7, 14, 150)),
        lv('kamen-10', 'Majstor klesar', 'Master Mason', stone(8, 15, 150)),
      ],
      say('Isti kamen, a manje vremena. Prvo otvori rupu u kamenom redu.', 'Same stone, less time. First open the gap in the stone row.'),
    ),
  ],
  [
    show('blStone', 'U kamenolomu tabla ne počinje prazna: dole su redovi kamenja, svaki sa jednom rupom.', 'In the quarry the board doesn’t start empty: at the bottom are rows of stone, each with one gap.'),
    say('Kamen se briše kao i svaki red: popuni rupu i red nestane.', 'Stone clears like any row: fill the gap and the row is gone.'),
  ],
  [say('Kamen je naš! Ali u pećini iza kamenoloma nešto se ledi.', 'The stone is ours! But in the cave beyond the quarry something is freezing.')],
  { coins: 200, xp: 100, hints: 2 },
);

const ice = (id: string, n: number, perRow: number, gaps = 3) => blockRows(id, n, () => 'I'.repeat(perRow), gaps);
/** red po red: `pattern[i % length]` su prepreke reda i */
const mixed = (id: string, n: number, ...pattern: string[]) => blockRows(id, n, (i) => pattern[i % pattern.length]!);
const ledena = chapter(
  'ledena-pecina',
  t('Ledena pećina', 'Ice Cave'),
  [
    lv('led-1', 'Inje', 'Frost', clear(ice('led-1', 2, 1))),
    lv('led-2', 'Ledenica', 'Icicle', clear(ice('led-2', 3, 1))),
    lv('led-3', 'Zaleđen potok', 'Frozen Brook', clear(ice('led-3', 3, 2))),
    lv('led-4', 'Santa', 'Ice Floe', clear(ice('led-4', 4, 1))),
    lv('led-5', 'Ledeni zid', 'Ice Wall', clear(ice('led-5', 4, 2))),
    ...mixLine(
      [
        lv('led-6', 'Kristal', 'Crystal', clear(ice('led-6', 5, 1), 150)),
        lv('led-7', 'Mećava', 'Blizzard', clear(ice('led-7', 5, 2), 150)),
        lv('led-8', 'Ledeni most', 'Ice Bridge', clear(mixed('led-8', 5, '', 'I', '', 'I', 'I'), 150)),
        lv('led-9', 'Srce leda', 'Heart of Ice', clear(ice('led-9', 6, 1), 150)),
        lv('led-10', 'Ledena kraljica', 'Ice Queen', clear(ice('led-10', 6, 2), 150)),
      ],
      say('Sad je leda više, a vremena manje. Led ispod kamena ostavi za kraj.', 'Now there’s more ice and less time. Leave ice under stone for last.'),
    ),
  ],
  [
    show('blIce', 'Led je tvrdoglav: kad popuniš njegov red, led samo napukne, a tvoji komadi iz tog reda nestanu.', 'Ice is stubborn: when you fill its row, the ice only cracks and your pieces in that row vanish.'),
    say('Popuni red još jednom i napukao led nestane. Ukloni sav led i nivo je pređen.', 'Fill the row once more and the cracked ice is gone. Remove all the ice and the level is won.'),
  ],
  [say('Pećina se otopila! Iza nje svjetluca nešto žuto...', 'The cave has melted! Behind it something yellow glitters...')],
  { coins: 230, xp: 110, hints: 3 },
);

const gold = (id: string, n: number, per = 1, gaps = 3) => blockRows(id, n, () => 'G'.repeat(per), gaps);
const rudnik = chapter(
  'rudnik-zlata',
  t('Rudnik zlata', 'Gold Mine'),
  [
    lv('zlato-1', 'Grumen', 'Nugget', clear(gold('zlato-1', 2))),
    lv('zlato-2', 'Žila', 'The Vein', clear(gold('zlato-2', 3))),
    lv('zlato-3', 'Kolica', 'Mine Cart', clear(gold('zlato-3', 3, 2))),
    lv('zlato-4', 'Okno', 'The Shaft', clear(gold('zlato-4', 4))),
    lv('zlato-5', 'Zlatna žila', 'Golden Vein', clear(gold('zlato-5', 5))),
    ...mixLine(
      [
        lv('zlato-6', 'Rudar', 'The Miner', clear(mixed('zlato-6', 4, 'G', 'G', 'I', 'I'), 150)),
        lv('zlato-7', 'Lampa', 'Miner’s Lamp', clear(mixed('zlato-7', 5, 'I', 'I', 'G', 'G', 'G'), 150)),
        lv('zlato-8', 'Duboko okno', 'Deep Shaft', clear(blockRows('zlato-8', 5, (i) => (i % 2 ? 'I' : 'G')), 150)),
        lv('zlato-9', 'Riznica', 'The Vault', clear(blockRows('zlato-9', 5, (i) => (i % 2 ? 'GI' : 'G')), 150)),
        lv('zlato-10', 'Zlatna dvorana', 'Golden Hall', clear(blockRows('zlato-10', 6, (i) => (i % 2 ? 'I' : 'GG')), 150)),
      ],
      MIX,
    ),
  ],
  [
    show('blGold', 'Zlatne kocke su prepreka koja se isplati: obriši njihov red i dobiješ bonus bodove.', 'Gold blocks are an obstacle worth having: clear their row and you get bonus points.'),
    say('Skupi svo zlato i nivo je pređen. Što prije, to više vremena ostane.', 'Collect all the gold and the level is won. The sooner, the more time is left.'),
  ],
  [say('Džepovi puni! Ali na izlazu iz rudnika stoji stara kapija pod lokotom.', 'Pockets full! But at the mine exit stands an old gate under a lock.')],
  { coins: 260, xp: 120, hints: 3 },
);

/** ključ gore, lokoti ispod: redovi sa lokotom čekaju ključ */
const gate = (id: string, keyRows: number, lockRows: number, extra: (i: number) => string = () => '') =>
  blockRows(id, keyRows + lockRows, (i) => (i === keyRows - 1 ? 'K' : i >= keyRows ? 'L' : '') + extra(i), 4);
const kapija = chapter(
  'stara-kapija',
  t('Stara kapija', 'The Old Gate'),
  [
    lv('kapija-1', 'Brava', 'The Latch', clear(gate('kapija-1', 1, 1))),
    lv('kapija-2', 'Dvije brave', 'Two Latches', clear(gate('kapija-2', 1, 2))),
    lv('kapija-3', 'Visoki ključ', 'High Key', clear(gate('kapija-3', 2, 2))),
    lv('kapija-4', 'Zasun', 'The Bolt', clear(gate('kapija-4', 2, 3))),
    lv('kapija-5', 'Ključar', 'Keeper of Keys', clear(gate('kapija-5', 3, 3))),
    ...mixLine(
      [
        lv('kapija-6', 'Ledena brava', 'Frozen Lock', clear(gate('kapija-6', 2, 2, (i) => (i === 0 ? 'I' : '')), 150)),
        lv('kapija-7', 'Zlatni ključ', 'Golden Key', clear(gate('kapija-7', 2, 3, (i) => (i === 1 ? 'G' : '')), 150)),
        lv('kapija-8', 'Kula stražara', 'Guard Tower', clear(gate('kapija-8', 3, 3, (i) => (i === 4 ? 'I' : '')), 150)),
        lv('kapija-9', 'Tamnica', 'The Dungeon', clear(gate('kapija-9', 3, 4, (i) => (i % 3 === 0 ? 'G' : '')), 150)),
        lv('kapija-10', 'Velika kapija', 'Great Gate', clear(gate('kapija-10', 2, 4, (i) => (i === 2 ? 'I' : i === 5 ? 'G' : '')), 150)),
      ],
      MIX,
    ),
  ],
  [
    show('blKey', 'Red sa lokotom se ne briše, ma koliko bio pun. Prvo treba ključ.', 'A row with a lock won’t clear, however full it is. First you need the key.'),
    say('Obriši red sa ključem i svi lokoti se otvore. Onda se i njihovi redovi brišu.', 'Clear the key’s row and every lock opens. Then their rows clear too.'),
  ],
  [say('Kapija je otvorena! Ali iza nje... miriše na barut.', 'The gate is open! But behind it... it smells of gunpowder.')],
  { coins: 290, xp: 130, hints: 3 },
);

const bomb = (pieces: number): Rules => ({ obstacles: { bombPieces: pieces } });
const barut = chapter(
  'skladiste-baruta',
  t('Skladište baruta', 'Powder Store'),
  [
    lv('barut-1', 'Fitilj', 'The Fuse', clear(blockRows('barut-1', 2, (i) => (i === 1 ? 'B' : '')), 180, bomb(25))),
    lv('barut-2', 'Iskra', 'Spark', clear(blockRows('barut-2', 3, (i) => (i === 2 ? 'B' : '')), 180, bomb(25))),
    lv('barut-3', 'Bure', 'The Barrel', clear(blockRows('barut-3', 3, (i) => (i === 2 ? 'B' : '')), 180, bomb(20))),
    lv('barut-4', 'Dva bureta', 'Two Barrels', clear(blockRows('barut-4', 4, (i) => (i === 1 || i === 3 ? 'B' : '')), 180, bomb(25))),
    lv('barut-5', 'Brzi fitilj', 'Quick Fuse', clear(blockRows('barut-5', 4, (i) => (i === 3 ? 'B' : '')), 180, bomb(16))),
    ...mixLine(
      [
        lv('barut-6', 'Ledeni barut', 'Frozen Powder', clear(blockRows('barut-6', 4, (i) => (i === 3 ? 'B' : i === 1 ? 'I' : '')), 150, bomb(22))),
        lv('barut-7', 'Zlatni fitilj', 'Golden Fuse', clear(blockRows('barut-7', 4, (i) => (i === 3 ? 'B' : 'G')), 150, bomb(22))),
        lv('barut-8', 'Zaključano bure', 'Locked Barrel', clear(blockRows('barut-8', 4, (i) => (i === 0 ? 'K' : i === 3 ? 'B' : 'L')), 150, bomb(25))),
        lv('barut-9', 'Vatromet', 'Fireworks', clear(blockRows('barut-9', 5, (i) => (i === 4 ? 'B' : i === 2 ? 'GI' : '')), 150, bomb(22))),
        lv('barut-10', 'Barutana', 'Powder Keg', clear(blockRows('barut-10', 5, (i) => (i === 2 || i === 4 ? 'B' : i === 1 ? 'I' : '')), 150, bomb(32))),
      ],
      MIX,
    ),
  ],
  [
    show('blBomb', 'Bomba odbrojava: svaki komad koji spustiš skine jedan broj.', 'A bomb counts down: every piece you drop takes one off.'),
    say('Obriši red sa bombom prije nule i bomba je ugašena. Na nuli... bum, i partija je gotova.', 'Clear the bomb’s row before zero and it’s defused. At zero... boom, and the game is over.'),
  ],
  [say('Sve bombe ugašene! Ostao je samo vrh tornja, i tamo nas čeka sve odjednom.', 'Every bomb defused! Only the top of the tower is left, and everything waits for us there at once.')],
  { coins: 320, xp: 150, hints: 4 },
);

const fast = (ms: number): Rules => ({ speed: { startMs: ms } });
const vrh = chapter(
  'vrh-tornja',
  t('Vrh tornja', 'Top of the Tower'),
  [
    lv('vrh-1', 'Skela', 'Scaffold', { ...stone(5, 15, 150), ...fast(600) }),
    lv('vrh-2', 'Prozor', 'The Window', clear(blockRows('vrh-2', 5, (i) => (i % 2 ? 'I' : 'G')), 150, fast(650))),
    lv('vrh-3', 'Zvonik', 'Belfry', clear(gate('vrh-3', 2, 3, (i) => (i === 3 ? 'I' : '')), 150, fast(650))),
    lv('vrh-4', 'Barutni sprat', 'Powder Floor', clear(blockRows('vrh-4', 5, (i) => (i === 4 ? 'B' : i === 2 ? 'G' : 'I')), 150, { ...fast(650), ...bomb(24) })),
    lv('vrh-5', 'Vjetar', 'The Wind', { ...stone(7, 18, 150), ...fast(550) }),
    ...mixLine(
      [
        lv('vrh-6', 'Oblak', 'The Cloud', clear(blockRows('vrh-6', 6, (i) => (i % 3 === 0 ? 'GI' : 'I')), 150, fast(600))),
        lv('vrh-7', 'Munja', 'Lightning', clear(gate('vrh-7', 2, 2, (i) => (i === 3 ? 'B' : i === 0 ? 'I' : '')), 150, { ...fast(600), ...bomb(32) })),
        lv('vrh-8', 'Orlovo gnijezdo', 'Eagle’s Nest', clear(blockRows('vrh-8', 6, (i) => (i % 2 ? 'II' : 'G')), 150, fast(550))),
        lv('vrh-9', 'Krov', 'The Roof', clear(gate('vrh-9', 2, 3, (i) => (i === 1 ? 'G' : i === 4 ? 'I' : '')), 150, fast(550))),
        lv('vrh-10', 'Do oblaka', 'To the Clouds', clear(gate('vrh-10', 2, 3, (i) => (i === 0 ? 'G' : i === 4 ? 'B' : i === 2 ? 'I' : '')), 150, { ...fast(550), ...bomb(36) })),
      ],
      say('Zadnji spratovi! Sve prepreke, a komadi padaju brže.', 'The last floors! Every obstacle, and the pieces fall faster.'),
    ),
  ],
  [
    say('Vrh tornja! Ovdje je sve: kamen, led, zlato, ključ, lokot i bombe, a komadi padaju brže.', 'The top of the tower! Everything is here: stone, ice, gold, key, lock and bombs, and the pieces fall faster.'),
    say('Polako, red po red. Gradili smo ovaj toranj zajedno, završićemo ga zajedno.', 'Easy, row by row. We built this tower together, we’ll finish it together.'),
  ],
  [say('Toranj je dotakao oblake! Najbolji graditelj kojeg sam ikad imala. Hvala ti!', 'The tower touched the clouds! The best builder I ever had. Thank you!')],
  { coins: 600, xp: 300, hints: 6 },
);

/** Sva poglavlja: prvo je ugrađeno (`STARTER_CAMPAIGNS.blocks`), ostala ovdje. */
export function blocksChapters(): CampaignChapter[] {
  return [STARTER_CAMPAIGNS.blocks.chapters[0]!, kamenolom, ledena, rudnik, kapija, barut, vrh];
}
