import { z } from 'zod';
import { RoomRulesSchema, ruleSetSchema } from './common';
import { DEFAULT_ROOM } from './defaults';
import { m } from './meta';

/**
 * Ne ljuti se čovječe (PLAN A16.4, A16.8): igra na poteze za 2–4 igrača, 4 figure, jedna kocka.
 * Osnovna tabla je plus (krst od 40 polja); drugi oblici (krug, šestougao, planinska staza) dolaze kasnije
 * kroz `board.shape`, a engine radi sa opštim opisom table (`ludoBoard`).
 */
/**
 * Pojačanja iz "?" polja (PLAN A16.8 faza 4). Koristi se jedno po potezu:
 * - `shield`: izabrana figura na stazi se ne može pojesti do tvog sljedećeg poteza (prije ili poslije bacanja);
 * - `reroll`: poslije bacanja baciš ponovo (staro bacanje se ne igra);
 * - `exit`: prije bacanja izvedeš figuru iz kolibe na start bez šestice (jede ko tu stoji);
 * - `freeze`: prije bacanja izabrani protivnik preskače svoj sljedeći potez (ne isti igrač dva puta zaredom);
 * - `bomb`, `bed` (engine v6, 2026-12-16, Admir): u svom potezu postaviš bombu ili krevet na slobodno polje staze
 *   po izboru. Postavljena zamka radi kao obična (i na tvoje figure), ali se poslije ne obnavlja. Ne na planinskoj stazi;
 * - `extra` (v6): odigraj opet. Kad potez završi, bacaš još jednom. Ko je izvuče na "?" polju, odmah bira: iskoristi
 *   je (baca ponovo, npr. da pobjegne) ili je sačuva za kasnije (`pass`).
 */
export const LUDO_POWERS = ['shield', 'reroll', 'exit', 'freeze', 'bomb', 'bed', 'extra'] as const;
export type LudoPower = (typeof LUDO_POWERS)[number];
/** pojačanja do engine v5 (stara aplikacija: server tako ponovi Zabava partiju) */
export const LUDO_POWERS_V5 = ['shield', 'reroll', 'exit', 'freeze'] as const satisfies readonly LudoPower[];
/** pojačanja koja postavljaju zamku na polje */
export const LUDO_PLANT_POWERS = ['bomb', 'bed'] as const satisfies readonly LudoPower[];
/** nova pojačanja u engine v6 */
export const LUDO_V6_POWERS = ['bomb', 'bed', 'extra'] as const satisfies readonly LudoPower[];

/**
 * Zamke na stazi (2026-12-16, Admir: i u Klasiku, "treba malo i sreće"). Svi ih vide; zamka koja se aktivira
 * nestane i odmah nikne nova na drugom slobodnom polju (isti seed = ista polja):
 * - `bomb`: figura koja stane na bombu ide nazad u kolibu (kao pojedena);
 * - `bed`: figura koja stane na krevet zaspi i ne može se pomjeriti do kraja tvog sljedećeg poteza.
 * Figura pod štitom (Zabava) je zaštićena: zamka nestane, figuri se ništa ne desi.
 */
export const LUDO_TRAPS = ['bomb', 'bed'] as const;
export type LudoTrap = (typeof LUDO_TRAPS)[number];

/** koliko zamki jedne vrste stoji na tabli: sa 3–4 igrača jedna više (kad ih uopšte ima) */
export function ludoTrapCount(perKind: number, players: number): number {
  return perKind > 0 && players >= 3 ? perKind + 1 : perKind;
}

/**
 * Polja planinske staze (kampanja Planinska staza, PLAN A16.8 faza 6). Polje 0 (polazak) je uvijek kamp.
 * - `camp`: sigurno polje (više figura, i tuđih, bez jedenja); pojedena figura se vraća na zadnji kamp ispod sebe;
 * - `rockfall`: odron, figura sklizne 3 polja nazad;
 * - `ice`: led, figura klizi naprijed dok ne stane na polje bez leda;
 * - `bridge`: most koji izdrži `hold` prelazaka, pa je rupa (ko stane na nju ili stoji na mostu kad pukne, pada do kampa);
 * - `lift`: žičara, figura koja stane tačno na nju odveze se na polje `to`;
 * - `wind`: vjetar gurne figuru na sljedeće slobodno polje;
 * - `crystal`: kristal, prva figura koja stane na njega ga uzme (cilj za zvjezdicu).
 */
export const LUDO_TRAIL_FIELDS = ['camp', 'rockfall', 'ice', 'bridge', 'lift', 'wind', 'crystal'] as const;
export type LudoTrailKind = (typeof LUDO_TRAIL_FIELDS)[number];

export const LudoTrailFieldSchema = z.object({
  at: z.number().int().min(1).max(99).meta(m('Polje', 'Field', { helpBs: 'Broj polja na stazi (0 = polazak).', helpEn: 'Field number on the trail (0 = trailhead).' })),
  kind: z.enum(LUDO_TRAIL_FIELDS).meta(m('Vrsta', 'Kind')),
  /** žičara: polje na koje vozi (dalje od `at`) */
  to: z.number().int().min(1).max(99).optional().meta(m('Žičara vozi do', 'Lift goes to', { helpBs: 'Samo za žičaru.', helpEn: 'Lift only.' })),
  /** most: koliko prelazaka izdrži */
  hold: z.number().int().min(1).max(12).optional().meta(m('Most izdrži prelazaka', 'Bridge holds crossings', { unit: 'count', helpBs: 'Samo za most.', helpEn: 'Bridge only.' })),
});
export type LudoTrailField = z.infer<typeof LudoTrailFieldSchema>;

export const LudoRulesSchema = z.object({
  board: z.object({
    shape: z.enum(['plus', 'trail']).meta(
      m('Oblik table', 'Board shape', {
        helpBs: 'Plus je klasičan krst od 40 polja. trail = planinska staza iz kampanje (svi kreću odozdo i utrkuju se do vrha).',
        helpEn: 'Plus is the classic cross with 40 fields. trail = the campaign mountain trail (everyone starts at the bottom and races to the summit).',
        lockedInRanked: true,
      }),
    ),
  }),

  pieces: z.object({
    count: z.number().int().min(1).max(4).meta(m('Figura po igraču', 'Pieces per player', { unit: 'count', lockedInRanked: true })),
  }),

  start: z.object({
    exitOn: z.enum(['six', 'oneOrSix']).meta(
      m('Izlazak iz kolibe', 'Leaving the base', {
        helpBs: 'Koji broj izvodi figuru iz kolibe na startno polje.',
        helpEn: 'Which roll brings a piece out of the base onto the start field.',
        lockedInRanked: true,
      }),
    ),
    threeTries: z.boolean().meta(
      m('Tri bacanja kad nema figure na stazi', 'Three tries with no piece out', {
        helpBs: 'Ko nema nijednu figuru koja se može pomjeriti, baca do tri puta da dobije izlazak.',
        helpEn: 'A player with no movable piece rolls up to three times to get out.',
        lockedInRanked: true,
      }),
    ),
    mustExit: z.boolean().meta(
      m('Izlazak je obavezan', 'Must leave the base', {
        helpBs: 'Kad bacanje izvodi figuru, a start je slobodan, igrač mora izvesti figuru.',
        helpEn: 'When the roll can bring a piece out and the start is free, the player must do it.',
      }),
    ),
    mustClearStart: z.boolean().meta(
      m('Start se mora osloboditi', 'Must clear the start', {
        helpBs: 'Dok su figure u kolibi, figura na svom startu mora prva krenuti (ako može).',
        helpEn: 'While pieces wait in the base, a piece on its own start must move first (if it can).',
      }),
    ),
  }),

  dice: z.object({
    sixAgain: z.boolean().meta(m('Šestica baca ponovo', 'Six rolls again', { lockedInRanked: true })),
    sixLimit: z
      .number()
      .int()
      .min(0)
      .max(5)
      .meta(
        m('Najviše šestica zaredom', 'Max sixes in a row', {
          unit: 'count',
          helpBs: 'Poslije ovoliko šestica zaredom igrač odigra zadnju i potez ide dalje. 0 = bez ograničenja: baca se dok god pada šestica (zadano od engine v6).',
          helpEn: 'After this many sixes in a row the player moves once more and the turn passes. 0 = no limit: roll again as long as you get a six (default since engine v6).',
          lockedInRanked: true,
        }),
      ),
  }),

  capture: z.object({
    mustCapture: z.boolean().meta(
      m('Jedenje je obavezno', 'Capturing is mandatory', {
        helpBs: 'Kad igrač može pojesti tuđu figuru, mora.',
        helpEn: 'When a player can capture, they must.',
      }),
    ),
    safeStart: z.boolean().meta(
      m('Startna polja su sigurna', 'Start fields are safe', {
        helpBs: 'Figura na svom startnom polju ne može biti pojedena.',
        helpEn: 'A piece on its own start field cannot be captured.',
      }),
    ),
  }),

  home: z.object({
    exactRoll: z.boolean().meta(
      m('Tačan broj za kućicu', 'Exact roll into the home', {
        helpBs: 'Isključeno: veći broj staje na zadnje slobodno mjesto u kućici.',
        helpEn: 'Off: a larger roll stops at the last free home spot.',
      }),
    ),
    jumpInHome: z.boolean().meta(
      m('Preskakanje u kućici', 'Jumping inside the home', {
        helpBs: 'Smije li figura u kućici preskočiti svoju figuru.',
        helpEn: 'Whether a piece in the home may jump over its own piece.',
      }),
    ),
  }),

  turn: z.object({
    timeSec: z
      .number()
      .int()
      .min(0)
      .max(120)
      .meta(
        m('Sat poteza', 'Turn timer', {
          unit: 's',
          helpBs: 'Kad istekne, igra se sam zadani potez. 0 = bez sata.',
          helpEn: 'When it runs out, a default move is played. 0 = no timer.',
        }),
      ),
  }),

  end: z.object({
    mode: z.enum(['firstFinish', 'ranking']).meta(
      m('Kraj partije', 'Game end', {
        helpBs: 'firstFinish: prvi koji dovede sve figure pobjeđuje i partija staje. ranking: igra se dok svi osim jednog ne završe.',
        helpEn: 'firstFinish: the first to bring all pieces home wins and the game stops. ranking: play until all but one finish.',
      }),
    ),
  }),

  /**
   * Zabava (PLAN A16.8 faza 4): zlatna "?" polja na stazi. Figura koja stane na "?" uzme pojačanje u džep;
   * na mjesto uzetog polja odmah nikne novo (isti seed = ista polja). Rangirano je uvijek bez ovoga.
   */
  powers: z
    .object({
      enabled: z.boolean().meta(m('Zabava: "?" polja i pojačanja', 'Fun: "?" fields and power-ups', { helpBs: 'Figura koja stane na "?" polje dobije pojačanje u džep.', helpEn: 'A piece that stops on a "?" field gets a power-up in the pocket.', lockedInRanked: true })),
      fields: z.number().int().min(1).max(8).meta(m('"?" polja na tabli', '"?" fields on the board', { unit: 'count', helpBs: 'Koliko "?" polja stoji na stazi u isto vrijeme.', helpEn: 'How many "?" fields are on the track at the same time.' })),
      every: z
        .number()
        .int()
        .min(0)
        .max(12)
        .default(3)
        .meta(
          m('Novo "?" polje svakih n poteza', 'New "?" field every n turns', {
            unit: 'count',
            helpBs: 'Partija počinje sa jednim "?" poljem, pa svakih n poteza nikne još jedno dok ih ne bude koliko piše gore (uzeto se ne vraća odmah). 0 = sva od početka i uzeto odmah nikne ponovo (prije engine v7).',
            helpEn: 'The game starts with one "?" field, then a new one appears every n turns up to the number above (a taken one does not come back at once). 0 = all from the start and a taken one reappears at once (before engine v7).',
          }),
        ),
      pocket: z.number().int().min(1).max(3).meta(m('Mjesta u džepu', 'Pocket size', { unit: 'count', helpBs: 'Sa punim džepom figura ne uzima "?" polje (ono ostaje).', helpEn: 'With a full pocket the piece leaves the "?" field where it is.' })),
      list: z
        .array(z.enum(LUDO_POWERS))
        .min(1)
        .meta(m('Pojačanja', 'Power-ups', { helpBs: 'shield = štit figuri do tvog sljedećeg poteza, reroll = baci ponovo, exit = izvedi figuru bez šestice, freeze = protivnik preskače potez, bomb / bed = postavi bombu / krevet na slobodno polje, extra = još jedno bacanje poslije poteza.', helpEn: 'shield = a piece is safe until your next turn, reroll = roll again, exit = bring a piece out without a six, freeze = an opponent skips a turn, bomb / bed = place a bomb / bed on a free field, extra = one more roll after your turn.' })),
    })
    .default({ enabled: false, fields: 4, every: 3, pocket: 2, list: [...LUDO_POWERS] })
    .meta(m('Zabava', 'Fun')),

  /** Zamke na stazi (bomba i krevet), samo na plus tabli; staza iz kampanje ima svoja polja. */
  traps: z
    .object({
      enabled: z.boolean().meta(m('Zamke: bomba i krevet', 'Traps: bomb and bed', { helpBs: 'Bomba vrati figuru u kolibu, krevet je uspava za tvoj sljedeći potez.', helpEn: 'A bomb sends the piece back to its base, a bed puts it to sleep for your next turn.', lockedInRanked: true })),
      bombs: z.number().int().min(0).max(4).meta(m('Bombe na tabli', 'Bombs on the board', { unit: 'count', helpBs: 'Sa 3–4 igrača jedna više.', helpEn: 'One more with 3–4 players.', lockedInRanked: true })),
      beds: z.number().int().min(0).max(4).meta(m('Kreveti na tabli', 'Beds on the board', { unit: 'count', helpBs: 'Sa 3–4 igrača jedan više.', helpEn: 'One more with 3–4 players.', lockedInRanked: true })),
      every: z
        .number()
        .int()
        .min(0)
        .max(12)
        .default(4)
        .meta(
          m('Nova zamka svakih n poteza', 'New trap every n turns', {
            unit: 'count',
            helpBs: 'Tabla počinje bez zamki, pa svakih n poteza nikne bomba ili krevet dok ih ne bude koliko piše gore (aktivirana se ne vraća odmah). 0 = sve od početka i aktivirana odmah nikne ponovo (prije engine v7).',
            helpEn: 'The board starts without traps, then a bomb or a bed appears every n turns up to the numbers above (a triggered one does not come back at once). 0 = all from the start and a triggered one reappears at once (before engine v7).',
            lockedInRanked: true,
          }),
        ),
    })
    .default({ enabled: true, bombs: 1, beds: 1, every: 4 })
    .meta(m('Zamke', 'Traps')),

  /**
   * Planinska staza (kampanja, faza 6): važi samo uz `board.shape = 'trail'`. Staza ima `length` polja (0 = polazak,
   * kamp), vrh je polje `length` i prima sve figure, ali samo tačnim brojem (ili se višak odbije nazad, `bounce`).
   */
  trail: z
    .object({
      length: z.number().int().min(12).max(99).meta(m('Dužina staze', 'Trail length', { unit: 'count', helpBs: 'Broj polja do vrha.', helpEn: 'Number of fields up to the summit.' })),
      fields: z.array(LudoTrailFieldSchema).max(80).meta(m('Posebna polja', 'Special fields')),
      bounce: z.boolean().meta(m('Višak se odbije od vrha', 'Overshoot bounces back', { helpBs: 'Uključeno: prevelik broj ide do vrha pa nazad. Isključeno: potez ne može.', helpEn: 'On: a roll that is too big goes to the summit and back. Off: the move is not possible.' })),
      fog: z.number().int().min(0).max(20).meta(m('Magla', 'Fog', { unit: 'count', helpBs: 'Vide se samo polja do ovoliko ispred tvoje najdalje figure. 0 = bez magle.', helpEn: 'Only fields up to this far ahead of your leading piece are visible. 0 = no fog.' })),
      avalanche: z
        .object({
          every: z.number().int().min(0).max(30).meta(m('Lavina svakih krugova', 'Avalanche every rounds', { unit: 'count', helpBs: '0 = bez lavine (boss).', helpEn: '0 = no avalanche (boss).' })),
          zone: z.number().int().min(1).max(30).meta(m('Zona lavine (polja ispod vrha)', 'Avalanche zone (fields below the summit)', { unit: 'count' })),
        })
        .meta(m('Lavina', 'Avalanche')),
    })
    .default({ length: 40, fields: [], bounce: false, fog: 0, avalanche: { every: 0, zone: 6 } })
    .meta(m('Planinska staza', 'Mountain trail')),

  /** protivnici u kampanji (broj botova i težina); brza igra i soba ih biraju same */
  opponents: z
    .object({
      count: z.number().int().min(1).max(3).meta(m('Broj botova', 'Number of bots', { unit: 'count' })),
      level: z.enum(['easy', 'medium', 'hard']).meta(m('Težina botova', 'Bot difficulty')),
    })
    .default({ count: 1, level: 'medium' })
    .meta(m('Protivnici u kampanji', 'Campaign opponents')),

  /** soba na poteze (faza 3): 2–4 mjesta; prazna mjesta mogu popuniti botovi (postavke sobe) */
  room: RoomRulesSchema,
});

export type LudoRules = z.infer<typeof LudoRulesSchema>;
export type LudoBoardShape = LudoRules['board']['shape'];

/**
 * Klasična pravila: plus, 4 figure, izlazak na 6, šestica baca ponovo (najviše 3), tri bacanja, sat 15 s.
 * Izlazak i oslobađanje starta nisu obavezni (Admir 2026-12-16): kad ima više poteza, igrač bira sam.
 */
export const LUDO_DEFAULT_RULES: LudoRules = {
  board: { shape: 'plus' },
  pieces: { count: 4 },
  start: { exitOn: 'six', threeTries: true, mustExit: false, mustClearStart: false },
  dice: { sixAgain: true, sixLimit: 0 },
  capture: { mustCapture: false, safeStart: false },
  home: { exactRoll: true, jumpInHome: false },
  turn: { timeSec: 15 },
  end: { mode: 'ranking' },
  powers: { enabled: false, fields: 4, every: 3, pocket: 2, list: [...LUDO_POWERS] },
  traps: { enabled: true, bombs: 1, beds: 1, every: 4 },
  trail: { length: 40, fields: [], bounce: false, fog: 0, avalanche: { every: 0, zone: 6 } },
  opponents: { count: 1, level: 'medium' },
  room: { ...DEFAULT_ROOM, maxPlayers: 4, reconnectGraceSec: 60 },
};

/** Solo protiv botova i Zen: bez sata poteza. */
export const LUDO_SOLO_RULES: LudoRules = { ...LUDO_DEFAULT_RULES, turn: { timeSec: 0 } };

/**
 * Zabava: klasična pravila sa "?" poljima i pojačanjima. Stara lista bez bombe i kreveta (pravila snimljena
 * prije v6, npr. RuleSet u bazi) dobije i njih.
 */
export function withLudoPowers(r: LudoRules, on = true): LudoRules {
  const list = r.powers.list.some((p) => (LUDO_V6_POWERS as readonly string[]).includes(p)) ? r.powers.list : [...r.powers.list, ...LUDO_V6_POWERS];
  return { ...r, powers: { ...r.powers, enabled: on, list } };
}

/** Pojačanja kao do engine v5 (bez bombe, kreveta i Odigraj opet): server tako provjeri Zabava partiju stare aplikacije. */
export function withLudoPowersV5(r: LudoRules): LudoRules {
  return { ...r, powers: { ...r.powers, list: r.powers.list.filter((p) => !(LUDO_V6_POWERS as readonly string[]).includes(p)) } };
}

/** Zamke uključene / isključene (postavka sobe; stare solo partije bez zamki server provjeri sa `false`). */
export function withLudoTraps(r: LudoRules, on = true): LudoRules {
  return { ...r, traps: { ...r.traps, enabled: on } };
}

/** Soba (online i LAN): klasična pravila sa satom poteza 15 s. */
export const LUDO_RACE_RULES: LudoRules = LUDO_DEFAULT_RULES;

/**
 * Kampanja (Planinska staza) zadržava najviše 3 šestice zaredom i "?" polja odmah od početka (v6):
 * nivoi i pragovi zvjezdica su računati tako.
 */
export const LUDO_CAMPAIGN_RULES: LudoRules = withLudoGrowOff({ ...LUDO_DEFAULT_RULES, dice: { ...LUDO_DEFAULT_RULES.dice, sixLimit: 3 } });

/** "?" polja i zamke sve od početka i odmah se obnavljaju (do engine v7): server tako provjeri partiju starije aplikacije. */
export function withLudoGrowOff(r: LudoRules): LudoRules {
  return { ...r, powers: { ...r.powers, every: 0 }, traps: { ...r.traps, every: 0 } };
}

/** Pravila kao prije engine v6 (najviše 3 šestice zaredom): server tako provjeri partiju starije aplikacije. */
export function withLudoSixLimit3(r: LudoRules): LudoRules {
  return { ...r, dice: { ...r.dice, sixLimit: 3 } };
}

export const LudoRuleSetSchema = ruleSetSchema('ludo', LudoRulesSchema);

/** Mjesta za stolom po broju igrača: dva sjede jedan naspram drugog (zelena i žuta). */
export function ludoColors(n: number): number[] {
  return n <= 2 ? [0, 2] : n === 3 ? [0, 1, 2] : [0, 1, 2, 3];
}

/**
 * Rang lista Ne ljuti se (PLAN A16.8 faza 5, Admir 2026-12-15): ZBIR bodova u periodu, ne najbolja partija.
 * Bodovi partije: za svakog protivnika koji je završio iza tebe, po težini (lak bot 5, srednji 10, težak 15, čovjek 15).
 * Pobjeda protiv tri teška bota = 45. Samo Klasik (bez "?" polja) ide na listu.
 */
export const LUDO_POINTS = { easy: 5, medium: 10, hard: 15, human: 15 } as const;
export type LudoOpponentKind = keyof typeof LUDO_POINTS;

/** `places[seat]` = plasman (1 = prvi), `kinds[seat]` = ko sjedi na mjestu. */
export function ludoPoints(places: readonly number[], kinds: readonly LudoOpponentKind[], seat: number): number {
  const mine = places[seat];
  if (!mine) return 0;
  let sum = 0;
  for (let i = 0; i < places.length; i++) if (i !== seat && (places[i] ?? 0) > mine) sum += LUDO_POINTS[kinds[i] ?? 'human'];
  return sum;
}

/**
 * Kampanja Planinska staza (faza 6): osnova svakog nivoa (staza, bez sata poteza, prvi na vrhu pobjeđuje,
 * polazak je kamp pa se start ne mora osloboditi). `patch` = izmjena nivoa (staza, figure, protivnici ...).
 */
export const LUDO_TRAIL_PATCH = {
  board: { shape: 'trail' },
  turn: { timeSec: 0 },
  end: { mode: 'firstFinish' },
  start: { mustClearStart: false },
  traps: { enabled: false },
} as const;

export function ludoTrailRules(patch: Partial<{ [K in keyof LudoRules]: Partial<LudoRules[K]> }> = {}): LudoRules {
  // staza ima svoja polja, zamke sa plus table su isključene
  // staza zadržava 3 šestice zaredom (nivoi i pragovi zvjezdica su računati tako)
  const base: LudoRules = { ...withLudoGrowOff(LUDO_SOLO_RULES), dice: { ...LUDO_SOLO_RULES.dice, sixLimit: 3 }, board: { shape: 'trail' }, end: { mode: 'firstFinish' }, start: { ...LUDO_SOLO_RULES.start, mustClearStart: false }, traps: { ...LUDO_SOLO_RULES.traps, enabled: false, every: 0 } };
  const out = { ...base } as Record<string, unknown>;
  for (const [k, v] of Object.entries(patch)) out[k] = { ...(base as unknown as Record<string, object>)[k], ...(v as object) };
  return out as LudoRules;
}

/**
 * Bodovi nivoa kampanje (najbolji rezultat na mapi): pobjeda 500, svaka figura na vrhu 50, kristal 25,
 * pojedena tuđa figura 10. Isto računa i aplikacija.
 */
export function ludoCampaignScore(r: { places: number[]; home: number[]; stats: { captures: number; crystals?: number }[] }): number {
  const me = r.stats[0];
  return (r.places[0] === 1 ? 500 : 0) + (r.home[0] ?? 0) * 50 + (me?.crystals ?? 0) * 25 + (me?.captures ?? 0) * 10;
}
