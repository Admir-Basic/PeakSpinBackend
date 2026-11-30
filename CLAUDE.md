# PeakSpin backend: upute za Claude Code

Server za PeakSpin (igre **Peaks** sa Mahjongom, **FreeCell**, **Spider**, **Kockice** i **Spin Yamb**): online sobe, nalozi, replay verifikacija, nagrade, rang liste, misije, lige, sezone, turniri i admin API za dashboard.
Komunikacija je na bosanskom. Kod i nazivi mogu biti na engleskom, komentari su na bosanskom.

Ovo je jedan od četiri odvojena repozitorija: `app`, `backend`, `dashboard`, `website`. Lokalno stoje jedan pored drugog (`PeakSpin/backend`, `PeakSpin/app`, ...).

## Zajednički paketi (kopija!)
`packages/` je **kopija** zajedničkih paketa, ista u `app/packages` i `dashboard/packages`:
`rng`, `rules-schema`, `engine-core`, `engine-peaks`, `engine-spinyamb`, `engine-freecell`, `engine-kockice`, `engine-spider`, `bots`, `protocol`, `net`, plus `packages/docs` (ENGINE.md, NET.md, JSON primjeri i šeme) i `packages/scripts/generate-json.ts`.
- Kopije moraju biti identične: server ponovo odigra replay svojim engineom, pa razlika znači odbijene partije.
- Poslije svake izmjene u `packages/`: `pnpm shared:push` (kopira u `../app` i `../dashboard`), provjera: `pnpm shared:check`.
- Dokumentacija enginea i protokola: `packages/docs/ENGINE.md`, `packages/docs/NET.md`.

## Pravila koja se ne krše
1. **Engine paketi su čist TS**: bez React/RN, bez I/O, bez `Date.now()`, bez `Math.random()`. Vrijeme ulazi kroz `at` u akcijama, slučajnost kroz `@peakspin/rng`.
2. **Deterministički**: `(rules, seed, setup, akcije)` uvijek daje isto stanje. Svaka izmjena logike povećava `*_ENGINE_VERSION`.
3. **Nepromjenjivo stanje**: `applyAction` vraća novo stanje i `events[]`.
4. **Pogrešan potez ≠ odbijena akcija** (wrongTap u Peaksu je validna akcija sa kaznom).
5. **Svaki parametar pravila je u Zod šemi** sa `.meta(m('bs', 'en', {...}))`. Novi parametar: šema + default + test + `pnpm gen:json` + `pnpm shared:push`.
6. **Fer igra**: u rangiranim i turnirskim modovima nema pomagala ni kupljene prednosti; polja sa `lockedInRanked` se ne diraju.
7. **Spin Yamb multiplayer** = sinhronizovane runde. Duela na poteze nema.
8. Ne koristiti riječi "slot" ni "casino". Virtualna valuta se nikad ne mijenja za novac.

## Komande
```bash
pnpm install       # + prisma generate (postinstall)
pnpm db:up         # Postgres u dockeru (peakspin-postgres, port 5440, + baza peakspin_test)
pnpm db:migrate    # prisma migrate dev (nova migracija poslije izmjene prisma/schema.prisma)
pnpm start         # Colyseus :2567 + REST :2568 (admin API /admin/*)
pnpm dev           # isto, sa restartom na izmjenu
pnpm typecheck
pnpm test          # paketi + test/ (treba pnpm db:up)
pnpm gen:json      # packages/docs/examples i packages/docs/schema
pnpm simulate      # bot statistika (težina nivoa, ciljevi rundi)
pnpm gen:campaign  # kampanje svih igara (PLAN A8.4): rasporedi iz šablona + bot pragovi → packages/docs/examples/{layouts/campaign,campaigns}
pnpm lan:bot join 127.0.0.1 KOD   # bot igra LAN utrku; `online KOD` za online sobu
pnpm shared:check / shared:push
```
Docker compose ima `name: peakspin`, pa volumen baze ostaje isti kao prije premještanja u `backend/`.

## Struktura
- `src/app.ts`: Fastify + Colyseus, sve rute; `src/main.ts` start (u produkciji odbija dev tajne, vidi `productionProblems`).
- `src/auth`: nalozi (gost, email kod, Google/Apple ID token), tokeni, SMTP mailer, brisanje naloga.
- `src/RaceRoom.ts`: Colyseus soba oko `RoomHost` iz `@peakspin/net`.
- `src/content.ts`: RuleSetovi i nivoi (Postgres), `resolveRuleSet`, `GET /content` (ETag).
- `src/solo.ts`, `campaign.ts`, `tournaments.ts`, `results.ts`: replay verifikacija i rezultati.
- `src/rewards.ts` (nagrade, rang liste), `progress.ts` (misije, dostignuća, grupni izazov), `leagues.ts`, `seasons.ts`, `social.ts` (prijatelji, grupe, pozivi).
- `src/contact.ts`: kontakt forma web stranice. `POST /contact` (javno, Zod, zamka `website` za botove, 5 poruka po IP na sat), poruke u `ContactMessage`; admin `GET/PATCH/DELETE /admin/contact`. Email adminu na `CONTACT_EMAIL` (treba SMTP), inače samo konzola.
- `prisma/schema.prisma`, `prisma/migrations`, klijent u `src/generated/prisma` (Prisma 7, adapter `@prisma/adapter-pg`, `src/db.ts`).

## Baza i nalozi
- Lokalni `.env` (nije u gitu, vidi `.env.example`). `?schema=` iz URL-a ide adapteru. Sirovi SQL ne dobija šemu sam: koristi `table(db, 'Tabela')` iz `src/db.ts`.
- Testovi: svaki fajl dobija svoju šemu u `peakspin_test` (`test/db.ts`) i **svoje portove** (`gamePort`/`httpPort`, npr. 257x1/257x2), pa se vrte paralelno. Isti port u dva fajla = `pnpm test` se zaglavi (tako je bilo sa contact/auth).
- Access token: JWT HS256, 15 min, nosi `sub`, `gn` (broj gosta), `reg`, `nick`. Refresh token je slučajan, u bazi samo sha256, rotira se, traje 90 dana; ponovna upotreba starog gasi sve sesije.
- Email kod: 6 cifara, 10 min, 5 pokušaja, najviše 3 koda u 15 min. SMTP (`SMTP_URL`, `MAIL_FROM`; `src/auth/mailer.ts`, bez paketa, lozinka nikad bez TLS-a); bez njih kod ide u konzolu. Greška slanja = 503 `MAIL_FAILED`.
- Registracija veže identitet za trenutnog gosta (napredak ostaje); identitet drugog naloga = ulaz u taj nalog (`switchedAccount`).
- `DELETE /me` briše igrača (kaskadno sve), grupa dobija novog vlasnika (najstariji admin, pa član) ili se briše, brišu se i email kodovi.
- Online soba traži `accessToken` (onAuth); `playerId` i ime uzima iz tokena.
- Glas (`src/voice.ts`, 2026-11-30): RaceRoom prenosi poruke glasa (kanal `VOICE_MESSAGE`) samo između igrača iz iste grupe (`VoiceService.pairs`, upit pri svakom ulasku) koji su oba uključila glas; `state` svakom igraču (peers iz grupe, ICE serveri). Okruženje: `VOICE_STUN_URLS` (default Googleov STUN), `VOICE_TURN_URLS` + `VOICE_TURN_SECRET` (coturn use-auth-secret), `VOICE_TURN_TTL_SEC`. Test: `test/voice.test.ts`.
- Promjena nadimka (2026-11-30): `Player.nameChanges` (počinje sa 1, prva promjena besplatna); `PATCH /me` sa novim nadimkom troši jednu (isti nadimak ne troši), bez nje 409 `NO_NAME_CHANGE`; stavka prodavnice `nameChange` (coinsi, `shopItem.nameChanges`) daje novu. `walletOf` vraća `nameChanges`.
- Medalje (2026-11-30, `progress.ts`): dostignuća imaju `tier` i `icon`; dodjela kad je brojač na cilju (i medalja dodana poslije, kad je brojač već bio iznad), jednom (`RewardLedger` `achievement`). `GET /medals` (sve sa napretkom i `earnedAt`, dodijeli dostignute a nedodijeljene; `featured` = izabrana ili najbolja, `chosen` = izbor igrača), `POST /medals/featured { id | null }` (409 `NOT_EARNED`), `Player.featuredMedal`. RaceRoom stavi medalju igrača (`progress.badge`) u `join`, pa svi vide `PlayerInfo.medal`. Test: `test/medals.test.ts`.
- Igrač koji se nije vratio u roku (ili je izašao): `RaceRoom.onLeave` zove `RoomHost.markLeft`, pa ostali dobiju `PlayerInfo.left`.
- U produkciji (`NODE_ENV=production`) server ne kreće bez `DATABASE_URL` i sa dev ili kratkim (< 24) `JWT_SECRET`/`ADMIN_TOKEN`.

## Sadržaj (pravila i nivoi)
- RuleSetovi i nivoi su u Postgresu; prvo pokretanje napravi objavljene defaulte i kopira `packages/docs/examples/layouts`. Kasnije se kopiraju samo nivoi načina kojeg u bazi još nema (tako su stigli `golf-1`, `pyramid-1`, `mahjong-1` i `mahjong-2`), i nivoi sa oznakom `obstacles` kojih u bazi nema (`obst-*`, prepreke PLAN A1.11). Pri učitavanju šema dopuni stara pravila (grupe `golf`, `pyramid`) i nivoe (`variant`) defaultima.
- FreeCell (`gameId: 'freecell'`): nema nivoa, partija je samo seed. Prvo pokretanje (i baza bez FreeCella) napravi `freecell-default` (global) i `freecell-multiplayer` (modovi race i tournament, bez undo). `builtinRules(game, mode)` u `content.ts` je isto kao ugrađena pravila u aplikaciji; turnir provjerava replay sa modom `tournament`. Nagrada za riješenu partiju: `freecellSolved`.
- Kockice (`gameId: 'kockice'`, PLAN A6): partija je samo seed; prvo pokretanje (i baza bez Kockica) napravi `kockice-default` (isto za sve modove). Utrka radi kao FreeCell (svako igra svoje stanje istog seeda; kocke zavise od seeda, poteza i bacanja). Nagrada za dostignut cilj: `kockiceTarget`.
- Spider (`gameId: 'spider'`, PLAN A7): partija je samo seed; prvo pokretanje (i baza bez Spidera) napravi `spider-default` i `spider-multiplayer` (race, tournament: bez undo). Nagrada za riješenu partiju: `spiderSolved`. Težina brze igre (Spider i FreeCell, 2026-11-28, `rules-schema/src/difficulty.ts`): `/solo/results` prima `difficulty` (`easy` | `medium` | `hard`), server ponovi partiju sa brzim pravilima i jednim izmijenjenim pravilom (samo `mode: 'quick'`; Spider `withSpiderDifficulty` = 1 / 2 / 4 boje, FreeCell `withFreeCellDifficulty` = 5 / 4 / 3 ćelije) i upiše je na listu `difficultyBoard(game, d)`: `spider-easy`, `spider` (srednje, staro ime), `spider-hard`, isto `freecell-easy` / `freecell` / `freecell-hard`; bez `difficulty` (stara aplikacija) = srednja lista. Nagrada po težini: `spiderSolvedEasy` / `spiderSolved` / `spiderSolvedHard`, `freecellSolvedEasy` / `freecellSolved` / `freecellSolvedHard` (`GameFacts.difficulty`). Sezone idu i za nove liste, a izazov dana samo na srednjoj (`DAILY_BOARDS` bez `-easy` / `-hard`, rute ih odbiju sa 400). Spin Yamb brza igra ima način (`playMode`: `sprint` | `classic`, `withSpinYambMode` mijenja samo `rounds.goalEndsRound`): lista `spinYambBoard(mode)` = `spinyamb` (Sprint, staro ime) ili `spinyamb-classic`; bez polja = Sprint; izazov dana samo Sprint. Test: `test/difficulty.test.ts`.
- Online sobe biraju pravila preko `resolveRuleSet` (mod `race`), nivoe iz pool-a `quick`. Peaks soba ima opciju `variant` (`mahjong` | `classic`, i u `filterBy`): Mahjong soba bira samo Mahjong nivoe, Peaks soba sve ostale. Meč pamti `ruleSetId` i verziju.
- `rulesHash` / `setupHash` = `hashString` (cyrb128) nad `stableStringify`; nije kriptografski.
- Kampanje (PLAN A8): svaka igra svoja (`peaks`, `mahjong`, `freecell`, `spider`, `kockice`, `spinyamb`), model u `rules-schema/src/campaign.ts` (poglavlja → nivoi, `rules` = izmjena pravila kampanje, ciljevi → zvjezdice `campaignStars`, `chapterUnlocked` = prethodno pređeno + `starsToUnlock`). Tabela `Campaign` (nacrt / objavljeno / arhivirano, jedna objavljena po igri; admin `GET/PUT /admin/campaigns/:id`, `POST .../publish`). Igra bez kampanje u bazi dobije ugrađeno prvo poglavlje (`STARTER_CAMPAIGNS`); Peaks i Mahjong bez objavljene kampanje: iz rasporeda sa pool-om `campaign` (`campaignFromLayouts`, id nivoa = id rasporeda, ciljevi iz `layout.stars`). `/content` šalje `campaigns` i `rules.<igra>.campaign`.
- `POST /campaign/results { game, levelId, levelVersion, layoutVersion?, ruleSetId, rulesVersion, seed, actions }` (stara aplikacija: samo `layoutId`/`layoutVersion`, igra po rasporedu). Server odigra replay (`src/replay.ts`, sve igre) sa pravilima kampanje + izmjenom nivoa; izmijenjen nivo ili raspored = 409 `LAYOUT_CHANGED`, FreeCell/Spider sa tuđim seedom = 422 `WRONG_SEED`. Najbolji = više zvjezdica, pa više bodova. Nagrade: partija, prva zvjezdica (`campaign-star`), poglavlje (`campaign-chapter`, jednom). `CampaignProgress` je po (igrač, igra, nivo); kolone `layoutId`/`layoutVersion` su sada id i verzija nivoa (`@map`). `GET /campaign/progress?game=` (bez `game` samo Peaks i Mahjong za staru aplikaciju, `all` sve).
- Generisane kampanje (`packages/scripts/gen-campaign.ts`, `pnpm gen:campaign`): server pri pokretanju upiše rasporede iz `layouts/campaign` (novi ili veća verzija) i objavi kampanju iz `campaigns/*.json` kad joj je `version` veća od zadnje u bazi (`seedCampaigns`). Izmjena sadržaja u generatoru = povećati `version` te kampanje. Izmjena iz dashboarda dobije veću verziju, pa je fajl ne pregazi. Prvo poglavlje svake igre je isto kao ugrađeno u aplikaciji.

## Nagrade, rang liste, misije, lige, sezone, turniri
- Pravila nagrada: `rules-schema/src/rewards.ts`, mijenjaju se u dashboardu (`Setting` `key: rewards`, svaka izmjena nova verzija). Isto za `missions` i `seasons`.
- Pomoć "pokaži potez" je potrošna (PLAN A8.6): `Player.hints`, `RewardLedger.hints` (+ dobijeno, − potrošeno). Novi igrač dobije `hintsStart`; daju je prve 3★ na nivou (`campaign-3star`), poglavlje (`reward.hints`) i misije (`reward.hints`). Solo i kampanjski rezultat šalju `hintsUsed`; `spendHints` oduzme (nikad ispod 0), izvor `hint-spend` sa otiskom partije (hash akcija), pa ponovno slanje ne troši dvaput. `walletOf` vraća i `hints`.
- Energija ⚡ i prodavnica za coinse (PLAN A9, `src/energy.ts`): energija je ×5 od 2026-11-28 (25 max, +1 na 5 min, kampanja i javni meč 5 ⚡, paket za coinse 5 ⚡, store 50 / 150 ⚡ i početni paket 100 ⚡; migracija `20261128200000_energy_x5` je igračima pomnožila energiju i preračunala snimljena pravila); neograničena energija u storu: `unlimited1h`, `unlimited1d`, `unlimited30d`, `unlimitedForever` (`unlimitedForever` upiše `UNLIMITED_FOREVER_UNTIL`, jednom po nalogu; povrat novca ukine zauvijek ili oduzme kupljene minute); pravila u `RewardRules.economy` (`/content` šalje `economy`). `Player.energy` je vrijednost u trenutku `energyAt`, punjenje računa `energyNow` (rules-schema); svaka promjena ide u `RewardLedger.energy` (izvori `energy-spend` = karta kampanje, `energy-offline` = id pokušaja sa telefona, `energy-online` = id meča, `energy-refund`, `shop`). `POST /energy/spend { kind: 'campaign' | 'offline', ... }` (bez energije 409 `NO_ENERGY`; offline nikad ispod 0), povrat: `energyTickets` uz pređen nivo u `/campaign/results` (karta mora biti za taj nivo, jednom). RaceRoom `quick`: `onAuth` traži energiju, skida se kad meč počne, pobjednik dobije nazad; privatne sobe besplatne. `POST /shop/buy { item, requestId }` (409 `NOT_ENOUGH_COINS` / `ENERGY_FULL`); `walletOf` vraća `energy`, `energyAt`, `energyNextInMs`. Novi igrač počinje pun.
- Reklame (PLAN A9.3, `src/ads.ts`): `GET /ads/ssv` (AdMob SSV, javno; potpis ECDSA provjeren ključevima sa `ADMOB_KEYS_URL`, u testovima ubačen ključ `deps.admobKeys`), vrste u `custom_data`: `energy` (+`economy.ads.energyAmount` ⚡, default 5), `hints` (+1 💡), `coins2x` (udvostruči coinse zadnje nagrađene partije u 15 min, izvor `ad-double`, `sourceId` = id te nagrade, pa jednom po partiji); dnevni limiti `economy.ads`; `GET /ads/status`. `POST /ads/dev-reward` i `POST /iap/dev-purchase` postoje samo kad je `config.devRewards` (van produkcije; `DEV_REWARDS=0` gasi).
- Kupovine (PLAN A9.4, `src/iap.ts`): katalog `economy.store`, ledger `iap` (`sourceId` = id transakcije), povrat `iap-refund` (skine dato, `noAds` ostaje samo ako ga daje druga nevraćena kupovina), "jednom po nalogu" provjera po `reason`. `POST /iap/webhook` (RevenueCat, `REVENUECAT_WEBHOOK_AUTH`; bez njega 404), `POST /iap/refresh` (RevenueCat REST, `REVENUECAT_SECRET_KEY`), `GET /iap/status`. `Player.noAds`, `Player.energyUnlimitedUntil` (`EnergyService` tada ne skida).
- Statistika za dashboard (`src/activity.ts`, `ActivityService`): `POST /hello { platform, appVersion, open }` (aplikacija pri ulasku i puls svake minute; `Player.platform`/`appVersion`/`lastSeenAt`, `PlayerDay` = ulasci i međureklame po danu), `POST /ads/shown` (međureklama), `POST /shop/events { events: [{ key: 'open:<odakle>' | 'tap:<vrsta>:<stavka>', n }] }` (`ShopEvent`), `POST /web/hit` (javno, text/plain od `sendBeacon`; `WebDay` po stranici i `*` = cijeli sajt, `WebReferrer`, jedinstveni preko `WebVisitor` = sha256(dnevna tajna + dan + IP + UA), bez IP-a, briše se poslije 2 dana, botovi i 240/h po IP-u se ne broje; upis je atomičan jer dvije posjete stižu istovremeno). Odigrane partije: `activity.played` iz solo, kampanje, izazova dana, turnira i RaceRoom (`GamePlay`, `game` = rang lista / način preko `playGame`, `ref` = otisak, pa ponovljen rezultat ne broji dvaput). Novac: `Purchase` (cijena iz RevenueCat webhooka: `price` USD bruto, `price_in_purchased_currency`, `store`, `environment`; dev kupovina = `store: 'test'`, povrat postavi `refundedAt`). Admin: `GET /admin/stats/overview?days=7|30|90`, `GET /admin/stats/players?q=&sort=lastSeen|active|games|spent|ads|new|xp&platform=&page=`, `GET /admin/stats/players/:id` (aktivnost 90 dana, igre, kampanje iz objavljenih kampanja, novac, prodavnica). Statistika partija i ulazaka počinje od 2026-11-28 (ranije nije bilježeno); reklame, kupovine za coinse i store su iz ledgera i od ranije.
- Admin ekonomija (`src/economy-admin.ts`): `GET /admin/players?q=` (guest123, nadimak, id), `GET /admin/players/:id/economy`, `POST /admin/players/:id/gift` (izvor `admin-gift`), `GET /admin/economy/stats?days=`.
- Nagrade dijeli samo server poslije replaya. `RewardLedger (playerId, source, sourceId)` je jedinstven, pa ista stvar nikad ne daje dvaput.
- Solo: `POST /solo/start` daje potpisanu kartu (JWT, 24 h, seed i nivo bira server); `POST /solo/results` sa kartom ide u nagrade i `ScoreEntry` (osim sumnjivog tempa); bez karte samo nagrade do `offlineDailyCapCoins` dnevno.
- Rang lista i sezona idu po `BoardId` (`peaks`, `peaks-golf`, `peaks-pyramid`, `peaks-mahjong`, `spinyamb`, `freecell`; `ScoreEntry.gameId`). Način Peaksa određuje nivo (`layout.variant`) koji server odigra, ne klijent. `POST /solo/start { gameId, variant }` bira nivo iz skupa tog načina.
- Rang lista: najbolji rezultat po igraču, isti rezultat = isto mjesto, periodi u UTC (sedmica od ponedjeljka), `me` van top 50.
- Misije (`progress.ts`): brojači u `StatCounter` po periodu (dan, ISO sedmica, `all`). Ne mijenjati `id` misije u toku perioda.
- Lige (`leagues.ts`): sedmične, 30 po grupi, bodovi = XP te sedmice; obračun lijeno, `LeagueWeek` je brava.
- Sezone (`seasons.ts`): kalendarski mjesec (UTC), bodovi = zbir `countBest` najboljih `ScoreEntry` u mjesecu (window funkcija), nagrade po mjestu za igrače sa bar `minGames` partija; obračun lijeno pri prvom `GET /season` poslije kraja mjeseca, `SeasonSettlement` je brava.
- Izazov dana (`daily.ts`, PLAN A5.3): za svaku rang listu (`BOARD_IDS`) i UTC dan isti seed (hash dana i tajne servera) i nivo (iz quick skupa načina, stabilno po id-u), pravila brze igre. `GET /daily`, `POST /daily/start` (zapiše `DailyAttempt`; drugi start istog dana = 409 `ALREADY_PLAYED`), `POST /daily/results` (token `peakspin-daily`, replay, nagrada `dailyPlayed` + obične nagrade partije, izvor `daily`), `GET /daily/leaderboard?board=`. Prekinut pokušaj ostaje bez rezultata (potrošen).
- Turniri (`tournaments.ts`): seedovi snimljeni pri kreiranju, pokušaj ima rok 20 min, trajanje replaya ne smije biti duže od stvarnog vremena, nagrade lijeno poslije kraja.
- Poznato ograničenje dnevne/sedmične liste: napuštanje loših partija donekle pomaže; sezone (zbir najboljih N) to ublažavaju.

## Sljedeće
Google/Apple prijava (treba client ID-jeve), push notifikacije (FCM/APNs), Redis za rang liste kad zatreba brzina, IAP (serverska validacija).
