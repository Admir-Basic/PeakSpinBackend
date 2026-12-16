/**
 * Kampanja Iks-oks, Škola iksa i oksa (PLAN A18.4, 2026-12-16). Bez sporednih efekata, da je generator
 * (`gen-campaign.ts`) može uvesti. Prvo poglavlje (Klupa) je ugrađeno (`TICTAC_STARTER_CAMPAIGN`), ostala uvode
 * po jednu novinu: Ploča (pametniji bot, zagonetke, Spužva), Babuške, Velike babuške (tri figure svake
 * veličine), Tabla u tabli, Školsko takmičenje (sve izmiješano) i Finale.
 * Zadnji nivo od drugog poglavlja je boss: Spužva (svako drži najviše 3 znaka) ili pametan bot koji igra prvi.
 * Pravilo bossa je već u pravilima nivoa (`TICTAC_BOSS` je prazan), `campaignBoss` ga prepozna.
 *
 * Ciljeve predloži bot (`suggestTictacGoals`): "igrač" je srednji bot na mjestu 0; zagonetke imaju svoje.
 */
import { suggestTictacGoals as suggestTictacBotGoals } from '@peakspin/bots';
import { TictacRulesSchema, TICTAC_DEFAULT_RULES, tictacLevelRules, mergeRules, type CampaignChapter, type CampaignGoal, type CampaignLevel, type LocalizedText, type StoryScene } from '@peakspin/rules-schema';

const t = (bs: string, en: string): LocalizedText => ({ bs, en });
const say = (bs: string, en: string): StoryScene[number] => ({ text: t(bs, en) });
const show = (what: NonNullable<StoryScene[number]['show']>, bs: string, en: string): StoryScene[number] => ({ text: t(bs, en), show: what });

type Mode = 'classic' | 'nesting' | 'ultimate';
type Level = 'easy' | 'medium' | 'hard';
type Cell = { cell: number; seat: number };
interface Spec {
  mode: Mode;
  level: Level;
  fade?: number;
  /** 1 = bot (O) igra prvi */
  first?: number;
  perSize?: number;
  /** zagonetka: X sigurno pobjeđuje u `n` poteza iz zadane pozicije (provjerava test sa `tictacForcedWin`) */
  puzzle?: { n: number; preset: Cell[] };
}

/** Zagonetke Klasika protiv teškog bota (u 3, pa u 2 poteza). */
export const TICTAC_PUZZLES: { n: number; preset: Cell[] }[] = [
  { n: 3, preset: [{ cell: 0, seat: 0 }, { cell: 8, seat: 1 }, { cell: 7, seat: 0 }, { cell: 5, seat: 1 }] },
  { n: 3, preset: [{ cell: 6, seat: 0 }, { cell: 1, seat: 1 }, { cell: 5, seat: 0 }, { cell: 2, seat: 1 }] },
  { n: 3, preset: [{ cell: 5, seat: 0 }, { cell: 7, seat: 1 }, { cell: 1, seat: 0 }, { cell: 8, seat: 1 }] },
  { n: 3, preset: [{ cell: 3, seat: 0 }, { cell: 2, seat: 1 }, { cell: 7, seat: 0 }, { cell: 5, seat: 1 }] },
  { n: 2, preset: [{ cell: 0, seat: 0 }, { cell: 5, seat: 1 }, { cell: 7, seat: 0 }, { cell: 1, seat: 1 }, { cell: 2, seat: 0 }, { cell: 3, seat: 1 }] },
  { n: 2, preset: [{ cell: 0, seat: 0 }, { cell: 1, seat: 1 }, { cell: 5, seat: 0 }, { cell: 7, seat: 1 }] },
];
const P = (i: number): Spec => ({ mode: 'classic', level: 'hard', puzzle: TICTAC_PUZZLES[i]! });

/** id nivoa → broj poteza zagonetke (za ciljeve) */
export const TICTAC_PUZZLE_LEVELS = new Map<string, number>();

const lv = (ch: string, i: number, name: LocalizedText, sp: Spec): CampaignLevel => {
  const id = `tt-${ch}-${i}`;
  if (sp.puzzle) TICTAC_PUZZLE_LEVELS.set(id, sp.puzzle.n);
  return {
    id,
    version: 1,
    name: sp.puzzle ? t(`Zadatak: pobjeda u ${sp.puzzle.n}`, `Puzzle: win in ${sp.puzzle.n}`) : name,
    rules: tictacLevelRules({ mode: sp.mode, level: sp.level, fade: sp.fade, first: sp.first, perSize: sp.perSize, preset: sp.puzzle?.preset }),
    goals: [],
  };
};

const chapter = (id: string, name: LocalizedText, levels: CampaignLevel[], intro: StoryScene, outro: StoryScene, reward: CampaignChapter['reward']): CampaignChapter => ({ id, name, starsToUnlock: 0, intro, outro, levels, reward });
const story = (levels: CampaignLevel[], lines: Record<number, StoryScene[number]>): CampaignLevel[] => levels.map((l, k) => (lines[k] ? { ...l, story: [lines[k]!] } : l));
const mk = (ch: string, label: [string, string], specs: Spec[]) => specs.map((sp, i) => lv(ch, i + 1, t(`${label[0]} ${i + 1}`, `${label[1]} ${i + 1}`), sp));

// 2. Ploča: pametniji bot, zagonetke i Spužva
const ploca = chapter(
  'ploca',
  t('Za pločom', 'At the Blackboard'),
  story(
    mk('ploca', ['Pitanje', 'Question'], [
      { mode: 'classic', level: 'medium' },
      { mode: 'classic', level: 'medium' },
      P(0),
      { mode: 'classic', level: 'medium' },
      P(1),
      { mode: 'classic', level: 'medium', fade: 3 },
      P(2),
      { mode: 'classic', level: 'medium', fade: 3 },
      P(3),
      { mode: 'classic', level: 'medium', fade: 3 },
    ]),
    {
      2: show('ttPuzzle', 'Zadatak sa ploče: pobijedi za tri poteza, a protivnik je najbolji đak u razredu. Traži potez koji pravi dvije prijetnje odjednom!', 'A blackboard puzzle: win in three moves against the best pupil in class. Look for the move that makes two threats at once!'),
      5: show('ttSponge', 'Moja spužva! Svako drži najviše tri znaka. Kad nacrtaš četvrti, najstariji se obriše.', 'My sponge! Everyone keeps at most three marks. When you draw a fourth, your oldest is wiped away.'),
    },
  ),
  [
    show('ttBlock', 'Sad igraš protiv boljeg đaka. On rijetko griješi, pa neriješeno nije sramota: bitno je da ne izgubiš.', 'Now you play a better pupil. It rarely slips, so a draw is no shame: what matters is not losing.'),
    say('Pobjeda donosi zvjezdicu. Gledaj kad bot ostavi rupu, i zgrabi je!', 'A win earns a star. Watch for the moment the bot leaves a gap, and grab it!'),
  ],
  [say('Ploča je čista! Sljedeći čas: Babuške, figure koje se pokrivaju.', 'The board is clean! Next lesson: Nesting dolls, pieces that cover each other.')],
  { coins: 200, xp: 100, hints: 2 },
);

// 3. Babuške: tri veličine, veća pokrije manju
const babuske = chapter(
  'babuske',
  t('Babuške', 'Nesting Dolls'),
  story(
    mk('babuske', ['Lutka', 'Doll'], [
      { mode: 'nesting', level: 'easy' },
      { mode: 'nesting', level: 'easy' },
      { mode: 'nesting', level: 'easy' },
      { mode: 'nesting', level: 'easy', first: 1 },
      { mode: 'nesting', level: 'medium' },
      { mode: 'nesting', level: 'easy' },
      { mode: 'nesting', level: 'medium' },
      { mode: 'nesting', level: 'easy', first: 1 },
      { mode: 'nesting', level: 'medium' },
      { mode: 'nesting', level: 'medium', first: 1 },
    ]),
    { 2: show('ttReveal', 'Pazi kad pomjeraš svoju figuru: ako ispod nje otkriješ protivnikov niz, on pobjeđuje!', 'Careful when you move a piece: if you uncover the opponent’s line underneath, they win!') },
  ),
  [
    show('ttDolls', 'Babuške! Imaš po dvije figure svake veličine: male, srednje i velike.', 'Nesting dolls! You have two pieces of each size: small, medium and large.'),
    show('ttCover', 'Veća figura smije pokriti manju, i tvoju i protivnikovu. Pokrivena se ne računa dok se ne otkrije.', 'A bigger piece may cover a smaller one, yours or the opponent’s. A covered piece doesn’t count until it’s uncovered.'),
    say('Figuru sa table možeš i premjestiti. Tri svoje vidljive u nizu i pobijedio si.', 'You can also move a piece already on the board. Three of your visible pieces in a row and you win.'),
  ],
  [say('Lutke su na mjestu! Sljedeći čas: još više lutaka.', 'The dolls are in place! Next lesson: even more dolls.')],
  { coins: 220, xp: 110, hints: 2 },
);

// 4. Velike babuške: tri figure svake veličine
const velikeBabuske = chapter(
  'velike-babuske',
  t('Velike babuške', 'Big Nesting Dolls'),
  mk('velike', ['Porodica', 'Family'], [
    { mode: 'nesting', level: 'easy', perSize: 3 },
    { mode: 'nesting', level: 'easy', perSize: 3 },
    { mode: 'nesting', level: 'medium', perSize: 3 },
    { mode: 'nesting', level: 'easy', perSize: 3, first: 1 },
    { mode: 'nesting', level: 'medium', perSize: 3 },
    { mode: 'nesting', level: 'medium', perSize: 1 },
    { mode: 'nesting', level: 'medium', perSize: 3 },
    { mode: 'nesting', level: 'medium', perSize: 1 },
    { mode: 'nesting', level: 'medium', perSize: 3 },
    { mode: 'nesting', level: 'medium', perSize: 3, first: 1 },
  ]),
  [
    show('ttDolls', 'Sad svako ima po tri lutke svake veličine. Više figura znači duže partije i više zamki.', 'Now everyone has three dolls of each size. More pieces mean longer games and more traps.'),
    say('U nekim partijama je obrnuto: samo jedna lutka svake veličine. Tada svaka velika vrijedi zlata!', 'In some games it’s the other way round: only one doll of each size. Then every large one is worth gold!'),
  ],
  [say('Prava porodica lutaka! Sljedeće: devet tabli u jednoj.', 'A real doll family! Next: nine boards in one.')],
  { coins: 240, xp: 120, hints: 2 },
);

// 5. Tabla u tabli
const tablaUTabli = chapter(
  'tabla-u-tabli',
  t('Tabla u tabli', 'Board in Board'),
  story(
    mk('tabla', ['Tabla', 'Board'], [
      { mode: 'ultimate', level: 'easy' },
      { mode: 'ultimate', level: 'easy' },
      { mode: 'ultimate', level: 'easy' },
      { mode: 'ultimate', level: 'easy', first: 1 },
      { mode: 'ultimate', level: 'medium' },
      { mode: 'ultimate', level: 'easy' },
      { mode: 'ultimate', level: 'medium' },
      { mode: 'ultimate', level: 'medium' },
      { mode: 'ultimate', level: 'medium' },
      { mode: 'ultimate', level: 'medium', first: 1 },
    ]),
    { 1: show('ttSend', 'Polje koje izabereš šalje protivnika na tu malu tablu. Ne šalji ga tamo gdje mu fali jedan znak!', 'The square you pick sends your opponent to that small board. Don’t send it where it needs just one more mark!') },
  ),
  [
    show('ttUltimate', 'Velika tabla od devet malih! Osvoji malu tablu sa tri u nizu, a tri osvojene male table u nizu osvajaju sve.', 'A big board made of nine small ones! Win a small board with three in a row, and three won boards in a row win it all.'),
    show('ttBoard', 'Svijetli tabla na kojoj moraš igrati. Ako je ona već gotova, biraš bilo koju.', 'The board you must play on lights up. If it’s already finished, you may pick any.'),
  ],
  [say('Devet tabli, jedan prvak! Sad dolazi školsko takmičenje.', 'Nine boards, one champion! Now comes the school contest.')],
  { coins: 260, xp: 130, hints: 2 },
);

// 6. Školsko takmičenje: sve izmiješano
const takmicenje = chapter(
  'skolsko-takmicenje',
  t('Školsko takmičenje', 'The School Contest'),
  mk('takmicenje', ['Krug', 'Round'], [
    { mode: 'classic', level: 'medium' },
    { mode: 'nesting', level: 'medium' },
    { mode: 'ultimate', level: 'medium' },
    { mode: 'classic', level: 'medium', fade: 4 },
    P(4),
    { mode: 'nesting', level: 'medium', perSize: 3 },
    { mode: 'ultimate', level: 'medium' },
    { mode: 'classic', level: 'medium', fade: 3, first: 1 },
    { mode: 'nesting', level: 'medium', first: 1 },
    { mode: 'classic', level: 'medium', fade: 3 },
  ]),
  [
    show('ttLine', 'Školsko takmičenje! Svaki krug je drugi način: Klasik, Babuške, Tabla u tabli i Spužva.', 'The school contest! Every round is a different mode: Classic, Nesting dolls, Board in board and the Sponge.'),
    say('Prije prvog poteza pogledaj koji je način. Isti potez nije jednako dobar svuda!', 'Before your first move, check which mode it is. The same move isn’t equally good everywhere!'),
  ],
  [say('Pobijedio si na takmičenju! Ostalo je samo finale, protiv direktora škole.', 'You won the contest! Only the final is left, against the head teacher.')],
  { coins: 280, xp: 140, hints: 3 },
);

// 7. Finale
const finale = chapter(
  'finale',
  t('Finale', 'The Final'),
  mk('finale', ['Finale', 'Final'], [
    { mode: 'classic', level: 'hard' },
    { mode: 'nesting', level: 'medium', perSize: 3 },
    { mode: 'ultimate', level: 'medium' },
    P(5),
    { mode: 'classic', level: 'medium', fade: 3, first: 1 },
    { mode: 'nesting', level: 'medium', first: 1 },
    { mode: 'classic', level: 'hard', first: 1 },
    { mode: 'ultimate', level: 'medium', first: 1 },
    { mode: 'nesting', level: 'medium', perSize: 1 },
    { mode: 'ultimate', level: 'medium', first: 1 },
  ]),
  [
    show('ttLine', 'Finale! Direktor škole igra savršen Klasik: protiv njega je neriješeno već uspjeh.', 'The final! The head teacher plays perfect Classic: a draw against them is already a success.'),
    say('U ostalim načinima i direktor griješi. Napravi dvije prijetnje odjednom, jednu ne može zatvoriti.', 'In the other modes even the head teacher slips. Make two threats at once: they can’t block both.'),
  ],
  [say('Diploma Škole iksa i oksa je tvoja! Ja, Kreda, ponosno je potpisujem. Vidimo se na odmoru!', 'The Chalk School diploma is yours! I, Chalky, proudly sign it. See you at break time!')],
  { coins: 400, xp: 200, hints: 3 },
);

/** Poglavlja 2–7 (prvo je ugrađeno u `TICTAC_STARTER_CAMPAIGN`). */
export function tictacChapters(): CampaignChapter[] {
  return [ploca, babuske, velikeBabuske, tablaUTabli, takmicenje, finale];
}

/** Boss pravilo je već u nivou (Spužva ili pametan bot igra prvi). */
export const TICTAC_BOSS = {};

/** Ciljevi nivoa (★): zagonetka iz broja poteza, inače iz bot partija (`suggestTictacGoals` u `@peakspin/bots`). */
export function suggestTictacGoals(levelId: string, levelRules: Record<string, unknown>, runs: number, seed: string): { win?: CampaignGoal[]; goals: CampaignGoal[]; summary: string[] } {
  return suggestTictacBotGoals(TictacRulesSchema.parse(mergeRules(TICTAC_DEFAULT_RULES, levelRules)), runs, seed, TICTAC_PUZZLE_LEVELS.get(levelId));
}
