/**
 * Kampanja Ne ljuti se, Planinska staza (PLAN A16.8 faza 6, 2026-12-16). Bez sporednih efekata, da je generator
 * (`gen-campaign.ts`) može uvesti. Prvo poglavlje (Brdo iznad sela) je ugrađeno (`LUDO_STARTER_CAMPAIGN`),
 * ostala uvode po jedno polje: odron i kamp, led, most, žičara, vjetar i magla, pa finale na vrhu.
 * Nivoi 1–5 poglavlja imaju samo novo polje (i kristale), 6–10 miješaju sve do tada. Zadnji nivo od drugog
 * poglavlja je boss (lavina, `withBoss` u generatoru).
 *
 * Ciljeve za zvjezdice predloži bot (`suggestLudoGoals`): "igrač" je težak bot na mjestu 0, protiv botova nivoa.
 */
import { suggestLudoGoals as suggestLudoBotGoals, type LudoBotLevel } from '@peakspin/bots';
import { createRng } from '@peakspin/rng';
import { LudoRulesSchema, LUDO_DEFAULT_RULES, ludoLevelRules, mergeRules, type CampaignChapter, type CampaignGoal, type CampaignLevel, type LocalizedText, type LudoTrailField, type LudoTrailKind, type StoryScene } from '@peakspin/rules-schema';

const t = (bs: string, en: string): LocalizedText => ({ bs, en });
const say = (bs: string, en: string): StoryScene[number] => ({ text: t(bs, en) });
const show = (what: NonNullable<StoryScene[number]['show']>, bs: string, en: string): StoryScene[number] => ({ text: t(bs, en), show: what });

/** Polja na stazi: `ice3` = tri ledena polja zaredom, `lift` = žičara (skok 5–8 polja), `bridge2` = most za 2 prelaska. */
type Put = LudoTrailKind | 'ice2' | 'ice3' | 'bridge2' | 'bridge3' | 'bridge4';

/**
 * Raspored polja na stazi dužine `length`: polja idu ravnomjerno od 3. polja do 3 prije vrha, uz mali pomak iz id-a.
 * Žičara skače na prazno polje; nijedno polje se ne preklapa.
 */
export function trailFields(id: string, length: number, put: Put[]): LudoTrailField[] {
  const rng = createRng('ludo-campaign', id);
  const used = new Set<number>([0]);
  const out: LudoTrailField[] = [];
  const free = (a: number, n = 1) => a >= 2 && a + n - 1 <= length - 3 && Array.from({ length: n }, (_, k) => !used.has(a + k)).every(Boolean);
  const spot = (want: number, n = 1): number | null => {
    for (let d = 0; d < length; d++) for (const a of [want + d, want - d]) if (free(a, n)) return a;
    return null;
  };
  put.forEach((p, i) => {
    const want = Math.round(((i + 1) * (length - 2)) / (put.length + 1)) + rng.int(-1, 1);
    const run = p === 'ice2' ? 2 : p === 'ice3' ? 3 : 1;
    const at = spot(want, run);
    if (at === null) return;
    if (p === 'ice' || run > 1) {
      for (let k = 0; k < run; k++) {
        used.add(at + k);
        out.push({ at: at + k, kind: 'ice' });
      }
      return;
    }
    if (p === 'lift') {
      const to = spot(Math.min(length - 3, at + 5 + rng.int(0, 3)));
      if (to === null || to <= at) return;
      used.add(at);
      used.add(to);
      out.push({ at, kind: 'lift', to });
      return;
    }
    used.add(at);
    if (p.startsWith('bridge')) out.push({ at, kind: 'bridge', hold: p === 'bridge' ? 3 : Number(p.slice(6)) });
    else out.push({ at, kind: p as LudoTrailKind });
  });
  return out.sort((a, b) => a.at - b.at);
}

type Opp = { bots: number; level: LudoBotLevel };
const lv = (ch: string, i: number, name: LocalizedText, length: number, pieces: number, opp: Opp, put: Put[], extra: { fog?: number; bounce?: boolean } = {}): CampaignLevel => {
  const id = `ld-${ch}-${i}`;
  return { id, version: 1, name, rules: ludoLevelRules({ length, pieces, bots: opp.bots, level: opp.level, fields: trailFields(id, length, put), ...extra }), goals: [] };
};

const chapter = (id: string, name: LocalizedText, levels: CampaignLevel[], intro: StoryScene, outro: StoryScene, reward: CampaignChapter['reward']): CampaignChapter => ({ id, name, starsToUnlock: 0, intro, outro, levels, reward });
const first = (levels: CampaignLevel[], i: number, line: StoryScene[number]): CampaignLevel[] => levels.map((l, k) => (k === i ? { ...l, story: [line] } : l));
const MIX = say('Sad sve što si naučio, na jednoj stazi. Prije bacanja pogledaj šta te čeka.', 'Now everything you’ve learned, on one trail. Look at what’s ahead before you roll.');
const names = (bs: string, en: string) => Array.from({ length: 10 }, (_, i) => t(`${bs} ${i + 1}`, `${en} ${i + 1}`));

const E1: Opp = { bots: 1, level: 'easy' };
const M1: Opp = { bots: 1, level: 'medium' };
const E2: Opp = { bots: 2, level: 'easy' };
const M2: Opp = { bots: 2, level: 'medium' };
const H1: Opp = { bots: 1, level: 'hard' };
const M3: Opp = { bots: 3, level: 'medium' };
const H2: Opp = { bots: 2, level: 'hard' };

// 2. Šumski greben: odron (nazad 3) i kamp (siguran, tu se vraćaš)
const g = names('Greben', 'Ridge');
const greben = chapter(
  'sumski-greben',
  t('Šumski greben', 'The Forest Ridge'),
  first(
    [
      lv('greben', 1, g[0]!, 30, 2, E1, ['rockfall', 'rockfall']),
      lv('greben', 2, g[1]!, 32, 2, E1, ['rockfall', 'camp', 'rockfall']),
      lv('greben', 3, g[2]!, 32, 2, E1, ['camp', 'rockfall', 'crystal', 'rockfall', 'camp']),
      lv('greben', 4, g[3]!, 34, 2, M1, ['rockfall', 'camp', 'rockfall', 'rockfall', 'camp']),
      lv('greben', 5, g[4]!, 34, 2, M1, ['rockfall', 'crystal', 'camp', 'rockfall', 'crystal', 'rockfall']),
      lv('greben', 6, g[5]!, 36, 2, M1, ['camp', 'rockfall', 'crystal', 'rockfall', 'camp', 'rockfall']),
      lv('greben', 7, g[6]!, 36, 2, E2, ['rockfall', 'camp', 'crystal', 'rockfall', 'rockfall', 'camp']),
      lv('greben', 8, g[7]!, 38, 2, M1, ['rockfall', 'rockfall', 'camp', 'crystal', 'rockfall', 'camp', 'rockfall']),
      lv('greben', 9, g[8]!, 38, 2, E2, ['camp', 'rockfall', 'crystal', 'rockfall', 'camp', 'crystal', 'rockfall']),
      lv('greben', 10, g[9]!, 40, 2, M1, ['rockfall', 'camp', 'rockfall', 'crystal', 'rockfall', 'camp', 'rockfall']),
    ],
    1,
    show('ldCamp', 'Šator na stazi je kamp. Na kampu te niko ne može pojesti, a kad te pojedu, vraćaš se na najbliži kamp ispod.', 'A tent on the trail is a camp. Nobody can capture you on a camp, and when you’re captured you go back to the nearest camp below.'),
  ),
  [
    show('ldRock', 'Šumski greben! Vidiš one kamenčiće? To je odron: ko stane na njega, sklizne tri polja nazad.', 'The forest ridge! See those pebbles? That’s a rockfall: step on it and you slide three fields back.'),
    say('Ako ti nazad stoji svoja figura, sklizneš još niže. Gledaj gdje staješ.', 'If your own piece stands back there, you slide even lower. Watch where you step.'),
  ],
  [say('Greben je iza nas. Gore je hladnije: sljedeća je ledena padina.', 'The ridge is behind us. It’s colder up there: next is the icy slope.')],
  { coins: 200, xp: 100, hints: 2 },
);

// 3. Ledena padina: led (klizi naprijed dok ne dođe kraj leda)
const l = names('Padina', 'Slope');
const padina = chapter(
  'ledena-padina',
  t('Ledena padina', 'The Icy Slope'),
  first(
    [
      lv('padina', 1, l[0]!, 34, 2, M1, ['ice2', 'ice2']),
      lv('padina', 2, l[1]!, 36, 2, M1, ['ice3', 'camp', 'ice2']),
      lv('padina', 3, l[2]!, 36, 2, M1, ['ice2', 'crystal', 'ice3', 'camp']),
      lv('padina', 4, l[3]!, 38, 3, M1, ['ice3', 'camp', 'ice2', 'crystal', 'ice2']),
      lv('padina', 5, l[4]!, 38, 3, E2, ['ice2', 'crystal', 'ice3', 'camp', 'ice3']),
      lv('padina', 6, l[5]!, 40, 3, M1, ['camp', 'ice2', 'rockfall', 'crystal', 'ice3', 'camp', 'rockfall']),
      lv('padina', 7, l[6]!, 40, 3, E2, ['rockfall', 'ice3', 'camp', 'crystal', 'ice2', 'rockfall']),
      lv('padina', 8, l[7]!, 42, 3, M1, ['ice2', 'rockfall', 'camp', 'ice3', 'crystal', 'rockfall', 'camp']),
      lv('padina', 9, l[8]!, 42, 3, E2, ['camp', 'ice3', 'rockfall', 'crystal', 'ice2', 'camp', 'rockfall', 'crystal']),
      lv('padina', 10, l[9]!, 44, 3, M1, ['ice2', 'camp', 'rockfall', 'ice3', 'crystal', 'rockfall', 'camp', 'ice2']),
    ],
    5,
    MIX,
  ),
  [
    show('ldIce', 'Ledena padina! Stani na led i kliziš naprijed sve dok led ne prestane.', 'The icy slope! Step on ice and you slide forward until the ice ends.'),
    say('Led pomaže, ali ako na kraju klizanja stoji protivnik, pojedeš ga. A ako stoji tvoja figura, taj potez ne možeš igrati.', 'Ice helps, and if an opponent waits where you stop, you capture it. If your own piece is there, you can’t make that move.'),
  ],
  [say('Kakvo klizanje! Dalje vodi stari kameni most preko klanca.', 'What a slide! Next, an old stone bridge across the gorge.')],
  { coins: 220, xp: 110, hints: 2 },
);

// 4. Kameni most: most drži N prelazaka, pa postane rupa (ko stane u rupu, nazad na kamp)
const b = names('Most', 'Bridge');
const most = chapter(
  'kameni-most',
  t('Kameni most', 'The Stone Bridge'),
  first(
    [
      lv('most', 1, b[0]!, 36, 2, M1, ['camp', 'bridge4']),
      lv('most', 2, b[1]!, 38, 3, M1, ['camp', 'bridge3', 'crystal']),
      lv('most', 3, b[2]!, 38, 3, M1, ['bridge4', 'camp', 'bridge3']),
      lv('most', 4, b[3]!, 40, 3, E2, ['camp', 'bridge3', 'crystal', 'camp', 'bridge2']),
      lv('most', 5, b[4]!, 40, 3, M2, ['bridge4', 'camp', 'crystal', 'bridge3', 'camp']),
      lv('most', 6, b[5]!, 42, 3, M1, ['camp', 'ice2', 'bridge3', 'rockfall', 'crystal', 'camp', 'bridge3']),
      lv('most', 7, b[6]!, 42, 3, M2, ['rockfall', 'camp', 'bridge4', 'ice3', 'crystal', 'camp']),
      lv('most', 8, b[7]!, 44, 3, M1, ['camp', 'bridge3', 'ice2', 'rockfall', 'camp', 'crystal', 'bridge2']),
      lv('most', 9, b[8]!, 44, 3, M2, ['ice2', 'camp', 'bridge3', 'rockfall', 'crystal', 'camp', 'ice3']),
      lv('most', 10, b[9]!, 46, 3, M2, ['camp', 'rockfall', 'bridge3', 'ice2', 'camp', 'crystal', 'bridge3', 'rockfall']),
    ],
    5,
    MIX,
  ),
  [
    show('ldBridge', 'Kameni most je star. Svaki prelazak ga troši: kad izdrži svoje, sruši se i ostane rupa.', 'The stone bridge is old. Every crossing wears it down: when it has held its share, it collapses and leaves a hole.'),
    say('Ko stoji na mostu kad se sruši, ili poslije stane u rupu, pada nazad na kamp ispod. Preko rupe se može preskočiti.', 'Whoever stands on the bridge when it falls, or steps into the hole later, drops back to the camp below. You can still jump over the hole.'),
  ],
  [say('Prešli smo prije nego se srušio! Gore nas čeka žičara.', 'We crossed before it fell! Up ahead, a cable car is waiting.')],
  { coins: 240, xp: 120, hints: 2 },
);

// 5. Žičara: tačno na nju = skok naprijed
const z = names('Žičara', 'Cable car');
const zicara = chapter(
  'zicara',
  t('Žičara', 'The Cable Car'),
  first(
    [
      lv('zicara', 1, z[0]!, 40, 3, M1, ['lift', 'camp']),
      lv('zicara', 2, z[1]!, 42, 3, M1, ['camp', 'lift', 'crystal', 'lift']),
      lv('zicara', 3, z[2]!, 42, 3, M2, ['lift', 'camp', 'lift', 'crystal']),
      lv('zicara', 4, z[3]!, 44, 3, M2, ['camp', 'lift', 'crystal', 'lift', 'camp']),
      lv('zicara', 5, z[4]!, 44, 3, H1, ['lift', 'crystal', 'camp', 'lift', 'crystal']),
      lv('zicara', 6, z[5]!, 46, 3, M2, ['camp', 'lift', 'rockfall', 'ice2', 'crystal', 'bridge3', 'camp']),
      lv('zicara', 7, z[6]!, 46, 3, H1, ['lift', 'rockfall', 'camp', 'ice3', 'lift', 'crystal']),
      lv('zicara', 8, z[7]!, 48, 3, M2, ['camp', 'bridge3', 'lift', 'rockfall', 'crystal', 'camp', 'ice2']),
      lv('zicara', 9, z[8]!, 48, 3, H1, ['lift', 'camp', 'rockfall', 'crystal', 'ice2', 'lift', 'camp']),
      lv('zicara', 10, z[9]!, 50, 3, M2, ['camp', 'lift', 'rockfall', 'bridge3', 'crystal', 'ice3', 'camp', 'lift']),
    ],
    5,
    MIX,
  ),
  [
    show('ldLift', 'Žičara! Stani tačno na stanicu i kabina te odveze daleko naprijed.', 'A cable car! Land exactly on the station and the cabin carries you far ahead.'),
    say('Ako na gornjoj stanici stoji protivnik, pojedeš ga. Ako tvoja figura, kabina čeka.', 'If an opponent waits at the top station, you capture it. If it’s your own piece, the cabin waits.'),
  ],
  [say('Kakav pogled! Dalje su sedla gdje vjetar puše i magla pada.', 'What a view! Next come the saddles, where the wind blows and the fog rolls in.')],
  { coins: 260, xp: 130, hints: 2 },
);

// 6. Vjetrovita sedla: vjetar (gura na sljedeće prazno polje) i magla (dalje od 6 polja se ne vidi)
const v = names('Sedlo', 'Saddle');
const sedla = chapter(
  'vjetrovita-sedla',
  t('Vjetrovita sedla', 'The Windy Saddles'),
  first(
    first(
      [
        lv('sedla', 1, v[0]!, 44, 3, M2, ['wind', 'camp', 'wind']),
        lv('sedla', 2, v[1]!, 46, 3, M2, ['camp', 'wind', 'crystal', 'wind', 'camp']),
        lv('sedla', 3, v[2]!, 46, 3, M2, ['wind', 'camp', 'wind', 'crystal'], { fog: 6 }),
        lv('sedla', 4, v[3]!, 48, 4, M2, ['camp', 'wind', 'crystal', 'wind', 'camp', 'wind'], { fog: 6 }),
        lv('sedla', 5, v[4]!, 48, 4, H1, ['wind', 'crystal', 'camp', 'wind', 'crystal', 'wind'], { fog: 5 }),
        lv('sedla', 6, v[5]!, 50, 4, M2, ['camp', 'wind', 'lift', 'rockfall', 'crystal', 'ice2', 'camp']),
        lv('sedla', 7, v[6]!, 50, 4, H1, ['wind', 'bridge3', 'camp', 'lift', 'crystal', 'wind'], { fog: 6 }),
        lv('sedla', 8, v[7]!, 52, 4, M2, ['camp', 'rockfall', 'wind', 'ice3', 'crystal', 'camp', 'lift']),
        lv('sedla', 9, v[8]!, 52, 4, H2, ['wind', 'camp', 'lift', 'crystal', 'rockfall', 'wind', 'camp'], { fog: 6 }),
        lv('sedla', 10, v[9]!, 54, 4, M2, ['camp', 'wind', 'bridge3', 'rockfall', 'crystal', 'lift', 'ice2', 'camp', 'wind'], { fog: 5 }),
      ],
      2,
      show('ldFog', 'Pala je magla. Polja dalje od nekoliko koraka se ne vide dok ne priđeš.', 'The fog is down. Fields more than a few steps ahead stay hidden until you get closer.'),
    ),
    5,
    MIX,
  ),
  [
    show('ldWind', 'Vjetrovita sedla! Stani na vjetar i gurne te naprijed, na prvo polje gdje nema nijedne figure.', 'The windy saddles! Step on the wind and it pushes you forward to the first field with no piece on it.'),
    say('Vjetar nikoga ne jede: preleti preko svih i spusti te na prazno.', 'The wind captures no one: it carries you over everyone and sets you down on an empty field.'),
  ],
  [say('Još samo vrh. Tamo gore se igra do kraja: tri penjača, sve figure.', 'Only the summit is left. Up there it goes to the end: three climbers, every piece.')],
  { coins: 280, xp: 140, hints: 3 },
);

// 7. Vrh nad oblacima (finale): sve zajedno, tri bota, četiri figure, odskok od vrha na nekim nivoima
const p = names('Vrh', 'Summit');
const vrh = chapter(
  'vrh-nad-oblacima',
  t('Vrh nad oblacima', 'The Summit Above the Clouds'),
  first(
    [
      lv('vrh', 1, p[0]!, 52, 4, E2, ['camp', 'rockfall', 'ice2', 'crystal', 'bridge3', 'camp', 'lift', 'wind']),
      lv('vrh', 2, p[1]!, 54, 4, M2, ['camp', 'wind', 'rockfall', 'crystal', 'lift', 'camp', 'ice3', 'bridge3']),
      lv('vrh', 3, p[2]!, 54, 4, M3, ['rockfall', 'camp', 'lift', 'crystal', 'wind', 'ice2', 'camp', 'rockfall'], { bounce: true }),
      lv('vrh', 4, p[3]!, 56, 4, H2, ['camp', 'bridge3', 'crystal', 'wind', 'rockfall', 'camp', 'lift', 'ice2'], { fog: 6 }),
      lv('vrh', 5, p[4]!, 58, 4, M3, ['camp', 'ice3', 'lift', 'crystal', 'rockfall', 'wind', 'camp', 'bridge2', 'crystal'], { bounce: true }),
      lv('vrh', 6, p[5]!, 60, 4, M3, ['camp', 'rockfall', 'wind', 'lift', 'crystal', 'camp', 'ice2', 'bridge3', 'rockfall'], { fog: 6 }),
      lv('vrh', 7, p[6]!, 62, 4, H2, ['camp', 'lift', 'ice3', 'crystal', 'rockfall', 'camp', 'wind', 'bridge3', 'rockfall'], { bounce: true }),
      lv('vrh', 8, p[7]!, 64, 4, M3, ['camp', 'wind', 'rockfall', 'crystal', 'bridge3', 'camp', 'lift', 'ice2', 'crystal', 'rockfall'], { fog: 5 }),
      lv('vrh', 9, p[8]!, 66, 4, M3, ['camp', 'rockfall', 'lift', 'ice3', 'crystal', 'camp', 'wind', 'bridge3', 'rockfall', 'camp'], { bounce: true }),
      lv('vrh', 10, p[9]!, 70, 4, M3, ['camp', 'rockfall', 'ice2', 'lift', 'crystal', 'camp', 'wind', 'bridge3', 'rockfall', 'crystal', 'camp', 'lift'], { fog: 6, bounce: true }),
    ],
    2,
    say('Ovdje na vrh ne smiješ preletjeti: ko baci previše, odbije se od vrha i vrati nazad za višak.', 'Here you can’t overshoot the summit: roll too much and you bounce off it and back down by the extra.'),
  ),
  [
    show('ldTrail', 'Vrh nad oblacima! Ovdje je sve: odroni, led, mostovi, žičare, vjetar i magla.', 'The summit above the clouds! Everything is here: rockfalls, ice, bridges, cable cars, wind and fog.'),
    say('Tri penjača, po četiri figure. Ko prvi dovede sve na vrh, osvojio je planinu.', 'Three climbers, four pieces each. Whoever brings them all to the summit first has conquered the mountain.'),
  ],
  [say('Osvojio si planinu! Ja, Kremen, skidam kapu. Vidimo se na sljedećoj stazi.', 'You conquered the mountain! I, Flint, tip my hat. See you on the next trail.')],
  { coins: 400, xp: 200, hints: 3 },
);

/** Poglavlja 2–7 (prvo je ugrađeno u `LUDO_STARTER_CAMPAIGN`). */
export function ludoChapters(): CampaignChapter[] {
  return [greben, padina, most, zicara, sedla, vrh];
}

/** Boss nivo (zadnji u poglavlju od drugog): lavina svakih 5 krugova na zadnjih 6 polja ispod vrha. */
export const LUDO_BOSS = { trail: { avalanche: { every: 5, zone: 6 } } };

/** Ciljevi nivoa (★) iz bota (`suggestLudoGoals` u `@peakspin/bots`, isto u dashboardu). */
export function suggestLudoGoals(levelRules: Record<string, unknown>, runs: number, seed: string): { goals: CampaignGoal[]; summary: string[] } {
  return suggestLudoBotGoals(LudoRulesSchema.parse(mergeRules(LUDO_DEFAULT_RULES, levelRules)), runs, seed);
}
