# PeakSpin: engine i šema pravila

> Verzija 0.2, 2026-11-24. Nastavak na [PLAN.md](../PLAN.md) (Pravilnik v1 + sinhronizovane runde).
> Oba enginea su implementirana i testirana (52 testa). Duel na poteze je izbačen: Spin Yamb multiplayer igra sinhronizovane runde.

## 1. Paketi

| Paket | Šta sadrži | Status |
|---|---|---|
| `@peakspin/rng` | Seeded PRNG (cyrb128 + sfc32), `createRng(seed, ...labele)`, `shuffle`, `weighted`, `generateSeed` | ✅ gotovo |
| `@peakspin/rules-schema` | Zod šeme: pravila obje igre, Peaks layout, RuleSet omotač, ciljanje, default pravila, `resolveRuleSet`, `compileLayout` | ✅ gotovo |
| `@peakspin/engine-core` | `GameEngine` interfejs, `ActionResult`, `Replay`, `verifyReplay` | ✅ gotovo |
| `@peakspin/engine-peaks` | Tipovi, karte, čista pravila, kompletan engine (`applyAction` sa svim akcijama, pomagalima, bonusima) | ✅ gotovo |
| `@peakspin/engine-spinyamb` | Tipovi, kombinacije, RNG rolni, bodovanje, hold, tajmer runde, kompletan engine, **sinhronizovane runde** (`sync.ts`) | ✅ gotovo |
| `@peakspin/engine-blockfit` | Slagalica (PLAN A17): tabla 8 × 8, ladica od 3 komada, red i kolona se čiste, prepreke i boosteri | ✅ faza 5 |
| `@peakspin/bots` | Bot za obje igre (simulator u adminu, testovi, kasnije solo protivnik) | ✅ gotovo |

Paketi su kopirani u svaki repozitorij koji ih koristi (`app/packages`, `backend/packages`, `dashboard/packages`) i kopije moraju biti iste
(server odigra replay svojim engineom). Poslije izmjene: `pnpm shared:push` (kopira u susjedne foldere), provjera: `pnpm shared:check`.

Komande (u `backend/`, uz `pnpm install`; `typecheck`, `test` i `gen:json` rade i u `app/`):

```bash
pnpm typecheck        # tsc za pakete, testove i skripte
pnpm test             # node:test (paketi + testovi repozitorija)
pnpm simulate         # bot odigra po 1000 partija i ispiše statistiku
pnpm gen:json         # packages/docs/examples/*.json i packages/docs/schema/*.json iz šema
pnpm convert:levels   # nivoi iz ../../testsolitarie → packages/docs/examples/layouts
```

Paketi su "source-only" (`main: src/index.ts`). Metro (RN), Next.js i tsx ih direktno kompajliraju, pa nema build koraka.

## 2. Osnovna pravila za engine

1. **Čist TypeScript**: bez React/RN importa, bez mreže, bez `Date.now()`, bez `Math.random()`.
2. **Deterministički**: `(pravila, seed, setup, akcije)` uvijek daje isto stanje. Na tome stoje multiplayer, replay i anti-cheat.
3. **Nepromjenjivo stanje**: `applyAction` vraća novo stanje i listu **događaja**. UI animira događaje, a ne poredi stanja.
4. **Vrijeme samo kroz akcije**: svaka akcija nosi `at` (ms od početka meča). Server ili host periodično šalje `tick`, a klijent ga simulira lokalno za glatki tajmer.
5. **Pogrešan potez ≠ odbijena akcija**:
   - Dodir na slobodnu kartu koja ne odgovara je **ispravna akcija sa kaznom** (`wrongTap`) i ulazi u replay.
   - Dodir na pokrivenu ili zaključanu kartu se **odbija** (`ok: false`), stanje se ne mijenja i UI samo "trese" kartu.
6. **Stanje je JSON**. Online i LAN šalju samo akcije i događaje. Puno stanje se šalje samo kad se igrač ponovo spoji.

```ts
interface GameEngine<Rules, Setup, State, Action, Event, Result> {
  gameId: string;
  engineVersion: number;               // ide u replay; mijenja se sa logikom
  createGame({ rules, seed, setup }): State;
  applyAction(state, action): { ok: true; state; events } | { ok: false; state; error };
  getLegalActions(state): Action[];    // korisni potezi (bez wrongTap): hint, bot, "nema poteza"
  getResult(state): Result | null;
}
```

## 3. RNG i seed

- **Online**: seed meča generiše server (`generateSeed()`, 128 bita). **LAN/hotspot**: generiše ga domaćin, pa je meč `unverified` (vidi PLAN B2).
- Svaki slučajni proces ima **svoj tok** izveden iz seeda, pa jedan ne pomjera drugi:

| Tok | Poziv |
|---|---|
| Peaks miješanje | `createRng(seed, 'peaks', 'deal')` |
| Spin Yamb, rolna `r`, njena `k`-ta vrtnja | `createRng(seed, 'spinyamb', streamKey, 'reel', r, k)` |

- **Fer Spin Yamb**: ishod zavisi samo od rolne i rednog broja **njene** vrtnje. Igrači sa istim seedom koji donesu iste odluke dobiju iste ishode.
  - U utrci, izazovu i turniru svi imaju `streamKey = 'shared'`.
  - Tuđe rolne se ne vide uživo (samo traka napretka), pa zajednički tok ne otkriva buduće ishode.

## 4. Pravila (rules-schema)

### 4.1 RuleSet omotač
Pravila se ne čuvaju "golа", nego u verzionisanom omotaču:

```jsonc
{
  "id": "rs_peaks_default", "game": "peaks", "version": 3, "status": "published",
  "name": "Peaks – standard",
  "target": { "type": "global" },                 // | modes | event | groupPreset
  "validFrom": "2026-12-01T00:00:00Z",            // opciono
  "rulesHash": "sha256…",                          // ide u replay
  "rules": { /* PeaksRules */ }
}
```

- **Izbor pravila za meč** (`resolveRuleSet`): samo `published` i važeći u trenutku starta meča.
  - Pobjeđuje najspecifičniji target: `event` > `groupPreset` > `modes` > `global`.
  - Kod istog nivoa pobjeđuje veća verzija.
- **Objavljena verzija se ne mijenja.** Izmjena znači novu verziju. Meč pamti `ruleSetId + version + rulesHash`.
- **Admin grupe** vidi samo RuleSetove sa `target.type = 'groupPreset'` i bira jedan (Pravilnik v1, tačka 14).

### 4.2 Admin forme
Svako polje u šemi nosi metapodatke (`label.bs/en`, `help`, `unit`, `lockedInRanked`). `pnpm gen:json` pravi **JSON Schema** (`packages/docs/schema/*.schema.json`) iz koje admin automatski crta forme:

```json
"limitSec": {
  "type": "integer", "minimum": 10, "maximum": 1800,
  "title": "Time limit",
  "label": { "bs": "Trajanje partije", "en": "Time limit" },
  "unit": "s",
  "lockedInRanked": true
}
```

- `lockedInRanked: true` znači da u rangiranim i turnirskim RuleSetovima admin ne može mijenjati to polje mimo standarda, radi fer igre (broj špilova, vrijeme, broj rolni…).
- Validacija koja ide preko više polja (npr. "dužina `penaltyPercentByRoll` = `maxRolls`") je u `superRefine`. Admin dobija tačan `path` greške i obilježi polje.

### 4.3 Peaks pravila: polja i default vrijednosti

| Grupa | Polje | Default |
|---|---|---|
| deck | `deckCount`, `aceWraps` | 1, true |
| play | `pilePriority`, `wrongTapPenalty`, `wrongTapBreaksStreak`, `scoreFloor` | 1, 1000, false, 0 |
| secondPile | `enabled`, `streakTrigger`, `repeat` | true, 3, true |
| scoring | `cardPoints` (A..K), `streakCapEnabled`, `streakMultiplierCap` | 2–9: ×100, 10/J/Q 1000, A 1100, K 1400; true; 10 |
| endBonus | `onlyWhenCleared`, `timeBonusEnabled`, `timeBonusPerSecond`, `deckBonusEnabled`, `deckCardBonus` | true, true, 500, true, 1000 |
| keys | `keyCountsForStreak`, `keyBreaksStreak` | false, false |
| time | `limitSec` | 120 |
| boosters | `enabled`, `maxPerMatch{undo,addTime,wildToPile,peekDeck}`, `addTimeSec`, `peekCount` | false, po 1, 15, 3 |
| race | `endMode` | `timer` |
| golf | `aceWraps`, `secondPile` (samo rasporedi sa `variant: golf`) | false, false |
| pyramid | `kingAlone`, `pairWithPile`, `redeals` (samo `variant: pyramid`) | true, true, 1 |
| mahjong | `pairPoints`, `specialPairPoints`, `comboWindowSec`, `shuffles`, `shufflePenalty`, `limitSec` (samo `variant: mahjong`) | 1000, 2000, 6, 2, 2000, 360 |
| obstacles | `bombEndsGame`, `bombPenalty`, `goldPoints`, `clockSec`, `wildCountsForStreak` (prepreke iz rasporeda, A1.11) | false, 3000, 2000, 10, true |
| room | `minPlayers`, `maxPlayers`, `reconnectGraceSec`, `leaveCountsAsLoss` | 2, 6, 30, true |

`golf`, `pyramid`, `mahjong` i `obstacles` imaju `.default(...)` u šemi, pa stara pravila (bez tih grupa) i dalje prolaze i dobiju defaulte.

Pun primjer: `packages/docs/examples/peaks.rules.default.json`.

### 4.4 Spin Yamb pravila: polja i default vrijednosti

| Grupa | Polje | Default |
|---|---|---|
| reels | `count`, `symbols[]{id,name,asset,weight}`, `wild{enabled,weight,asset}` | 5, 6 simbola (težina 1), wild isključen |
| rolls | `maxRolls`, `penaltyPercentByRoll` | 3, [0, 30, 50] |
| hold | `enabled`, `maxHeldReels`, `lockAfterTurns` | true, 5, 0 (isključeno) |
| combinations | lista `{id, name, type, points, enabled, count?, symbolId?}` | 12 kombinacija iz prototipa |
| rounds | `count`, `goalBase`, `goalIncreasePercent`, `failEndsGame`, `goalEndsRound`, `noOptionsEndsRound`, `allGoalsBonusEnabled`, `allGoalsBonus` | 5, 200.000, [0,25,80,130,180], false, true, true, true, 500.000 |
| timer | `roundSec`, `startsOn`, `timeBonusPerSecond` | 30, firstSpin (solo) / roundStart (multiplayer), 10.000 |
| sync | `countdownSec`, `intermissionSec`, `startWhenAllReady`, `placementPointsEnabled`, `placementPoints` | 3, 10, true, false, [6, 4, 3, 2, 1, 0] |
| room | kao Peaks | 2, 6, 30, true |

Tipovi kombinacija (admin može dodavati nove instance, ali ne nove tipove bez koda):

| type | parametri | uslov |
|---|---|---|
| `ofAKind` | `count`, opciono `symbolId` | najmanje `count` istih (tog simbola) |
| `fullHouse` | – | grupa od 3 + grupa od 2 različita simbola (5 istih **nije** ful) |
| `allDifferent` | – | sve rolne različite (kenta) |
| `chance` | – | uvijek (džoker) |

Wild (samo eventi) zamjenjuje bilo koji simbol u svim tipovima.

Primjeri: `packages/docs/examples/spinyamb.rules.default.json` (solo) i `spinyamb.rules.multiplayer.json` (tajmer od početka runde).

## 5. Peaks layout

Koordinate su u **kartama** (1 = širina/visina karte), korak 0.5, a `z` je sloj.

```jsonc
{
  "id": "primjer-kljuc", "version": 1,
  "name": { "bs": "Primjer sa ključem", "en": "Key example" },
  "variant": "tripeaks",                   // tripeaks | golf | pyramid | mahjong (bez polja = tripeaks)
  "pools": ["campaign", "quick"], "campaignOrder": 3,
  "stars": [20000, 45000, 80000],          // opciono, za kampanju
  "tiles": [
    { "id": "t26", "kind": "card", "x": 3.5, "y": 3.5, "z": 0, "coveredBy": ["t38", "t39", "t40"] },
    { "id": "t32", "kind": "key",  "x": 1.5, "y": 5.5, "z": 0, "coveredBy": ["t42", "t47", "t48"] },
    { "id": "t44", "kind": "card", "x": 4,   "y": 5,   "z": 1, "lockedByKey": "t32", "coveredBy": [] }
  ]
}
```

- **Editor radi bez `coveredBy`** (`PeaksLayoutDraft`). Pri objavi `compileLayout()` računa pokrivanje: B pokriva A ako se pravougaonici 1×1 sijeku i `B.z > A.z`.
- Validacija:
  - id-evi su jedinstveni
  - nema ciklusa u pokrivanju
  - `lockedByKey` pokazuje na ključ
  - ključ nije, ni posredno, ispod karte koju otključava (graf `coveredBy` + `lockedByKey` bez ciklusa, `keyDeadlocks`), inače se partija ne može završiti
  - **grupni lanac** (PLAN A13.4): više karata sa istim `lockedByKey`; engine ih otključa sve odjednom (`keyUsed.unchained`), a aplikacija od 3 karte naviše crta jedan lanac oko grupe
  - postoji bar jedna slobodna pločica
  - karata na stolu + 1 ≤ 52 × `deckCount`
- **Raspored za seriju partija** (PLAN A13.2): `seriesLayout({ variant, seed, index, of, obstacles, keys? })` u `engine-peaks/src/series.ts` (čista funkcija, `@peakspin/rng` iz seeda partije). Težina `seriesDifficulty(index, of)` = index / (of − 1) (jedna partija 0,5) bira veličinu stola (TriPeaks oko 15 + 20·d karata, Golf 5×3 → 7×5, Piramida 4 → 7 redova) i prepreke (`seriesDeco`: od lakše ka težoj; prva partija serije bez prepreka, od druge bar prva izabrana, zadnja sve izabrane). Ključevi (`seriesKeyCount`, 2026-12-19): `series.keys` = 1 | 2 | 3 (najviše, u zadnjoj partiji; ranije `max(1, round(n·d))`) ili `random` (slučajno 1 do `max(1, round(3·d))` iz seeda partije); bez polja 2. Svaki ključ zaključa `1 + round(1,5·d)` karata (`Deco.keyLocks`, kampanja zadržava 2). Raspored uvijek prolazi `validateLayoutStructure` (do 5 pokušaja, inače bez prepreka). Isti fajl ima oblike i `decorate` / `groupLock` koje koristi i `gen-campaign.ts`. Engine se ne mijenja (nije pravilo igre), pa nema nove verzije.
- **Konvertovani prototipni nivoi** su u `packages/docs/examples/layouts/proto-{1,2,3}.json`. Automatsko računanje pokrivanja daje **iste zavisnosti** kao ručno pisani nivoi (0 razlika na sva tri), pa format i pravilo preklapanja odgovaraju onome što već imaš.

| Nivo | Pločica | Slojeva | Ključ |
|---|---|---|---|
| proto-1 | 27 | 3 | – |
| proto-2 | 30 | 4 | – |
| proto-3 | 28 | 2 | – (do v2 ključ t32 → t44; v3 bez lanca, ključ se uči u 2. poglavlju) |
| golf-1 | 35 (7 × 5) | 5 | – |
| pyramid-1 | 28 (7 redova) | 7 | – |
| mahjong-1 | 72 (Toranj, 4 sloja) | – | – |
| mahjong-2 | 102 (Dvorac, 4 sloja) | – | – |
| obst-ice (kampanja 8) | 28 (TriPeaks) | 4 | led, zlatne, sat |
| obst-bombs (9) | 28 (TriPeaks) | 4 | 2 ključa (zlatni, plavi), bombe, džoker |
| obst-locks (10) | 35 (Golf) | 5 | lokoti boje, led, zlatne, sat |
| obst-pyramid (11) | 28 (Piramida) | 7 | led, bombe, lokot boje, džoker, sat |

**Prepreke i specijalne karte** (PLAN A1.11; TriPeaks, Golf, Piramida; Mahjong od engine v5 samo led, bomba, zlatna i sat). Polja pločice: `kind: 'wild'` (džoker), `ice` (1–3), `bomb` (3–30), `suitLock {color: red|black, count 1–8}`, `gold`, `clock`. Na pločici najviše jedna prepreka (`lockedByKey`, `ice`, `bomb`, `suitLock`, vidi `TILE_OBSTACLES`) i jedan bonus (`gold`, `clock`), i samo na karti. Nivoi sa oznakom `obstacles` se na serveru kopiraju u bazu i kad način već postoji. Pragovi zvjezdica novih nivoa su iz simulacije botom (300 partija, 4% grešaka: 35., 65. i 88. percentil).

**Načini igre** (`layout.variant`, PLAN A1.9): `tripeaks` (±1, pokrivene licem dolje), `golf` (±1, kolone licem gore, `golf.aceWraps`), `pyramid` (parovi sa zbirom 13). Način nosi raspored, pa kampanja, brza igra, utrka, turnir i replay na serveru ne trebaju posebnu igru. `standardTiles('golf' | 'pyramid')` daje standardni raspored (isti kao `golf-1` / `pyramid-1`). Rang lista ide po načinu: `peaksBoard(variant)` → `peaks`, `peaks-golf`, `peaks-pyramid`, `peaks-mahjong` (`BOARD_IDS`). Spider i FreeCell brza igra idu po težini (`difficulty.ts`): `difficultyBoard(game, d)` → `spider-easy` / `spider` / `spider-hard` (1 / 2 / 4 boje, `withSpiderDifficulty`) i `freecell-easy` / `freecell` / `freecell-hard` (5 / 4 / 3 ćelije, `withFreeCellDifficulty`); srednja lista zadržava staro ime.

**Mahjong** (`variant: mahjong`, PLAN A1.10; u aplikaciji posebna igra): `card` pločice je broj 0–41 (`mahjongFace`: krugovi, bambusi, znakovi 1–9, vjetrovi, zmajevi, cvijeće, godišnja doba). Slobodna = ništa preko nje i slobodna lijeva ili desna strana u istom sloju (`mahjongIndex`, `mahjongFreeIn`). Dijeljenje (`dealMahjong`) i miješanje (`reshuffleMahjong`) su uvijek rješivi: generator skida nasumične slobodne parove pozicija do praznog stola i tim parovima daje parove pločica. Nema špila ni odlagališta; vrijeme je `mahjong.limitSec`. `standardTiles('mahjong')` = Toranj (72). Raspored: paran broj pločica, najviše 144, bez ključeva, lanaca, lokota boje i džokera, bez preklapanja u istom sloju (`validateMahjongLayout`, `MAHJONG_FORBIDDEN`). Led, bomba, zlatna i sat rade kao na kartama (par skida led sa slobodnih pločica). Kad nijedan par nije slobodan, a neke pločice su pod ledom, led popušta sloj po sloj dok se par ne pojavi (`thawIfStuck`, poslije starta, poteza i miješanja; engine v5), da partija ne stane sa zaleđenim pločicama.

## 6. Peaks: stanje, akcije, događaji

**Karta** je broj `id = deckIndex·52 + suit·13 + (rank−1)`. Helperi: `cardRank`, `cardSuit`, `isAdjacent`, `cardLabel`.

**Stanje** (`PeaksState`, skraćeno):
```ts
status: 'ready' | 'playing' | 'ended'; endReason; nowMs; timeLimitMs;
tiles: Record<TileId, { card: CardId | null; removed: boolean; chained: boolean; ice: number; bomb: number; lockLeft: number }>;
deck: CardId[];                                   // vrh = zadnji
piles: { main: CardId[]; second: CardId[] | null };
streak; maxStreak; score; wrongTaps; moves; boostersUsed; undoSnapshot; wildTop; clockMs; bonus;
```

| Akcija | Odbijanja | Glavni događaji |
|---|---|---|
| `start` | ALREADY_STARTED | `started` |
| `playTile{tileId}` | UNKNOWN_TILE, TILE_REMOVED, TILE_COVERED, TILE_CHAINED, TILE_FROZEN, TILE_LOCKED | `tilePlayed` / `keyUsed` / `wildPlayed` / `wrongTap`, `tilesRevealed`, `goldCollected`, `timeAdded`, `iceCracked`, `locksProgressed`, `bombsTicked`, `bombExploded`, `secondPileOpened`, `bonusApplied`, `ended`; Piramida: `pairRemoved` (K sam, džoker ili par sa vrhom odlagališta) |
| `playPair{tileIds:[a,b]}` (Piramida) | WRONG_VARIANT, SAME_TILE, NOT_A_CARD + kao playTile | `pairRemoved` / `wrongTap` (zbir ≠ 13) |
| `playPile` (Piramida) | WRONG_VARIANT, PILE_NOT_PLAYABLE | `pairRemoved` (K sa odlagališta) |
| `redeal` (Piramida) | WRONG_VARIANT, NO_REDEAL | `deckRedealt`, `streakBroken`, `ended(noMoves)` |
| `playPair{tileIds:[a,b]}` (Mahjong) | kao Piramida | `pairRemoved` / `wrongTap` (pločice se ne slažu); `playTile` je WRONG_VARIANT |
| `shuffle` (Mahjong) | WRONG_VARIANT, NO_SHUFFLE | `tilesShuffled{faces, shufflesLeft, penalty}`, `streakBroken`, `ended(noMoves)` |
| `draw` | DECK_EMPTY | `cardDrawn`, `secondPileMerged`, `streakBroken`, `ended(noMoves)` |
| `useBooster{booster}` | BOOSTER_DISABLED, BOOSTER_LIMIT, NOTHING_TO_UNDO | `boosterUsed`, `undone`, `timeAdded`, `deckPeeked` |
| `tick` | – | `ended(timeUp)` |
| `forfeit` / `raceEnd` | – | `ended` |

Za sve akcije važe i NOT_STARTED, ENDED i TIME_ORDER.

**Rezultat**: `score, cleared, endReason, durationMs, timeLeftMs, tilesTotal, tilesCleared, deckLeft, maxStreak, wrongTaps, moves, bonus{time,deck}, stars`.

Kako engine radi (`engine.ts`):
- Svaka akcija prvo provjeri vrijeme: ako je `at ≥ timeLimitMs`, partija završava sa `timeUp` i akcija se ne primjenjuje.
- Dodir na pokrivenu ili zaključanu pločicu se **odbija** bez kazne. Dodir na slobodnu kartu koja ne odgovara je `wrongTap` (−1000, streak ostaje).
- Poslije svakog poteza redom: očišćen sto → bonusi i kraj; streak = `secondPile.streakTrigger` (zadano 3) i drugo odlagalište zatvoreno → otvara se sa vrha špila; prazan špil i nema poteza → `noMoves`.
- Vučenje: drugo odlagalište se spaja u glavno, vučena karta ide na vrh, streak se prekida.
- Ključ: uklanja se, otključava karte pod svojim lancem, ne mijenja streak.
- Prepreke (`obstaclesAfterMove`, poslije svakog poteza): led skida sloj sa karata koje su bile slobodne **prije** poteza, ali samo kad je potez sa stola (karta, par, ključ, džoker); lokot boje broji karte te boje odigrane sa stola (i dok je karta pokrivena); bombe koje su bile slobodne odbroje svaki potez (i vučenje, ponovno dijeljenje), a na nuli: `obstacles.bombPenalty` + prekid streaka, ili kraj `exploded` uz `obstacles.bombEndsGame`. Led i lokot odbijaju dodir (`TILE_FROZEN`, `TILE_LOCKED`), bomba ne. Zlatna daje `obstacles.goldPoints`, sat `obstacles.clockSec` (u `clockMs`, pa ga undo vraća). Džoker sa stola: TriPeaks/Golf ostavi džoker na odlagalištu (`wildTop`), Piramida ga samo ukloni; streak po `obstacles.wildCountsForStreak`.
- Golf: isto kao TriPeaks, samo `golf.aceWraps` umjesto `deck.aceWraps` i drugo odlagalište samo uz `golf.secondPile`.
- Piramida: par = zbir 13 (A = 1 … K = 13); bodovi para = zbir bodova karata × streak, par (ili K) je +1 streak. Drugog odlagališta nema. `redeal` okreće odlagalište nazad u špil istim redoslijedom (`pyramid.redeals` puta). Kraj bez poteza = prazan špil, nema ponovnog dijeljenja i nema poteza (`noMovesLeft`).
- Mahjong: par istih pločica (cvijeće sa cvijećem, godišnje doba sa godišnjim dobom) = `pairPoints` (zmajevi, cvijeće, godišnja doba: `specialPairPoints`) × streak. Streak raste ako je par stigao najviše `comboWindowSec` poslije prethodnog (`lastPairAt`), inače kreće od 1. `shuffle` (najviše `mahjong.shuffles`) daje nov rješiv raspored preostalih pločica, oduzima `shufflePenalty` i prekida streak. Kraj bez poteza = nema para i nema miješanja. `mahjong.pairTimeBonusSec` (default 0) dodaje sekunde za svaki par (u `clockMs`, undo ih vraća). Džoker i "otkrij karte" su WRONG_VARIANT.
- Pomagala: `undo` vraća stanje prije zadnjeg poteza (pogrešni dodiri se ne vraćaju), `addTime` dodaje 15 s, `wildToPile` stavlja džoker na glavno odlagalište, `peekDeck` pokazuje 3 karte sa vrha špila.

Čiste funkcije (`rules.ts`): `deal`, `variantOf`, `isTileFree`, `blockedBy`, `matchingPile`, `pointsForCard`, `shouldOpenSecondPile`, `hasTableMove`, `noMovesLeft`, `computeEndBonus`, `starsFor`, `buildResult`; Piramida: `pyramidPair`, `pyramidTileMove`, `pyramidPileMove`, `pyramidPairs`, `canRedeal`, `playableCards`; Mahjong: `mahjongPairs`, `canShuffle`, `touchedBy` (+ `mahjong.ts`).

`PEAKS_ENGINE_VERSION = 4` (2: Golf i Piramida, 3: Mahjong, 4: prepreke). TriPeaks, Golf i Piramida se ponašaju isto kao ranije.

## 7. Spin Yamb: stanje, akcije, događaji

**Stanje** (`SpinYambState`, skraćeno):
```ts
status; endReason; nowMs;
round; phase: 'awaitingSpin' | 'rolled' | 'roundOver'; roundGoal;
roundStartMs; roundTimerStartMs;
rollsThisTurn; reels: (SymbolId | null)[]; held: boolean[]; holdUsedThisTurn; reelSpinCount: number[];
usedCombos; holdTurnsInRow; holdLocked;
roundScore; totalScore; rounds: RoundSummary[]; currentPicks; allGoalsBonus;
```

| Akcija | Odbijanja | Glavni događaji |
|---|---|---|
| `start` | ALREADY_STARTED | `started`, `roundStarted` |
| `spin` | ROUND_OVER, NO_ROLLS_LEFT, ALL_HELD | `timerStarted`, `spun`, `roundEnded(noOptions)` |
| `toggleHold{reel}` | NOT_ROLLED, BAD_REEL, HOLD_DISABLED, HOLD_LOCKED, HOLD_LIMIT | `holdChanged` |
| `pick{comboId}` | NOT_ROLLED, COMBO_UNKNOWN, COMBO_DISABLED, COMBO_USED, COMBO_NOT_MATCHED | `picked`, `holdLocked`, `goalReached`, `roundEnded`, `allGoalsBonus`, `ended` |
| `nextRound` | ROUND_NOT_OVER | `roundStarted` |
| `eliminate` (samo host, `sync.elimination`) | ROUND_NOT_OVER | `ended(eliminated)` |
| `tick` | – | `roundEnded(timeUp)` |
| `forfeit` | – | `ended` |

**Rezultat**: `totalScore, endReason, rounds[], goalsReached, allGoalsBonus, bestPick`.

Kako engine radi:
- Istek tajmera runde ima prednost: akcija poslije roka samo zatvori rundu (`timeUp`).
- Kraj runde: dostignut cilj (sa bonusom za preostale sekunde), isteklo vrijeme ili nema opcija. Poslije zadnje runde ide bonus za sve ciljeve (500.000) i kraj igre.
- Hold brojač: potez u kojem je bar jedna vrtnja bila sa zadržanim rolnama broji se za `lockAfterTurns`.

Čiste funkcije: `newGame`, `reelOutcome`, `matchesCombination`, `availableCombinations`, `pickPoints`, `timerDeadline`, `timeBonus`, `noOptionsLeft`, `holdCheck`.

### 7a. Sinhronizovane runde (multiplayer)

Svaki igrač ima svoj `SpinYambState` (isti seed, `streamKey: 'shared'`, pravila `SPINYAMB_MULTIPLAYER_RULES` gdje tajmer kreće sa početkom runde). Server ili LAN host drži listu `RacePlayer { playerId, state, connected, ready }` i koristi čiste funkcije iz `sync.ts`:

| Funkcija | Šta radi |
|---|---|
| `isRoundFinishedForAll(players, round)` | da li su svi završili rundu |
| `nextRoundStartAt(rules, { allFinishedAtMs, nowMs, players })` | kad kreće sljedeća runda: pauza + odbrojavanje, ili odmah + odbrojavanje kad su svi spremni |
| `roundStandings(rules, players, round)` | tabela poslije runde: mjesto, bodovi runde, bodovi za plasman, ukupno |
| `raceRanking(rules, players)` | konačni poredak (po ukupnim bodovima ili po bodovima za plasman) |

Tok na hostu:
1. Svima šalje `start` (at = 0), a tajmer runde 1 kreće odmah kod svih.
2. Igrači šalju svoje akcije. Host ih primjenjuje i šalje ostalima samo napredak (bodovi, % cilja).
3. Na isteku roka host svakom igraču koji nije završio šalje `tick`. Tako se zatvori i runda igrača koji je diskonektovan.
4. Kad je `isRoundFinishedForAll`: pošalje tabelu (`roundStandings`), izračuna `nextRoundStartAt` i svima pošalje `nextRound` sa **istim `at`**.
5. Na kraju šalje `raceRanking`.

**Eliminacija** (`sync.elimination`, PLAN A5.8, `SPINYAMB_ENGINE_VERSION = 2`): kad svi završe rundu, host igračima sa najmanje ukupnih bodova (svi izjednačeni, osim ako bi ispali svi) primijeni `eliminate` i pošalje `eliminated{at, playerIds}`; zadnji preostali igra preostale runde sam.

## 7a. FreeCell: stanje, akcije, događaji (PLAN A4)

Paket `engine-freecell`, `gameId: 'freecell'`, `FREECELL_ENGINE_VERSION = 1`. Setup je prazan (`{}`): partija je samo seed. Karta je isti broj kao u Peaksu (`suit * 13 + rank - 1`).

- Stanje: `cols` (vrh je zadnji), `cells` (`null` = prazna), `home[suit]` = rang gornje karte u kući, `score`, `moves`, `combo` / `maxCombo` / `lastHomeAt` (niz karata u kuću u `scoring.comboWindowSec`, množilac do `scoring.comboCap`), `undosUsed`, `history` (stanja za undo, najviše koliko je undo-a ostalo), `bonus`.
- Dijeljenje: 52 karte iz `createRng(seed, 'freecell', 'deal')`, redom po kolonama (`deal.columns`, prve kolone kartu više).
- Akcije: `move { from, to, count? }` (Loc: `{kind:'col', i}`, `{kind:'cell', i}`, `{kind:'home', suit?}`), `undo`, `tick`, `forfeit`, `raceEnd`.
- Odbijanja (bez kazne): BAD_SOURCE, BAD_TARGET, ILLEGAL, NOT_A_SEQUENCE, TOO_MANY (niz duži od (slobodne ćelije + 1) × 2^(prazne kolone), bez prazne kolone-odredišta), NO_UNDO, NOTHING_TO_UNDO.
- Događaji: `moved`, `homed { card, from, auto, combo, multiplier, points }`, `comboBroken`, `undone`, `bonusApplied`, `ended`.
- Poslije svakog poteza (i na startu) sigurne karte same idu u kuću (`play.autoFoundation`, `isSafeHome`): obje kuće suprotne boje bar do ranga − 1, A i 2 uvijek.
- Kraj: `solved` (sve u kućama; bonus `timeBonusPerSecond` × preostale sekunde + `moveBonus` × potezi ispod `movesPar`), `timeUp`, `forfeit`, `raceEnded`, `noMoves` (nema poteza ni undo-a).
- Rezultat: `score`, `solved`, `homeCards` (0–52, napredak u utrci), `moves`, `maxCombo`, `undosUsed`, `bonus`.
- Bot: `playFreeCell` (pohlepan, ne ponavlja stanja; ne rješava svaku partiju, ali svaki potez je ispravan).


**Nova pravila** (PLAN A5.8, `FREECELL_ENGINE_VERSION = 2`): `play.buildBy` = `alternate` (naizmjenično crveno-crno) | `suit` (isti znak; tada je svaka karta koja ide u kuću sigurna), `play.emptyColumn` = `any` | `king` (u praznu kolonu samo K ili niz od K; prazne kolone ne ulaze u `maxMovable`). Oba imaju default u šemi, pa stara pravila prolaze.
## 7b. Kockice: stanje, akcije, događaji (PLAN A6)

`@peakspin/engine-kockice`, `gameId: 'kockice'`, `KOCKICE_ENGINE_VERSION = 1`. Partija je samo seed (prazan setup).

- **Stanje**: `turn`, `phase` (`awaitRoll` | `rolled`), `rollInTurn`, `dice` (bačene), `kept` (izdvojene u potezu), `turnPoints`, `total`, `turns[]`, `busts`, `hotDice`, `bestTurn`, `bonus`.
- **Akcije**: `roll{keep}` (na početku poteza `keep = []`, inače izdvojene kocke moraju bodovati), `bank{keep}`, `tick`, `forfeit`, `raceEnd`. Odbijanja: MUST_KEEP, BAD_KEEP, NOT_SCORING, NOTHING_ROLLED, BELOW_OPENING (+ NOT_STARTED, ENDED, TIME_ORDER).
- **Događaji**: `rolled`, `hotDice`, `busted{lost}`, `banked`, `turnStarted`, `targetReached{bonus}`, `ended`.
- **Kocke** (`rollDice`): `createRng(seed, 'kockice', potez, bacanje)` uvijek daje 6 brojeva, a uzima se prvih N, pa isti izbori daju iste kocke kod svih igrača (pravedna utrka).
- **Bodovi** (`scoreKeep`, sve izdvojene kocke moraju bodovati): 1 = `single1`, 5 = `single5`, tri iste = broj × `tripleFace` (1-1-1 = `triple1`), četiri / pet / šest = tri × `four` / `five` / `six`, skala i tri para samo sa 6 kocki. `bestKeep` daje najbolji izbor (bot, pomoć, provjera pada).
- **Kraj**: cilj (`target.points`, bonus `bonusPerTurnLeft` po preostalom potezu), svi potezi, isteklo vrijeme, odustajanje, `raceEnd` (utrka `firstTarget`). Rezultat: `score = total + bonus`.

## 7c. Spider: stanje, akcije, događaji (PLAN A7)

`@peakspin/engine-spider`, `gameId: 'spider'`, `SPIDER_ENGINE_VERSION = 1`. Partija je samo seed.

- **Karte**: id 0–103 (8 kopija × 13), rang = id % 13 + 1, boja u `state.suit[id]` (deal.suits 1 = sve ♠, 2 = ♠ i ♥, 4 = sve).
- **Stanje**: `cols`, `hidden` (koliko karata na dnu kolone je licem dolje), `stock` (5 dijeljenja po 10), `runs` i `runSuits` (završeni nizovi), `score`, `moves`, `undosUsed`, `history`.
- **Akcije**: `move{from, to, count?}` (niz iste boje u opadajućem redu na kartu za jedan veću bilo koje boje, ili u praznu kolonu), `deal` (uz `deal.noEmptyToDeal` samo bez praznih kolona), `undo`, `tick`, `forfeit`, `raceEnd`. Odbijanja: BAD_SOURCE, BAD_TARGET, NOT_A_SEQUENCE, ILLEGAL, STOCK_EMPTY, EMPTY_COLUMN, NO_UNDO.
- **Poslije poteza** (`settle`): niz K–A iste boje na vrhu kolone ide u kuću (`runPoints`), gornja karta licem dolje se okrene (`revealPoints`). 8 nizova = riješeno (bonus za vrijeme i poteze ispod `movesPar`). Bez poteza, dijeljenja i undo-a: `noMoves`.
- Undo snimak se pravi od stanja prije poteza (nacrt ima svoje kopije nizova).

## 7d. Padajući blokovi: stanje, akcije, događaji (PLAN A16)

`@peakspin/engine-blocks`, `gameId: 'blocks'`, `BLOCKS_ENGINE_VERSION = 3`, pravila `BlocksRulesSchema` (`BLOCKS_DEFAULT_RULES`: tabla 9 × 18, 3 min; `BLOCKS_ZEN_RULES`: bez vremena; `BLOCKS_RACE_RULES`: 2 min, utrka i dvoboj). Ime igre za igrače još nije odlučeno (ne "Tetris", A16.2). Solo i Zen su lokalni; utrka i dvoboj idu kroz sobu (`GameIdSchema` ima `blocks`, RuleSetovi `blocks-default` i `blocks-race`).

- **Komadi**: I, O, T, S, Z, J, L (`pieces.ts`, okret u smjeru kazaljke unutar kutije n × n), niz iz vreće od 7 (`pieceAt(seed, i)`: `createRng(seed, 'blocks', 'bag', i / 7).shuffle`), pa niz zavisi samo od seeda. Okret pokuša pomake `ROTATE_KICKS` (naši, ne SRS). Komad se rađa na `y = -1` po sredini.
- **Vrijeme**: pad i zaključavanje su apsolutna vremena (`fallAt`, `lockAt`), a svaka akcija prvo pusti vrijeme do svog `at` (`advance`). Zato je jedan `tick` na kraju isto što i mnogo malih: aplikacija pušta vrijeme svaki frejm bez upisa u replay i upiše samo tick koji završi partiju. Brzina: `fallInterval` = `startMs × (factorPct / 100)^(nivo − 1)`, najmanje `minMs`; nivo = 1 + redovi / `linesPerLevel`. Na dnu komad čeka `lock.delayMs`, a pomak ili okret to vrati najviše `maxResets` puta.
- **Akcije**: `start`, `move{dx}`, `rotate{dir}`, `softDrop` (+1 bod po polju), `hardDrop` (+2 boda po polju, zaključa odmah), `hold` (jednom po komadu), `tick`, `forfeit`, `raceEnd`. Odbijanja: NOT_STARTED, ALREADY_STARTED, ENDED, TIME_ORDER, BLOCKED, GROUNDED, NO_ROTATE, HOLD_DISABLED, HOLD_USED.
- **Bodovi**: 1–4 reda = `single` … `quad` × nivo, niz (komadi zaredom koji brišu) + `comboStep × niz × nivo`, prazna tabla + `perfectClear × nivo`.
- **Kraj**: `topOut` (novi komad nema mjesta ili se komad zaključa iznad table), `timeUp`, `target` (`target.lines`), `cleared` (nestale sve prepreke, `obstacles.clearToWin`), `exploded` (bomba), `forfeit`, `raceEnded`.
- **Prepreke i kampanja** (v3, PLAN A16 faza 4): `start.rows` su početni redovi odozgo (poravnati na dno; `.` prazno, `#` kamen, `I` led, `B` bomba, `G` zlato, `K` ključ, `L` lokot), ispod njih `start.garbageRows` redova kamena sa rupom iz seeda (`startBoard`). Polja: kamen 8, led 9, napukao led 10, bomba 11, zlato 12, ključ 13, lokot 14 (`isObstacle` = 9–14). Red sa lokotom nije pun. Pun red sa ledom se ne briše: led napukne i kocke komada (1–7) iz reda nestanu (`iceCracked`), pa se red popunjava još jednom. Obrisano zlato daje `goldPoints × nivo` (`goldCollected`); obrisan ključ pretvori sve lokote u kamen (`unlocked`) i provjera redova se ponovi u istom potezu. Bomba: `bombLeft` = `obstacles.bombPieces` (0 = ne odbrojava), svaki zaključan komad odbroji jedan (`bombTick`), na nuli `bombExploded` i kraj `exploded`; kad bombe nestanu sa table, `bombDefused`. Boss (`boss.riseSec`): svakih N s odozdo izađe red kamena sa rupom (`rose{hole}`, rupa `createRng(seed, 'blocks', 'rise', i)`), komad se pomakne gore ako mu smeta. Rezultat ima `cleared`, `obstaclesLeft`, `goldCollected`, `goldTotal`, `timeLeftMs` (mjere kampanje: `CAMPAIGN_METRICS.blocks`; `campaignFacts` za blokove izbaci `timeLeftMs` i `pieces` kad cilj nije ispunjen, da eksplozija ili puna tabla ne daju zvjezdice za brzinu i malo komada). Uslov pobjede nivoa: `lines >= cilj` ili `cleared >= 1` (prepreke sa `obstacles.clearToWin`). Kampanja: prvo poglavlje `STARTER_CAMPAIGNS.blocks` (samo redovi), ostala poglavlja (kamen, led, zlato, ključ i lokot, bomba, finale) `packages/scripts/blocks-campaign.ts` u `pnpm gen:campaign`; početni redovi imaju rupe dostupne odozgo (rupe nižeg reda su dio rupa reda iznad).
- **Dvoboj** (`versus.enabled`, v2): brisanje daje napad `attackLines(rules, broj, niz, prazna)` = `single` … `quad` (0, 1, 2, 4) ili `perfectClear`, + 1 za svaki `comboEvery`. niz. Napad prvo poništi redove koji čekaju (`incoming`, događaj `garbageCancelled`), a ostatak je događaj `attack{lines}` i ide u `sent`. Akcija `garbage{lines}` (1–40, odbija se `VERSUS_OFF` / `BAD_LINES`) doda redove u `incoming` (`garbageQueued`, `received`). Kad se komad zaključa bez brisanja, svi redovi koji čekaju uđu odozdo (`garbageAdded{lines, hole}`): siva polja (`GARBAGE_CELL` = 8) sa rupom na `garbageHole(seed, serija, kolone)`, ista za cijelu seriju; blok koji tada izađe iznad table = `topOut`. Napad ne upisuje host u tuđe stanje: igrač ga dobije porukom `attack` i sam ga pošalje kao svoju akciju (NET.md).

## 7e. Slagalica: stanje, akcije, događaji (PLAN A17)

`@peakspin/engine-blockfit`, `gameId: 'blockfit'`, `BLOCKFIT_ENGINE_VERSION = 3` (v2 2026-12-15: prepreke, cilj, ograničenje komada, boss kamenje, boosteri; čiste se samo linije kroz postavljen komad; v3 2026-12-15: dvoboj, akcija `stones`), pravila `BlockFitRulesSchema` (`BLOCKFIT_DEFAULT_RULES`: tabla 8 × 8, ladica 3, bez sata; `BLOCKFIT_ZEN_RULES`: Zen dijeli nova tri kad ništa ne staje; `BLOCKFIT_RACE_RULES`: 3 min, bez pomoći). Ime za igrače: Slagalica / Block Fit (Admir, 2026-12-15). U `GameIdSchema` od 2026-12-15 (faza 3): server ponovo odigra replay brze igre (`SoloService`, rang lista `blockfit`) i utrke (`verifyMatch`).

- **Komadi**: 37 oblika (`shapes.ts`: tačka, linije 2–5, uglovi 3 i 5, kvadrati 2 × 2 i 3 × 3, pravougaonici, T, L, J, S, Z), bez okretanja. Boja je po porodici oblika (1–7, svaka sa svojim znakom u aplikaciji). Ladica n se bira iz `createRng(seed, 'blockfit', 'tray', n)` sa težinama (`rng.weighted`), pa niz zavisi samo od seeda i stanja table. `pieces.assist` (i Zen kad dijeli ponovo): kad nijedan izabran komad ne staje, prvo mjesto dobije najveći oblik koji staje.
- **Akcije**: `start` (`at` 0), `place{slot, x, y}` (gornji lijevi ugao kutije oblika), `tick` (samo partija na vrijeme), `useBooster{booster, x?, y?}`, `finish` (samo zaglavljen), `forfeit`, `raceEnd`, `stones{count}` (dvoboj, 1–40). Odbijanja: NOT_STARTED, ALREADY_STARTED, ENDED, TIME_ORDER, BAD_SLOT, EMPTY_SLOT, NO_FIT, BOOSTERS_OFF, BOOSTER_LIMIT, NOTHING_TO_UNDO, BAD_CELL, LOCKED, NOT_STUCK, VERSUS_OFF, BAD_COUNT.
- **Prepreke (faza 5, kampanja)**: kodovi polja `STONE` 8 (stalna, ne čisti se), `ICE` 9 → `ICE_CRACKED` 10 (prvo čišćenje napukne, drugo ukloni), `GOLD` 11 (čišćenje skupi, + `obstacles.goldPoints`), `BOMB` 12 (broji postavljene komade od `obstacles.bombMoves`; na 0 kraj `exploded`; zadnja očišćena bomba = `bombLeft: null`), `KEY` 13 (čišćenje skupi; kad nema ključeva, svaki `LOCK` 14 postane kamen), `LOCK` 14 (ostaje dok ima ključeva). Početna tabla `start.rows` (znakovi `.1-7#IGBKL`). Linija koja prolazi kroz polje sa preprekom se računa kao puna kad je polje zauzeto; čiste se samo linije kroz upravo postavljen komad (`linesThrough`), pa početna tabla sa punim redom ne nestaje sama. `countObstacles` broji sve osim kamena.
- **Cilj i ograničenja**: `target{score, lines, obstacles}` (ispunjen = kraj `target`, `targetReached`), `limits.pieces` (pa kraj `outOfPieces`), boss `boss{stoneEvery, stones}`: svakih N komada padne `stones` kamenih kocki na prazna mjesta (rng tok `boss`, nikad tako da napuni liniju).
- **Boosteri** (`boosters.enabled`, `maxPerMatch`; samo brza igra i kampanja kroz `withBoosters`): `undo` vrati zadnji postavljen komad (snimak prije poteza, jedan korak), `hammer` razbije jednu kocku (`x`, `y`; kao čišćenje tog polja: led napukne, ključ se skupi, lokot dok ima ključeva ne), `shuffle` podijeli nova tri (rng tok `shuffle`, bar jedan staje). Kad poslije poteza ništa ne staje a booster bi pomogao (`boosterHelps`), stanje je `stuck` (događaj `stuck`) umjesto kraja; igrač koristi booster ili šalje `finish` (= `noMoves`). Server broji boostere iz replaya (`countBoosters`).
- **Dvoboj** (`versus.enabled`, samo utrka): čišćenje šalje kamenje protivnicima, `attackStones(rules, lines, combo, perfect)`: 2 linije `double`, 3 `triple`, 4+ `quad` (jedna linija ništa), plus `floor(niz / comboEvery)` kad je niz ≥ `comboEvery`, plus `perfectClear` za praznu tablu; događaj `attack{stones}`. Primalac upiše akciju `stones{count}`: kamenje pada na nasumična prazna polja koja ne pune liniju (rng tok `versus/<attacksReceived>`), brojači `attacksReceived` / `stonesReceived` (nisu u snimku), poništi `undo`, događaj `stonesReceived{cells}`; ako poslije toga ništa ne staje, kraj `noMoves`.
- **Bodovi**: `perCell` po kocki, pa za L očišćenih linija (redovi i kolone zajedno) `perLine × L + multiBonus × (L − 1) × L`, niz (potezi zaredom koji čiste, od 2) + `comboStep × niz`, prazna tabla + `perfectClear`. Potez bez čišćenja vraća niz na 0.
- **Događaji**: `started`, `trayDealt{tray, refill}`, `placed{slot, x, y, color, cells}`, `cleared{rows, cols, cells, points}`, `combo{combo}`, `perfectClear{points}`, `attack{stones}`, `stonesReceived{cells}`, `iceCracked{cells}`, `goldCollected{cells, points}`, `keyCollected{cells}`, `unlocked{cells}`, `bombTick{left}`, `bombDefused`, `bombExploded`, `stonesDropped{cells}`, `stuck`, `boosterUsed{booster, cells?}`, `ended{reason}`.
- **Kraj**: `noMoves` (nijedan komad iz ladice ne staje; Zen umjesto toga dijeli nova tri, `refills`), `target`, `outOfPieces`, `exploded`, `timeUp`, `forfeit`, `raceEnded`. Rezultat ima i `targetReached`, `goldCollected`, `obstaclesLeft` (metrike kampanje). `previewClear(board, size, shape, x, y)` daje redove i kolone koje bi potez očistio (prikaz u aplikaciji).

## 7g. Saće: stanje, akcije, događaji (PLAN A18.2)

`@peakspin/engine-hexa`, `gameId: 'hexa'`, `HEXA_ENGINE_VERSION = 2` (v1 2026-12-16: tabla, komadi, redovi u tri smjera, prepreke, boosteri, dvoboj; v2 2026-12-16: prazno saće samo kad potez očisti i nešto što je bilo na tabli prije poteza), pravila `HexaRulesSchema` (`HEXA_DEFAULT_RULES`: poluprečnik 4 = 61 polje, ladica 3, bez sata; `HEXA_ZEN_RULES`; `HEXA_RACE_RULES`: 3 min, bez pomoći). Ime za igrače: Saće / Honeycomb (prijedlog, čeka potvrdu).

- **Tabla**: šestouglovi šiljkom gore, aksijalne koordinate (`hexGeometry(R)`; `hexCenter(q, r) = [√3(q + r/2), 1.5r]`). Polja su numerisana red po red odozgo (red ima `2R + 1 − |red − R|` polja). Redovi (`lines`) idu u tri smjera: `dir` 0 vodoravno, 1 `\`, 2 `/`; `linesOf[i]` = redovi kroz polje. Rupe (`HOLE`, znak `x` u `start.rows`) nisu dio table ni redova.
- **Komadi**: 25 oblika od 1 do 4 polja (`shapes.ts`: tačka, linije 2–4 u tri smjera, trokuti, lukovi, rombovi, propeleri), bez okretanja; sidro je prvo polje oblika (`[0, 0]`), `place{slot, cell}` stavlja sidro na polje `cell`. Ladica iz `createRng(seed, 'hexa', 'tray', n)` sa težinama; `pieces.assist` = bar jedan komad staje ako ikako može. `hexShapeLayout(shape)` daje središta za crtanje.
- **Akcije**: `start`, `place{slot, cell}`, `tick`, `useBooster{booster, cell?}`, `finish` (samo zaglavljen), `forfeit`, `raceEnd`, `stones{count}`. Odbijanja kao Slagalica (`NO_FIT`, `EMPTY_SLOT`, `BAD_SLOT`, `VERSUS_OFF`, …).
- **Čišćenje i bodovi**: čiste se samo redovi kroz upravo postavljen komad (`hexLinesThrough`). `perCell` po šestouglu; za L redova sa C različitih polja (presjek se broji jednom) `perLineCell × C + multiBonus × (L − 1) × L`, niz (potezi zaredom koji čiste, od 2) `+ comboStep × niz`, prazno saće `+ perfectClear` (v2: samo kad je prije poteza na tabli bilo nečega). Zadano 1 / 2 / 20 / 10 / 300. `hexPreviewClear(rules, board, shape, cell)` daje redove koje bi potez očistio.
- **Prepreke (kampanja)**: `STONE` 8 (puni red, čisti se sa redom), `ICE` 9 → `ICE_CRACKED` 10, `HONEY` (čišćenje ga skupi, `obstacles.honeyPoints`), cvijet (prazno polje u `state.flowers`; komad preko njega ga pokrije, `flowerPoints`), `HOLE` 15. Početna tabla `start.rows` (`.1-7#IHFx`). Cilj `target{score, lines, honey, flowers, obstacles}` (kraj `target`), `limits.pieces` (kraj `outOfPieces`), boss osa `boss{stoneEvery, stones}` (svakih N komada kamen na prazno polje, rng tok `boss`, događaj `stonesDropped`).
- **Boosteri**: `undo`, `hammer` (`cell`), `shuffle`; `stuck` kao u Slagalici. **Dvoboj**: `hexAttackStones(rules, lines, perfect)` (2 reda `double`, 3+ `triple`, prazno saće + `perfectClear`), događaj `attack{stones}`, primalac upiše `stones{count}` (rng tok `versus/<n>`).
- **Događaji**: `started`, `trayDealt`, `placed{slot, cell, color, cells}`, `cleared{lines, cells, points}`, `combo`, `perfectClear`, `iceCracked`, `honeyCollected`, `flowerCollected`, `stonesDropped`, `attack`, `stonesReceived`, `stuck`, `boosterUsed`, `ended{reason}` (`noMoves`, `timeUp`, `forfeit`, `raceEnded`, `target`, `outOfPieces`). Rezultat: `score`, `lines`, `placed`, `maxCombo`, `perfectClears`, `honeyCollected`, `flowersLeft`, `obstaclesLeft`, `targetReached`.
- **Bot**: `playHexaBot` / `bestHexaPlacement` (`@peakspin/bots`), ciljevi kampanje `suggestHexaGoals`.

## 7f. Ne ljuti se čovječe: stanje, akcije, događaji (PLAN A16.4, A16.8)

Paket `@peakspin/engine-ludo` (`gameId: 'ludo'`, `LUDO_ENGINE_VERSION = 7`). Prva igra **na poteze**: jedno stanje drži sve igrače.

- Setup: `{ colors: number[], bots?: number[] }` = boja svakog mjesta (0 zelena, 1 ljubičasta, 2 žuta, 3 plava), 2–4 mjesta, npr. `[0, 2]` za dva igrača. `bots` (v4, 2026-12-16) = mjesta botova: kad svi ostali (ljudi) završe ili odustanu, partija se odmah završi i botovi koji nisu stigli dobiju mjesta po broju figura u kućici, pa po pređenim poljima, da igrač ne čeka botove. Solo i kampanja daju `bots` = sva mjesta osim 0, soba mjesta botova iz postavki (`match.setup.bots`); server solo partiju starije aplikacije (bez toga) provjeri bez `bots`.
- Tabla: `ludoBoard(shape)` daje opšti opis (`track` polja u krug, `starts` po boji, `home` mjesta u kućici); plus = 40 / [0, 10, 20, 30] / 4. Položaj figure je napredak od svog starta: `-1` (`IN_BASE`) koliba, `0..track-1` staza, `track..track+home-1` kućica. `absField(board, color, p)` = apsolutno polje. Novi oblik table = novi unos u `BOARDS`.
- Kocka: `ludoDie(seed, rollCount)` (rng po rednom broju bacanja u partiji). U sobi seed drži domaćin u tajnosti do kraja partije.
- Akcije (sve sa `at` i `seat`): `start`, `roll`, `move { piece }`, `timeout` (sat poteza `turn.timeSec` istekao od `phaseStartMs`: baci ili `defaultMove`: jedenje, izlazak, najdalja figura), `resign` (figure u kolibu, mjesto se preskače, zadnje u poretku).
- Faze: `roll` → (ima poteza) `move` → sljedeći igrač ili `rollAgain` (šestica, do `dice.sixLimit` zaredom; 0 = bez ograničenja, zadano od v6, a kampanja `LUDO_CAMPAIGN_RULES` / `ludoTrailRules` zadržava 3; server partiju starije aplikacije provjeri i sa `withLudoSixLimit3`). Bez poteza: `noMove` i ponovo baca dok ima `triesLeft` (3 kad nema figure koja se može pomjeriti, `start.threeTries`).
- Obavezni potezi (`ludoMoves`): `start.mustExit` (šestica i slobodan start = izlazak), `start.mustClearStart` (figura na startu prva, dok čekaju u kolibi), `capture.mustCapture`. Od 2026-12-16 su sva tri po zadanom isključena (Admir: kad ima više poteza, igrač bira); uključuju se u pravilima. `ludoTarget` = gdje figura stiže ili null (svoja figura, sigurni tuđi start `capture.safeStart`, kućica: `home.exactRoll`, `home.jumpInHome`).
- Događaji: `started`, `turn`, `rolled`, `noMove { again }`, `moved { from, to, path }`, `entered`, `captured { victimSeat, victimPiece, field }`, `homed`, `seatFinished { place }`, `rollAgain`, `timedOut`, `resigned`, `ended`.
- Kraj: `end.mode` `ranking` (dok ne ostane jedan, ili dok ne ostanu samo botovi iz `setup.bots`) ili `firstFinish`. Rezultat: `order`, `places`, `winner`, `stats` po mjestu (bacanja, šestice, potezi, pojeo, pojeden), `home`.
- Zabava ("?" polja i pojačanja, v2, PLAN A16.8 faza 4): pravila `powers { enabled (lockedInRanked), fields 1–8, pocket 1–3, list }` (`LUDO_POWERS` = `shield`, `reroll`, `exit`, `freeze`; `withLudoPowers(rules)`). Stanje: `powerFields` (apsolutna polja staze sa "?"), `pockets[seat]`, `shield[seat]` (figura pod štitom ili null), `frozen[seat]`, `skipped[seat]`, `powerUsed` (jedno pojačanje po potezu), brojači `powerDraws` / `fieldSpawns` za rng. Polje nastaje iz `createRng(seed, 'ludo-field', k)` na slobodnom polju staze (nije start, "?" ni figura); figura koja završi potez na "?" uzme `createRng(seed, 'ludo-power', powerDraws).pick(list)` ako ima mjesta u džepu, polje nestane i nikne novo (pun džep = polje ostaje). Akcija `power { power, piece?, target? }`: `shield` (figura na stazi, bilo koja faza; tuđa figura ne može stati na nju, štit traje do vlasnikovog sljedećeg poteza, `shieldEnded`), `reroll` (faza `move`: bacanje se poništi i baca ponovo; šestica se ne broji u niz), `exit` (faza `roll`, figura u kolibi i slobodan / tuđi start: izlazak bez šestice, jede, pa baca), `freeze` (faza `roll`, protivnik koji nije gotov, zaleđen ni upravo preskočen: preskače sljedeći potez, `skipped`). `powerProblem(state, action)` = razlog odbijanja (`NO_POWERS`, `NO_POWER`, `POWER_USED`, `BAD_TARGET`, `WRONG_PHASE`), `ludoPowerOptions(state)` = `{ power, pieces?, targets? }[]` za igrača na potezu (`ludoLegalActions` ih ne sadrži). Događaji `powerPicked { seat, piece, field, power }`, `powerSpawned { field }`, `powerUsed { seat, power, piece?, target? }`, `shieldEnded`, `skipped { seat }`; `stats` ima `picked` i `powers`.
- Zamke (v5, 2026-12-16, Admir: i u Klasiku, "treba imati malo i sreće"): pravila `traps { enabled (lockedInRanked), bombs 0–4, beds 0–4 }`, zadano uključeno sa po jednom bombom i krevetom; sa 3–4 igrača po jedna više od svake vrste (`ludoTrapCount`). `withLudoTraps(rules, on)`. Planinska staza ih nema. Stanje `traps: { field, kind: 'bomb' | 'bed' }[]`, `sleep[seat][piece]` (0 budna, 2 upravo zaspala, 1 spava kroz sljedeći svoj potez), brojač `trapSpawns`. Zamka nastaje iz `createRng(seed, 'ludo-trap', k)` na slobodnom polju staze (nije start, kućica, "?", zamka ni figura), poslije "?" polja. Figura koja završi potez na zamci (poslije jedenja, prije "?"): štit = `blocked` (zamka se potroši), bomba = figura u kolibu (`stats.bombed`), krevet = `sleep = 2` (`stats.slept`); zamka nestane i nikne nova. Na početku poteza igrača (i kad je zaleđen) `passSleep` smanji brojače, 1 → 0 = `woke`. Uspavana figura nema poteza (`ludoTarget` = null): šestica i dalje izvodi drugu, a ako bi se mogla pomjeriti samo ona, `noMove`. Pojedena uspavana figura se budi. `trapAt(state, field)`, `asleep(state, seat, piece)`. `defaultMove` izbjegava zamke. Događaji `trapSpawned { field, kind }`, `trap { seat, piece, field, kind, blocked? }`, `woke { seat, piece }`. Server solo partiju starije aplikacije (bez zamki) provjeri sa `withLudoTraps(rules, false)`.
- Kartice zamki i Odigraj opet (v6, 2026-12-16, Admir): `LUDO_POWERS` ima još `bomb`, `bed` (`LUDO_PLANT_POWERS`) i `extra` (zajedno `LUDO_V6_POWERS`); `withLudoPowers` ih doda staroj listi koja nema nijednu, `withLudoPowersV5` ih skine (server tako provjeri Zabava partiju starije aplikacije). `bomb` / `bed` = akcija `power { power, field }` u bilo kojoj fazi poteza: `field` mora biti u `ludoPlantFields(state)` (slobodno polje staze kao za zamke; inače `BAD_FIELD`), zamka `{ field, kind, by: seat }` radi kao obična i na vlasnikove figure, ali se poslije ne obnavlja; `ludoPowerOptions` daje `fields`; događaji `powerUsed { field }` i `trapSpawned { field, kind, by }`. Planinska staza ih ne izvlači. `extra` (Odigraj opet): iskorištena u potezu postavi `extra`, pa kad bi potez prešao na sljedećeg (`endTurn`), isti igrač baca još jednom (`rollAgain { extra: true }`, novo bacanje kao početak poteza). Izvučena na "?" polju u potezu bez pojačanja: umjesto prelaska `offer = true` i `extraOffer { seat }`; tada važe samo `power { power: 'extra' }` (baca odmah) ili nova akcija `pass` (karta ostaje u džepu, `passed`, sljedeći igrač); bacanje je `WRONG_PHASE`, `pass` bez ponude `NO_OFFER`, sat poteza = `pass`. Botovi: bomba / krevet ispred tuđih figura (1–6 polja), daleko od svojih (`ludoPlantField`); ponudu srednji uvijek prihvati, težak kad je neka figura u opasnosti ili je sama na stazi, lak nasumično.
- Postepeno (v7, 2026-12-16, Admir): `powers.every` (zadano 3) i `traps.every` (zadano 4). Sa `every` > 0 partija počinje sa jednim "?" poljem i bez zamki; na početku poteza (`growBoard` u `nextTurn`, kad je `turns % every === 0`) nikne jedno "?" dok ih nije `powers.fields`, odnosno jedna zamka dok ih nije `ludoTrapCount` po vrsti (vrsta koja nedostaje; obje = `createRng(seed, 'ludo-trap-kind', trapSpawns)`; zamke koje su postavili igrači se ne broje). Uzeto "?" i aktivirana zamka se tada ne obnavljaju odmah. `every` = 0 je ponašanje do v6 (`withLudoGrowOff`): kampanja (`LUDO_CAMPAIGN_RULES`, `ludoTrailRules`) i server za partije starije aplikacije.
- Botovi (`@peakspin/bots`): zamke: srednji izbjegava bombu (−1500) i krevet (−250), težak računa šta gubi (bomba −(40 + 1,2 × napredak), krevet −10), lak ih ne gleda; sa štitom nema kazne. `ludoBotAction(state, 'easy' | 'medium' | 'hard', at)` (prvo `ludoBotPower`: lak nasumično 40 %, srednji i težak baci opet kad nema dobrog poteza, izlazak kad nema figure na stazi ili jede, štit na najugroženiju figuru, zaledi vodećeg), `ludoBotMove`, `ludoDanger` (koliko tuđih figura može stati na polje), `playLudoBots(rules, seed, colors, levels)`. Na 600 partija: težak protiv laganog 86 %, srednji protiv laganog 78 %, težak protiv srednjeg 64 %.
- Planinska staza (kampanja, v3, PLAN A16.8 faza 6): `board.shape: 'trail'` (`isTrail`) = jedna staza `trail.length` polja, polje 0 je kamp (polazak za sve), zadnje je vrh (`ludoBoard` tada nema kućica ni startova po igraču). Figura izlazi na kamp, na vrh ulazi tačnim bacanjem (`trail.bounce`: višak se odbija nazad), na vrhu ima mjesta za sve. Polja `trail.fields` (`{ at, kind, to?, hold? }`, `LUDO_TRAIL_FIELDS`): `camp` (sigurno; pojedena figura se vraća na zadnji kamp iza sebe, `trailReturn`, `trailCamp`), `rockfall` (nazad 3), `ice` (klizi dok ne stane na polje bez leda), `bridge` (`hold` prelazaka, stanje `bridges`; srušen most = rupa, ko stane ide u kamp), `lift` (tačno na polje = vožnja do `to`), `wind` (gurne na sljedeće slobodno polje), `crystal` (prvi koji stane uzme ga: `crystals`, `stats.crystals`). Efekti se nižu dok figura ne stane mirno. `trail.fog` je samo prikaz. `trail.avalanche { every, zone }` (boss): poslije svakih `every` bacanja figure u zadnjih `zone` polja prije vrha sklizne na kamp (`avalancheIn(state)` = koliko bacanja još). Protivnici `opponents { count, level }` čita server i aplikacija (engine ih ne koristi). Događaji: `trail { seat, piece, effect: rockfall | ice | lift | wind | fall, from, to }`, `bridgeBroke { field }`, `crystal { seat, piece, field }`, `avalanche { moves }`. Bodovi nivoa `ludoCampaignScore` (rules-schema), pravila `ludoTrailRules(patch)` / `LUDO_TRAIL_PATCH`; botovi znaju za kamp (nema opasnosti) i kristale.

## 7h. Pet u nizu: stanje, akcije, događaji (PLAN A18.3)

Paket `@peakspin/engine-five` (`gameId: 'five'`, `FIVE_ENGINE_VERSION = 1`). Druga igra na poteze (soba kao Ne ljuti se), bez slučajnosti u pravilima (seed koriste samo botovi).

- Setup: `{ colors }` = boja svakog mjesta, 2–4 mjesta. Dužina niza `fiveLineLength(rules, n)`: `line.length` ili sama (5 za dvoje, 4 za troje i četvoro); `line.overline` = duži niz se računa.
- Tabla: mreža `size × size` (`fiveSize` = `board.max`, neparno), igra se u granicama `bounds` koje počinju sa `board.start` oko sredine i rastu tako da oko svakog kamenčića ostane `board.margin` polja (događaj `grew`). Polja: `EMPTY` (−1), mjesto igrača (0–3), `ROCK` (9).
- Akcije (sa `at` i `seat`): `start`, `place { x, y }` (apsolutno polje mreže), `timeout` (sat `turn.timeSec` istekao: preskok), `resign` (mjesto se preskače, zadnje u poretku).
- Prepreke (kampanja, `obstacles`, koordinate relativno na sredinu): `stones` (kamen, niz kroz njega ne ide), `stars` (ko stavi kamenčić na zvijezdu uzme je: `stats.stars`, događaj `star`), `sand { until }` (polje slobodno tek kad je na tabli bar `until − 1` kamenčića; `canPlace`), `preset { seat }` (početni kamenčići). Boss `boss.doubleEvery`: bot (mjesto ≠ 0) svaki n-ti svoj potez igra dvaput (`extra`, događaj `double`). Protivnici `opponents { count, level }` čita server i aplikacija.
- Kraj: niz ≥ L (`won { seat, line }`), ili `end.maxMoves` kamenčića / nema slobodnog polja (`draw`), ili ostane jedan neodustao. Rezultat `FiveResult`: `places`, `draw`, `winner`, `endReason`, po mjestu `moves`, `longest`, `stars`, `durationMs`.
- Botovi (`@peakspin/bots`): `fiveBotAction(state, level, at, seed)` (lak: pobijedi kad može, blokira 60 %, inače nasumično blizu; srednji: najbolje polje po prijetnjama uz malo šuma; težak: top 8 sa odgovorom protivnika, dubina 2), `fiveCellValue`, `fiveCandidates` (polja do 2 od kamenčića), `playFiveBots`, `suggestFiveGoals` (kampanja).
- Bodovi: `fivePoints(places, kinds, seat, draw)` za rang listu (zbir, kao Ne ljuti se), `fiveCampaignScore` za kampanju.

## 7i. Iks-oks: stanje, akcije, događaji (PLAN A18.4)

Paket `@peakspin/engine-tictac` (`gameId: 'tictac'`, `TICTAC_ENGINE_VERSION = 1`). Treća igra na poteze (soba kao Pet u nizu), dva mjesta: 0 = ✕, 1 = ◯; prvi na potezu je `rules.first`. Bez slučajnosti u pravilima (seed koriste samo botovi).

- Načini (`rules.mode`, `withTictacMode`): `classic` (3 × 3), `nesting` (Babuške: `nesting.perSize` figura svake od tri veličine po igraču, `reserve[seat][size]`; figura ide na prazno polje ili preko manje, i tuđe; svoju gornju figuru igrač smije premjestiti; broji se samo gornja figura, `stacks` odozdo prema gore), `ultimate` (Tabla u tabli: 81 polje, `boards[9]` = −1 otvorena / 0–1 osvojio / `DRAWN` 2; polje u maloj tabli određuje `next` za protivnika, završena tabla = bilo koja otvorena; `ultimate.boardsDecide`: kad su sve table završene bez niza, pobjeđuje ko ima više osvojenih).
- Akcije (sa `at` i `seat`): `start`, `place { cell, size? }` (Babuške: `size` iz zalihe), `move { from, to }` (Babuške), `timeout` (sat `turn.timeSec` istekao: potez se preskače), `resign`. `canPlace`, `canMove`, `tictacLegalActions`, `tictacMoves`.
- Kampanja: `preset` (početni znakovi / figure, `TictacPresetSchema`), `fade` (Spužva, samo Klasik: svako drži najviše n znakova, kad stavi n+1-vi, najstariji se obriše, događaj `faded`, `history` po mjestu), `first` (boss Direktor igra prvi), `opponents.level` (server i aplikacija čitaju).
- Babuške, otkriven niz: ako premještanje otkrije protivnikov niz, protivnik pobjeđuje (`won { revealed: true }`), osim kad isti potez napravi i tvoj niz: tvoj niz se gleda prvi, pa tada pobjeđuješ ti.
- Kraj: niz (`won { seat, line }`; Tabla u tabli `line` = indeksi malih tabli, `byBoards` kad odluči broj tabli), puna tabla / igrač bez poteza / `end.maxMoves` (`draw`), odustajanje. Rezultat `TictacResult`: `places`, `draw`, `winner`, `endReason` (`line` | `boards` | `draw` | `resigned`), po mjestu `moves`, `boards`, `covers`, `durationMs`.
- Botovi (`@peakspin/bots`): `tictacBotAction(state, level, at, seed)`: lak (pobijedi u 85 %, blokira u 45 %, inače nasumično; u Babuškama češće stavlja nego pomjera), srednji (pobijedi i blokira uvijek; Klasik 30 % nasumično, inače savršen potez; ostalo `rankMoves` dubina 2, budžet 4000 čvorova, sa šumom), težak (Klasik bez Spužve: savršen, cijelo stablo; ostalo negamax sa alfa-beta: Klasik sa Spužvom dubina 8, Babuške 4, Tabla u tabli 5; budžet čvorova je ukupan za sve dubine, 6000 / 3000, jer telefon u debug buildu ima ~10× sporiji JS). `playTictacBots`, `tictacForcedWin(s, n)` (zagonetke: pobjeda u n svojih poteza protiv svakog odgovora), `suggestTictacGoals` (kampanja).
- Bodovi: `tictacPoints(result, opponent, seat, mode)` za rang listu (zbir): pobjeda protiv lakog bota 5, srednjeg 10, teškog ili čovjeka 15, Tabla u tabli × 2, neriješeno pola, a neriješen Klasik 0 (savršena igra uvijek završi neriješeno). `tictacCampaignScore` za kampanju.

## 8. Replay i validacija

```ts
interface Replay<Action, Setup> {
  gameId; engineVersion; matchId; playerId;
  ruleSetId; rulesVersion; rulesHash;   // koja pravila
  seed; setup; setupHash;               // isti raspored / isti tok rolni
  actions: Action[];                    // sve akcije sa `at`
  claimedResult;                        // šta klijent tvrdi
}
```

`verifyReplay(engine, replay, rules, resultsEqual)` ponovo odigra meč i vrati `valid` ili razlog: `ENGINE_VERSION`, `TIME_ORDER`, `ILLEGAL_ACTION`, `NOT_FINISHED`, `RESULT_MISMATCH`. Server prije toga provjeri `rulesHash` i `setupHash` (`HASH_MISMATCH`).

Server dodatno provjerava i vrijeme: razmak između akcija ne smije biti ispod ljudskog minimuma (npr. < 80 ms za seriju akcija), i ne smije biti više akcija nego što vrijeme dozvoljava. Takvi replayevi idu u admin red "sumnjivo".

## 9. Bot i simulator

`@peakspin/bots`:
- **`playPeaks(rules, layout, seed, opts)`**: ključ odmah. Od karata bira onu iza koje ostaje najduži niz (gleda 4 poteza unaprijed), pa onu koja otkriva najviše pločica. Vuče tek kad nema poteza. Opcije: vrijeme po potezu, % pogrešnih dodira.
- **`playSpinYamb(rules, seed, opts)`**: zadržava najčešći simbol (ili različite kad ide na kentu). Upisuje kad kombinacija vrijedi ≥ 100.000 ili kad nema više vrtnji.
- Oba vraćaju `{ actions, state, result }`. Akcije su gotov replay, i testovi provjeravaju da `verifyReplay` prolazi, a da lažni rezultat i podmetnute vrtnje padaju.

`pnpm simulate` (1000 partija, rezultat u `packages/docs/examples/simulation.json`):

**Peaks** (bot sa 5 % pogrešnih dodira, ~1,2 s po potezu):

| Nivo | Očišćeno | Prosjek | p50 | p90 |
|---|---|---|---|---|
| proto-1 | 90,9 % | 129.763 | 129.600 | 174.800 |
| proto-2 | 53,6 % | 100.993 | 100.200 | 157.500 |
| proto-3 | 88,8 % | 124.908 | 126.600 | 168.600 |

proto-2 je osjetno teži (4 sloja). Dobar je kandidat za kasniji nivo u kampanji.

**Spin Yamb** (multiplayer pravila, ~1,8 s po vrtnji, što je trajanje animacije iz prototipa, + 0,7 s odluka): u 30 s stane prosječno 3–4,5 upisa.

| Runda | Cilj | Dostignut |
|---|---|---|
| 1 | 200.000 | 73 % |
| 2 | 250.000 | 55 % |
| 3 | 360.000 | 19 % |
| 4 | 460.000 | 4 % |
| 5 | 560.000 | 0,6 % |

Svih 5 ciljeva: 0 %. **Ciljevi za runde 4 i 5 su sa 30 s praktično nedostižni** (vidi D4).

## 10. Otvorena pitanja

- **D2: Pomagala u Peaksu** su po defaultu isključena (`boosters.enabled = false`), dok ne odlučimo ekonomiju i IAP.
- **D3: Zvjezdice** za proto nivoe nisu postavljene. Prijedlog iz simulatora: 1★ = očišćen sto, 2★ ≈ p50, 3★ ≈ p90.
- **D4: Ciljevi Spin Yamba.** Varijante isprobane botom (multiplayer, 1000 partija), dostignut cilj po rundi:

| Varijanta | R1 | R2 | R3 | R4 | R5 | Svih 5 |
|---|---|---|---|---|---|---|
| sada: +[0, 25, 80, 130, 180] %, 30 s | 72 % | 55 % | 16 % | 3 % | 1 % | 0 % |
| A: +[0, 15, 30, 45, 60] %, 30 s | 72 % | 60 % | 46 % | 37 % | 27 % | 2,5 % |
| B: isti ciljevi, 45 s | 89 % | 82 % | 43 % | 18 % | 5 % | 0,4 % |
| C: +[0, 20, 45, 75, 110] %, 40 s | 88 % | 82 % | 62 % | 41 % | 21 % | 2,8 % |

  Bot je jednostavan, pa će dobar igrač proći bolje. Ipak, sadašnji ciljevi znače da skoro niko neće dostići rundu 5.

  **Riješeno kao predefinisane varijante** (`SPINYAMB_GOAL_PRESETS` u `rules-schema`, primjer u `packages/docs/examples/spinyamb.goal-presets.json`):

  | Ključ | Naziv | Runda | Povećanje cilja | Ciljevi R1–R5 |
  |---|---|---|---|---|
  | `hard` | Teško (prototip, sadašnji default) | 30 s | 0, 25, 80, 130, 180 % | 200k / 250k / 360k / 460k / 560k |
  | `medium` | Srednje | 40 s | 0, 20, 45, 75, 110 % | 200k / 240k / 290k / 350k / 420k |
  | `easy` | Lakše | 30 s | 0, 15, 30, 45, 60 % | 200k / 230k / 260k / 290k / 320k |

  - Admin bira varijantu (`applyGoalPreset(rules, key)`), a zatim može ručno mijenjati bilo koju vrijednost.
  - `detectGoalPreset(rules)` vraća ključ varijante ili `custom` kad su vrijednosti ručno promijenjene, pa forma u adminu može pokazati "Srednje" ili "Prilagođeno".
  - Različiti RuleSetovi mogu imati različite varijante, npr. `easy` za solo, `medium` za utrku i `hard` za turnir ili event.

## 11. Gdje se koristi

- `app` (React Native): obje igre na ovom engineu, solo bez interneta, LAN host je `RoomHost` na telefonu.
- `backend`: online sobe (`RoomHost` u Colyseus sobi), replay verifikacija za solo, kampanju, utrke i turnire.
- `dashboard`: forme pravila iz Zod šema, editor nivoa (`compileLayout`), simulacija (`packages/bots`).
