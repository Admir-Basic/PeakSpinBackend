# PeakSpin: mreža (protocol, net, LAN)

## Paketi

| Paket | Šta je |
|---|---|
| `packages/protocol` | Zod šeme poruka (`ClientMessage`, `HostMessage`), NDJSON (`encodeLine`, `LineDecoder`), LAN konstante i poziv (`lanInviteUrl`, `parseLanInvite`). Isto za LAN i online. |
| `packages/net` | `RoomHost` (autoritet meča, čist TS), `Transport` interfejs, `LoopbackTransport`, `LanHostServer` i `LanClientTransport` (TCP modul se ubacuje: `node:net` ili `react-native-tcp-socket`), `OnlineTransport` (Colyseus soba se ubacuje), `verifyMatch` (replay + hash + tempo). |
| `backend` | Colyseus soba `race` koja omota isti `RoomHost` + Fastify REST. |

`RoomHost` nema I/O: poruke ulaze kroz `attach(link)`, vrijeme kroz `Clock`. Isti kod vrti LAN domaćin na telefonu i Colyseus soba na serveru.

## Model

- Host vrti **engine za svakog igrača**. Klijent igra lokalno (odmah vidi potez) i šalje svaku akciju (`action`). Host je primijeni na svoju kopiju. Engine je deterministički, pa je stanje isto.
- Host ne vjeruje klijentu: poruke se provjeravaju šemom, akcije enginom, `at` ne smije biti ispred sata hosta (> 3 s), a `start`, `nextRound`, `raceEnd` i `eliminate` šalje samo host.
- Ostalima ide samo **napredak** (`progress`: bodovi, % stola ili cilja runde). Tuđe karte i rolne se ne šalju.
- Sat meča: `start.startsInMs` je vrijeme do `at = 0` (odbrojavanje 3 s). Klijent računa `at` od tog trenutka.
- Istek vremena: klijent sam šalje `tick`. Host čeka još 1,5 s, pa sam tiče igrače koji nisu (diskonekt, spor telefon).
- **Povratak u meč**: `LanClientTransport` se sam ponovo spaja (do 30 s) i ponovo šalje `join` sa istim `playerId`. Host vrati `start` sa `actions`, a to je sve što je primijenio na stanje tog igrača (njegove akcije, plus `tick`, `nextRound` i `raceEnd`). Klijent ih odigra i ima isto stanje.
- Veza: klijent pinga svake 2 s (RTT). Host zatvara vezu bez poruka duže od 8 s.

### Spin Yamb: sinhronizovane runde
Host tjera `timer.startsOn = 'roundStart'`. Kad svi završe rundu (`isRoundFinishedForAll`), šalje `roundStandings` sa planiranim `nextRoundAt` (pauza + odbrojavanje). Ako su svi povezani kliknuli `ready`, runda kreće ranije. `nextRound{at}` ide svima 3 s prije `at`, a klijent ga primijeni tačno kad njegov sat stigne do `at`. Uz `sync.elimination` host poslije runde šalje `eliminated{at, playerIds}`: samo navedeni igrači kod sebe primijene `eliminate`. Na kraju dolazi `end` sa `raceRanking`.

### Peaks: utrka
Isti seed i layout za sve. `race.endMode = 'firstClear'`: kad neko očisti sto, host svima pošalje `raceEnd{at}`. U modu `timer` svi igraju do kraja vremena. Poredak: bodovi, pa očišćene karte.

## LAN na telefonu (`app/src/net/match.ts`)

- **Domaćin**: `RoomHost` + `LanHostServer` na portu 47820. Objava preko mDNS-a (`_peakspin._tcp`, TXT: code, game, host). Na ekranu su QR (`peakspin://lan?h=IP&p=PORT&c=KOD`), IP:port i kod. Domaćin igra kroz `LoopbackTransport`.
- **Gost**: sobe u blizini (mDNS) ili ručni unos `IP KOD`. Skeniranje QR kamerom još ne postoji.
- Android: dozvole donose biblioteke. iOS: `NSLocalNetworkUsageDescription` i `NSBonjourServices` su u `Info.plist`.

## Testiranje bez dva telefona (`pnpm lan:bot`)

```bash
# telefon/emulator je domaćin, bot ulazi
adb forward tcp:47820 tcp:47820
pnpm lan:bot join 127.0.0.1 KOD

# računar je domaćin (bot), emulator ulazi ručno na "10.0.2.2 KOD"
pnpm lan:bot host spinyamb   # ili peaks, blocks (dvoboj; BOT_VERSUS=0 = obična utrka)

# online: bot pravi privatnu sobu sa temom domaćina i serijom (emulator ulazi kodom)
pnpm lan:bot online create forest 3

# zabavni mod (A13.5): bot odustane poslije 10 s pa smeta svima (BOT_TEASE=emoji = samo jedna vrsta)
BOT_FORFEIT_SEC=10 pnpm lan:bot online create classic 1 fun
# Spin Yamb soba sa eliminacijom, bot igra dalje (aplikacija ispadne pa šalje efekte); BOT_ROUNDS = broj rundi
BOT_ROUNDS=10 pnpm lan:bot online create classic 1 fun spinyamb
# spor bot (potez svakih 6 s): igrač koji završi prvi vidi zaključan sto i "Čekamo ostale igrače" (PLAN A15.5)
BOT_STEP_MS=6000 pnpm lan:bot host peaks
```

Bot igra Peaks, Spin Yamb i blokove (`bestBlocksPlacement`, napad upiše kao svoju akciju); u drugim igrama (FreeCell, Spider, Kockice) samo stoji u sobi, što je dovoljno za probu lobija i izgleda partije.

Na pravoj mreži: `pnpm lan:bot join 192.168.x.y KOD`, ili telefon ulazi na IP računara. mDNS ne radi kroz NAT emulatora, zato je tu ručni unos.

## Server (`backend`)

```bash
pnpm start           # (u backend/) Colyseus ws://0.0.0.0:2567 + REST http://0.0.0.0:2568
pnpm dev             # isto, sa restartom na izmjenu
pnpm lan:bot online KOD              # bot ulazi u online sobu (SERVER_URL=ws://...)
pnpm lan:bot online quick spinyamb   # bot traži brzi meč
```

- **Soba `race`** (`RaceRoom.ts`): `filterBy(['gameId', 'mode', 'variant'])`. Opcije su `{ gameId: 'peaks' | 'spinyamb' | 'freecell', mode: 'quick' | 'private', variant? }` (Peaks: `variant` = `mahjong` | `classic`). FreeCell utrka radi kao Peaks: svako igra svoje stanje istog seeda, napredak = karte u kućama / 52, `race.endMode` = `timer` | `firstSolve`. `PROTOCOL_VERSION = 19` (5: prepreke u rasporedu i nova pravila; 6: Kockice; 7: Spider; 8: glas na LAN-u; 9: postavke sobe; 10: zaključana soba; 11: serija partija i tema domaćina; 12: zabavni mod; 13: padajući blokovi i dvoboj; 14: Slagalica; 15: Ne ljuti se, igra na poteze; 16: Saće; 17: Pet u nizu; 18: Iks-oks; 19: zamke u Ne ljuti se). Spider utrka radi kao FreeCell (napredak = nizovi / 8, `race.endMode` timer | firstSolve). Kockice utrka radi kao FreeCell: svako igra svoje stanje istog seeda, napredak = upisani bodovi / cilj, `race.endMode` = `timer` | `firstTarget`.
  - `quick`: `joinOrCreate` spaja igrače. Kreće sama kad je soba puna, ili `quickStartMs` (10 s) poslije što ih je dovoljno.
  - `private`: `create` pa `joinById(KOD)`. **Kod sobe je `roomId`** (5 znakova). Pokreće je vlasnik (prvi igrač) porukom `{ t: 'start' }`. Ako ne može, dobije `startFailed`.
  - Kad meč počne, soba se zaključa. Pravila bira server (`config.ts`), nikad klijent.
- **Prekid veze**: Colyseus SDK se sam ponovo spaja (`allowReconnection`, `room.reconnectGraceSec` = 30 s). Server tada ponovo pošalje `start` sa svim akcijama igrača, a usred pauze i tabelu poretka. Klijent odigra akcije i nastavlja.
- **Kraj meča**: `RoomHost.onEnd` daje replay svakog igrača. Server ga ponovo odigra (`verifyMatch`: `verifyReplay` + hash pravila/setupa + tempo: 5 ljudskih akcija zaredom brže od 80 ms je "sumnjivo"). Rezultat čuva u Postgresu (`Match`, `MatchPlayer`).
- **REST** (Fastify, port 2568):
  - `GET /health`
  - `GET /rooms` (javne sobe koje čekaju), `GET /rooms/open?game=&variant=` (privatne sobe na listi, A13.1)
  - `GET /matches/:id` (poredak, `verified`, `suspicious`, presude)
  - `POST /replays` (LAN meč poslan naknadno: provjeri se i sačuva kao `transport: 'lan'`, nikad `verified`; podmetnut rezultat dobija 422)
  - `GET /rules/:game?mode=` (pravila koja važe), `GET /layouts` (nivoi za brzu igru i utrku)
  - `GET /content`: sve za aplikaciju u jednom odgovoru (pravila za `quick` i `race` za obje igre + nivoi brze igre i kampanje), `ETag`; uz `If-None-Match` vraća 304
  - `/admin/*` (header `x-admin-token`): RuleSet CRUD + objava + `resolve`, nivoi (snimanje kroz `compileLayout`), lista mečeva. Koristi ga `dashboard`.
- Colyseus i Fastify su na različitim portovima jer Colyseus 0.18 sam vodi `/matchmake` rute na svom HTTP serveru.

## Nalozi

- `POST /auth/guest` napravi gosta `guest{broj}`. Odgovor je `{ player, accessToken, refreshToken }`.
- `POST /auth/refresh` rotira refresh token. `POST /auth/logout` ga opoziva.
- `POST /auth/email/start` šalje kod (SMTP iz `SMTP_URL`/`MAIL_FROM`, bez njih ispis u konzolu; greška slanja je 503 `MAIL_FAILED`), a `POST /auth/email/verify` ga potvrđuje (uz Bearer gosta: registracija istog igrača).
- `POST /auth/google` i `POST /auth/apple` primaju `{ idToken }` sa telefona. Server provjerava potpis, issuer i audience preko JWKS-a.
- `GET /me` vraća profil. `PATCH /me { nickname }` postavlja nadimak (samo registrovani, jedinstven).
- `GET /client-config` daje `{ gameUrl, providers }`.
- Colyseus: `create`, `joinOrCreate` i `joinById` šalju `{ accessToken }` u opcijama. Bez ispravnog tokena nema ulaza.
- Prijatelji (samo registrovani): `GET /friends`, `POST /friends { nickname }`, `POST /friends/:id/accept|decline`, `DELETE /friends/:id`, `POST /friends/:id/invite { gameId, roomCode }`, `GET /invites`, `DELETE /invites/:id`.
- Grupe: `GET/POST /groups`, `POST /groups/join { code }`, `GET/PATCH/DELETE /groups/:id`, `POST /groups/:id/code`, `POST /groups/:id/leave`, `PATCH/DELETE /groups/:id/members/:playerId`.
- Solo i nagrade: `POST /solo/start { gameId, variant? }` (karta: seed i nivo od servera; `variant` = način Peaksa `tripeaks|golf|pyramid|mahjong`, nivo iz skupa tog načina, 404 `NO_LAYOUT` ako ga nema), `POST /solo/results { token?, gameId, ruleSetId, rulesVersion, seed, layoutId?, layoutVersion?, actions }` vraća `{ score, granted, wallet, leaderboard, completed }` (`completed` = misije i dostignuća završena tom partijom). `GET /me` sadrži `wallet` (coins, xp, level).
- Rang liste (svaki način Peaksa ima svoju; način određuje nivo na serveru, ne klijent): `GET /leaderboard?game=peaks|peaks-golf|peaks-pyramid|peaks-mahjong|spinyamb|freecell|freecell-easy|freecell-hard|kockice|spider|spider-easy|spider-hard&period=day|week|all&scope=global|friends|group&groupId=`.
- Kampanja: `POST /campaign/results { layoutId, layoutVersion, ruleSetId, rulesVersion, seed, actions }`. Server odigra replay; vraća `score`, `stars`, `passed`, `improved`. `GET /campaign/progress` vraća najbolje po nivou.
- Misije i dostignuća: `GET /missions` vraća `{ daily, weekly, achievements }` sa napretkom (dnevno/sedmično u UTC, sedmica po ISO).
- Liga: `GET /league` vraća ligu ove sedmice (`tier`, `rows`, `promote`, `demote`, `prizes`, `endsAt`). Bodovi su XP osvojen te sedmice.
- Grupni izazov: `GET /groups/:id/challenge`, `POST /groups/:id/challenge/claim` (član sa dovoljnim doprinosom, jednom po sedmici).
- Turniri (igraju samo registrovani): `GET /tournaments`, `GET /tournaments/:id` (poredak + moji pokušaji), `POST /tournaments/:id/start` vraća `{ attempt, seed, layout, ruleSetId, rulesVersion, rules, gameId }`, `POST /tournaments/:id/results { attempt, actions }`.
- Sezone (kalendarski mjesec, UTC): `GET /season?game=<rang lista, kao gore>&season=YYYY-MM&scope=global|friends|group&groupId` vraća `{ season, countBest, minGames, prizes, rows, me }`. Bodovi = zbir `countBest` najboljih rezultata u mjesecu; nagrade po mjestu se dijele jednom poslije kraja mjeseca.
- Brisanje naloga: `DELETE /me` (briše igrača i sve vezano; grupa dobija novog vlasnika ili se briše). Aplikacija poslije pravi novog gosta.
- Admin: `GET/PUT /admin/rewards`, `GET/PUT /admin/missions`, `GET/PUT /admin/seasons`, `GET/POST /admin/tournaments`, `GET /admin/tournaments/:id`.

## Online u aplikaciji

- Početni ekran → 🌐 Online: brzi meč, privatna soba ili ulaz sa kodom. Lobi je isti kao za LAN.
- Adresa servera je HTTP adresa API-ja: na emulatoru `http://10.0.2.2:2568`, na telefonu IP računara ili produkcijski `https://…`. Adresu za igru aplikacija dobije iz `/client-config`.
- `@colyseus/sdk` u RN-u ima dvije zamke:
  - Metro mapira Node `ws` na prazan modul, jer RN ima globalni `WebSocket` (`metro.config.js`).
  - Klijentu se adresa daje kao objekat (`parseServerUrl`), ne kao string, jer RN-ov `URL` nema `hostname`/`port`.

## Izlazak igrača i "ostao si sam" (2026-11-30)
- `PlayerInfo.left` (opciono): igrač je izašao iz meča (`leave`, dugme Nazad) ili online nije se vratio u roku (`RoomHost.markLeft`, zove ga `RaceRoom.onLeave`). Prekid veze bez izlaska je samo `connected: false`; povratak u meč briše oznaku. Polje je opciono, pa PROTOCOL_VERSION ostaje isti.
- Aplikacija (`src/components/RoomPresence.tsx`): obavijest "X je izašao iz igre" / "X je izgubio vezu" / "X se vratio", kartica "Ostao si sam" (igraj dalje / izađi) kad nijedan drugi igrač nije spojen, kartica "Domaćin je izašao" na LAN-u (`HOST_LEFT`), i dugme 👥 sa listom svih igrača (bodovi, stanje, glas).
- LAN host: `socket.write` na vezu koju je gost već zatvorio baca "Socket is closed" (react-native-tcp-socket); host tada samo zatvori tu vezu, gost preskoči poruku.

## Glas (2026-11-30)
- Online: samo između igrača iz iste grupe (`backend/src/voice.ts`: `VoiceService.pairs`; gost nema grupe).
- LAN (protokol v8): svi u sobi. Domaćin prenosi spajanje kroz LAN vezu: klijent šalje `{ t: 'voice', m: VoiceClientMessage }`, domaćin šalje `{ t: 'voice', m: VoiceHostMessage }` (`RoomHost` sa opcijom `voice: { iceServers }`; online soba je nema, pa server poruku `voice` na kanalu meča ignoriše i provjera grupe se ne može zaobići).
- Poseban kanal Colyseus sobe `VOICE_MESSAGE` (`protocol/src/voice.ts`), poruke meča se ne mijenjaju. Klijent: `voice { on }`, `muted { muted }`, `signal { to, signal }`; server: `state { iceServers, peers, me }` (peers = igrači iz moje grupe u sobi) i `signal { from }`. Server prenosi signal samo kad su oba uključila glas i dijele grupu.
- WebRTC telefon ↔ telefon (`react-native-webrtc`, `app/src/net/voice.ts`): par ima jednu vezu, offer šalje manji playerId (`voiceOfferer`), ICE prije remote opisa čeka u redu, jedan novi pokušaj kad veza padne. Zvuk ide na zvučnik (`PeakSound.voiceAudio`: MODE_IN_COMMUNICATION + zvučnik ili slušalice). Ništa se ne snima.
- ICE: STUN (default Googleov), TURN iz okruženja (`VOICE_TURN_URLS`, `VOICE_TURN_SECRET`: coturn use-auth-secret, lozinka = HMAC-SHA1 nad `istek:playerId`).
- UI: panel "Glas sa grupom" u sobi prije meča, dugme 🎙 u partiji (dodir = uključi / utišaj, dug pritisak = isključi), u listi igrača 🔊/🔈 utišava jednog igrača kod sebe.

## Postavke sobe i Igraj opet (protokol v9, 2026-12-01)
- `RoomSettings` (`rules-schema/src/room-settings.ts`): `sub` (Peaks način `tripeaks` | `golf` | `pyramid` | `mahjong`, Spider / FreeCell težina, Spin Yamb `sprint` | `classic`), `sameDeal` (isti raspored / spinovi / kocke za sve ili svako svoje), `timeSec` (partija; u Spin Yambu runda), `firstEnds` (prvi koji završi zaustavlja partiju), Spin Yamb `rounds` i `elimination`, Kockice `target`. `applyRoomSettings(game, rules, s)` mijenja samo ta polja u pravilima utrke; `defaultRoomSettings` ih čita iz pravila. Spin Yamb po zadanom ima `sameDeal: false` (svako svoje spinove), ostale igre `true`.
- Svako svoje dijeljenje: seed igrača je `playerSeed(seed, playerId, false)` = `seed~playerId`; oblik stola (Peaks raspored) ostaje isti. `start` šalje seed igrača, `MatchReplay.seed` ga nosi, a `verifyMatch` ga ne uzima od klijenta nego ga izvede iz seeda meča.
- `RoomInfo.settings` (svi vide u lobiju) i `RoomInfo.editable` (LAN i privatna online soba). Klijent: `{ t: 'settings', settings }` (samo vlasnik, u lobiju; `RoomHost.changeSettings` pozove `configure(settings)` koji napravi novu partiju: pravila + raspored) i `{ t: 'rematch' }` (samo vlasnik, poslije kraja; `RoomHost.rematch`: isti igrači, ko je izašao ili nije spojen ispada, novi seed i id meča iz `onRematch`, nova partija po istim postavkama, status `lobby`). Greška ide kao `startFailed` (`NOT_HOST`, `NOT_EDITABLE`, `NOT_IN_LOBBY`, `NOT_ENDED`, `BAD_SETTINGS`).
- Online: opcija sobe `variant` (i u `filterBy`) je izabrani način ili težina (`roomSub`; Kockice `standard`, stari Peaks klijent `classic` = bilo koji raspored osim Mahjonga), pa brzi meč spaja samo isti izbor. Javni meč igra zadane postavke (`editable` nema); privatna soba: vlasnik mijenja postavke, Igraj opet otključa sobu.
- Aplikacija: `RoomSettingsPanel` u lobiju (vlasnik bira čipovima, ostali vide sažetak), `changeRoomSettings`, `rematchRoom` (`src/net/match.ts`), dugme "Igraj opet" u `RankingOverlay` (vlasnik; ostali čekaju), a poruka `room` sa statusom `lobby` briše prethodni meč i sve vraća na ekran sobe (`MatchStore.roomScreen`). LAN i online primaju način / težinu sa ekrana igre (`sub`).

## Zaključana soba i lista soba (protokol v10, 2026-12-06, PLAN A13.1)
- `RoomSettings.visibility`: `code` (zadano online: samo kod ili QR), `open` (na listi soba, ulazi svako; zadano na LAN-u), `locked` (na listi sa katancem, ulaz sa šifrom). Šifra (`RoomPasswordSchema`, 4–12 znakova) nije u postavkama ni u `RoomInfo`: vlasnik je šalje u `{ t: 'settings', settings, password? }` (bez `password` ostaje stara; zaključavanje bez šifre = `startFailed` `NO_PASSWORD`; druga vidljivost je briše). Drži je samo `RoomHost` u memoriji.
- `join.password`: novi igrač u zaključanoj sobi treba tačnu šifru (`RoomHost.checkPassword`, razmaci na krajevima se ne broje). Bez šifre ulaze vlasnik, ko je već bio u sobi (izlazak iz lobija i povratak, ko je ušao prije zaključavanja) i ko je `admit`-ovan. Pogrešna šifra = `error` `WRONG_PASSWORD` i zatvorena veza; 5 pogrešnih po igraču ili 30 za sobu u minuti = `TOO_MANY_TRIES` dok minuta ne prođe.
- Online: `joinById(kod, { accessToken, password })`; `RaceRoom.onAuth` provjeri šifru (greška `WRONG_PASSWORD` / `TOO_MANY_TRIES`), a igrač sa važećim pozivom u sobu od nekog iz sobe (`SocialService.invitedTo`) ulazi bez nje. Privatna soba piše u metapodatke `visibility`, `hostName`, `timeSec`, `sameDeal`, `firstEnds` (`RoomListingMeta`). `GET /rooms/open?game=&variant=` (javno) vraća otvorene i zaključane sobe u lobiju koje nisu pune: `{ code, gameId, sub, hostName, clients, maxClients, locked, timeSec, sameDeal, firstEnds }`, nikad šifru.
- LAN: domaćin objavljuje mDNS `txt.lock = '1'` za zaključanu sobu; soba `code` i soba u meču se ne objavljuju (promjena vidljivosti, načina ili statusa = unpublish + publish). `FoundRoom.locked`.
- Aplikacija: red "Ko vidi sobu" u `RoomSettingsPanel` (vlasnik vidi svoju šifru i može je promijeniti), lista **Sobe** na ekranu Online (`listOpenRooms`, osvježava se svakih 5 s), 🔒 u listi LAN soba i uz kod sobe, `PasswordPrompt` (dodir na zaključanu sobu, ili poslije `WRONG_PASSWORD` kod ulaza kodom ili QR-om: `MatchStore.lastJoin`).

## Takmičenje (2026-12-21, PLAN A20)
- `RoomSettings.ranked` (samo Peaks TriPeaks / Golf / Piramida, `isCompetitionGame`): `lockCompetition` u `RoomHost` tada drži zadane postavke (`COMPETITION`: 10 rundi, 90 s, −5 s po rundi, jedina prepreka katanac sa 1 ključem; `series.keyFrom` `{ maybe: 3, always: 7 }` = runde 1–2 bez njega, 3–6 slučajno, od 7. uvijek), a slobodni ostaju način, vidljivost i tema domaćina. `startRoomSettings` = polazne postavke sobe; `competitionSettings(sub, false)` = iste postavke za zabavu.
- Karta: `POST /competition/start { variant, group? }` → `{ ticket, seed, ruleSetId, rulesVersion, rules }`. Domaćin (LAN ili solo) prije `start()` zove `RoomHost.setTicket({ ticket, seed })`, a karta ide svima u `start.ticket`. Seed runde `i` (od 0) je `seriesSeed(seed, i)`; `onRematch(i)` ga vraća za sljedeću rundu, a bez argumenta je nova igra.
- Rezultat: svaki igrač sam šalje svoje akcije svih rundi na `POST /competition/results { ticket, ruleSetId, rulesVersion, seed, games: [{ actions }] }`; server ponovi sve runde i upiše jedan zbir. Bez karte (`settings`) ili sa manje rundi = samo nagrada. Online sobu upisuje sam server (`RaceRoom`).
- `RoomHostOptions.solo` = soba za jednog igrača (solo serija u aplikaciji preko `LoopbackTransport`).
- `RoomListingMeta.ranked`, `GET /rooms/open` vraća `ranked`.

## Serija partija i tema domaćina (protokol v11, 2026-12-06, PLAN A13.2 i A13.3)
- `RoomSettings.series` (`{ games: 1–10, timeStepSec: 0–30, obstacles: SeriesObstacle[] }`; aplikacija nudi 1 / 3 / 5 / 10 i 0 / 5 / 10 / 15 s) i `RoomSettings.hostTheme` (ključ teme). Za sada samo Peaks bez Mahjonga (`seriesGames(game, s)`; `configure` u `RaceRoom` i LAN domaćinu skida `series` drugim igrama). `seriesGameSettings(s, i)` daje postavke partije `i`: `timeSec - timeStepSec * i`, nikad ispod 30 s (ni ispod početnog ako je ono kraće).
- Tok (`RoomHost`): `start` → partija → `end` sa `series` (tabela) → pauza `SERIES_PAUSE_MS` (10 s) ili `{ t: 'next' }` vlasnika (drugi dobiju `startFailed` `NOT_HOST`) → novi `start` (`start.series = { game, of }`) → … → zadnji `end` sa `series.final`, kad je `ranking` konačni poredak po zbiru, a status `ended` (Igraj opet kao i inače).
- Svaka partija je običan meč: novi seed i `matchId` iz `onRematch` (`configure(settings, { index, of, seed })` pravi sto), `onEnd` za svaku (server provjeri replay i dijeli nagrade po partiji). Dok traje pauza akcije se odbijaju; igrač koji uđe ponovo dobije zadnji `end`.
- `SeriesTable`: `{ game, of, rows: [{ playerId, name, place, gameScore, total, move }], nextInMs: number | null, final }` (`move` = pomak u ukupnom poretku od prošle partije, + = gore).
- Sto partije: `seriesLayout({ variant, seed, index, of, obstacles, keys })` (`series.keys`: broj ključeva 1 / 2 / 3 / `random`, bez polja 2; stari klijent polje ignoriše) iz `@peakspin/engine-peaks` (čisto, iz seeda partije), pa server i LAN domaćin prave isti sto i bez interneta.
- Tema domaćina je samo kozmetika: klijent je crta (`useThemeOverride` u `match.ts`) dok soba nije u lobiju; server je ne provjerava osim oblika ključa.
- Lista soba: `RoomListingMeta.games`, `GET /rooms/open` vraća `games` kad je serija.
- Bot: `pnpm lan:bot online create forest 3` pravi privatnu Peaks sobu sa temom i serijom i kreće 8 s poslije ulaska drugog igrača; bot koji ulazi (`online KOD`) ostaje kroz cijelu seriju.

## Zabavni mod (protokol v12, 2026-12-06, PLAN A13.5)
- `RoomSettings.fun: true` uključuje mod u privatnoj online i LAN sobi. `RoomHost` ga poštuje samo kad je soba `editable` (javni brzi meč ga nema), lista soba ga pokazuje (`RoomListingMeta.fun`, `GET /rooms/open` vraća `fun: true`).
- Klijent → domaćin: `{ t: 'tease', to: playerId | 'all', kind: 'emoji' | 'shake' | 'sound' | 'blot', pick?: 0–9 }` (`pick` = koji smajli iz `TEASE_EMOJIS` ili zvuk iz `TEASE_SOUNDS`).
- Domaćin uvijek odgovori pošiljaocu `{ t: 'teaseAck', sent, left }` (`sent` = koliko je primalaca dobilo efekt, `left` = još dozvoljenih u partiji). Odbija (`sent: 0`) kad: mod nije uključen, soba ne igra ili je pauza serije, pošiljalac još igra (njegovo stanje nije `ended`), prošlo je manje od `TEASE_SENDER_GAP_MS` (3 s) od njegovog zadnjeg efekta, ili je poslao `TEASE_MAX_PER_GAME` (15).
- Primaoci: drugi povezani igrači čije stanje je `playing` (i odgovara `to`) i koji nisu dobili efekt u zadnjih `TEASE_RECIPIENT_GAP_MS` (2 s). Svaki dobije `{ t: 'teased', from, name, kind, pick? }`.
- Brojači se nuliraju sa svakim `start` (i svakom partijom serije). Efekti nisu akcije: ne ulaze u stanje, replay ni provjeru rezultata.
- Aplikacija: `sendTease` / `teaseEvents` / `MatchStore.teaseLeft` u `match.ts`, crtež u `components/race/Tease.tsx` (`TeaseBar` u `RankingOverlay` dok se čeka, `TeaseLayer` i `TeaseShake` u `App.tsx`; ništa ne hvata dodir).

## Ne ljuti se: igra na poteze (protokol v15, 2026-12-15, PLAN A16.8)
- Ista soba i isti `RoomHost` kao utrka, ali partija je JEDNA za sve: domaćin drži stanje preko adaptera `TurnGame` (`net/src/turn.ts`: `LudoTurn`, `FiveTurn`; `room.ts`: `setupTurn`, `applyTurn`, `turnSchedule`), `slot.state` ostaje prazan. Adapter zna engine, akcije telefona (`fromClient`), bota, sat poteza, trajanje animacije i poredak; nova igra na poteze = novi adapter.
- `MatchSetup` za `gameId: 'ludo'`: `setup.colors` (boje po mjestu, `ludoColors(n)`: 2 = zelena i žuta naspram, 3, 4) i `setup.seats` (`{ playerId, name, bot? }` po mjestu; domaćin ih upiše pri startu). Start nosi `seed: 'hidden'`: kocka zavisi od seeda, pa ga telefon ne dobija.
- Telefon šalje samo `{ type: 'roll' }`, `{ type: 'move', piece }` ili (Zabava, faza 4) `{ type: 'power', power, piece?, target? }` (`power` iz `LUDO_POWERS`; `at` se zanemaruje); `seat` i `at` postavlja domaćin. Tuđi potez = `rejected` (`NOT_YOUR_TURN`), prije odbrojavanja `NOT_STARTED`, ostalo `HOST_ONLY`.
- Domaćin poslije svake akcije šalje svima `{ t: 'shared', i, state, events }` (`i` = redni broj akcije, `state` bez `seed`). Povratak u meč dobije `start` + `shared` sa trenutnim stanjem i praznim `events`.
- `RoomSettings.powers` (faza 4, bez nove verzije protokola): `true` = `rules.powers.enabled` (Zabava, "?" polja); javni brzi meč je Klasik. `ludoAnimMs` dodaje `powerPicked` 1400 ms (kartica pojačanja koju vide svi), `powerUsed` 1000 ms, `skipped` 700 ms, `trap` 1050 ms (bomba) ili 500 ms.
- Engine v7 (2026-12-16, protokol ostaje v20): "?" polja i zamke niču postepeno (`powers.every`, `traps.every`); stari telefon u sobi ih crta preko postojećih događaja `powerSpawned` / `trapSpawned`.
- Protokol v20 (2026-12-16): Ne ljuti se engine v6, kartice 💣 Bomba, 🛏️ Krevet (`power` akcija nosi `field`) i 🔁 Odigraj opet (nova akcija `pass`, događaji `extraOffer` / `passed`). `LudoTurn.fromClient` propušta `field` i `pass`. Stara pravila iz baze dobiju nove kartice kroz `withLudoPowers` u `applyRoomSettings`.
- Protokol v19 (2026-12-16): zamke bomba i krevet (engine v5) i `match.setup.bots`. `RoomSettings.traps` (bez upisa = uključene, i u Klasiku i u javnom brzom meču); telefon bez v19 ne zna crtati zamke.
- `RoomSettings.seats` (2–4, zadano 4) i `bots` (`easy` | `medium` | `hard`, bez polja = samo ljudi): ljudi sjedaju redom ulaska, prazna mjesta dobiju botove (`bot:<mjesto>`, "Bot N"). Igrača koji izađe ili izgubi vezu na njegovom potezu igra srednji bot (`ludoBotFor`), dok se ne vrati. Sa botovima je `minPlayers` 1 u privatnoj i LAN sobi; javni brzi meč traži 2 čovjeka.
- Tempo: bot baca poslije `LUDO_BOT_ROLL_MS` (900) i pomjera poslije `LUDO_BOT_MOVE_MS` (700) + trajanje animacije prethodnog (`ludoAnimMs(events)`); sat poteza (`rules.turn.timeSec`, iz `timeSec` sobe) šalje `timeout` poslije `phaseStartMs + limit + animacija`. Kraj `rules.end.mode` = `ranking` (do kraja) ili `firstFinish` (`firstEnds` sobe).
- Poredak: bodovi 10 × (broj igrača − mjesto) + pojedene figure, `detail` = figure u kućici; `progress` šalje pojedene (score) i udio figura u kućici. Replay: jedan zajednički (start + sve akcije) za svakog čovjeka, `verifyMatch` ga ponovi `LudoEngine`-om bez provjere brzine.

## Iks-oks: igra na poteze (protokol v18, 2026-12-16, PLAN A18.4)
- Adapter `TictacTurn` u `net/src/turn.ts`: `MatchSetup` `{ gameId: 'tictac', rules: TictacRules, setup: { colors: [0, 1], seats? } }`, uvijek dva mjesta (prazno mjesto i igrača koji izađe zamijeni bot), start sa `seed: 'hidden'`.
- Način je `variant` sobe (`classic` | `nesting` | `ultimate`, `validRoomSub`); brzi meč spaja samo isti način. Pravila sobe = `tictac-default` + `withTictacMode`.
- Telefon šalje `{ type: 'place', cell, size? }`, `{ type: 'move', from, to }` (Babuške) ili `{ type: 'resign' }`.
- `RoomSettings`: `bots` (težina bota), `timeSec` (zadano 15): sat poteza istekne = `timeout` (potez se preskače). Nema reda Mjesta ni Kraj.
- Tempo: bot igra poslije `TICTAC_BOT_MS` (600) + `tictacAnimMs(events)` (znak 380, premještanje 450, Spužva 300, osvojena mala tabla 450, puna 250, preskok 500).
- Poredak: pobjednik prvi; neriješeno = oba prva. Online rang lista `tictac` je zbir `tictacPoints`: `RaceRoom.onEnd` uzme `host.tictacOutcome`.

## Pet u nizu: igra na poteze (protokol v17, 2026-12-16, PLAN A18.3)
- Isto kao Ne ljuti se (adapter `FiveTurn`): `MatchSetup` `{ gameId: 'five', rules: FiveRules, setup: { colors, seats? } }`, boje po mjestu redom (0 tirkizna, 1 koralna, 2 žuta, 3 ljubičasta), start sa `seed: 'hidden'` (seed ne treba telefonu, ali isto pravilo).
- Telefon šalje `{ type: 'place', x, y }` (polje u trenutnoj tabli, `x`/`y` od 0 do `state.size - 1`) ili `{ type: 'resign' }`.
- `RoomSettings.seats` 2–4 (zadano 2), `bots`, `timeSec` (5–120, zadano 10): sat poteza istekne = `timeout` (igrač preskače potez). 3 i 4 igrača igraju četiri u nizu.
- Tempo: bot igra poslije `FIVE_BOT_MS` (650) + `fiveAnimMs(events)` (kamenčić 280, rast table 200, zvijezda 350, dupli potez 650, preskok 500).
- Poredak: pobjednik prvi, ostali po najdužem nizu; neriješeno = svi prvi. Bodovi sobe 10 × (igrača − mjesto), neriješeno 5; `detail` = najduži niz. Online rang lista `five` je zbir `fivePoints` (kao Ne ljuti se): `RaceRoom.onEnd` uzme `host.fiveOutcome`.

## Saće: utrka (protokol v16, 2026-12-16, PLAN A18.2)
- `MatchSetup` `{ gameId: 'hexa', rules: HexaRules, setup: {} }`, pravila utrke `hexa-race` (3 min, isti komadi za sve, bez pomoći). Sve ostalo kao Slagalica: postavke `timeSec`, isti / svoj raspored, kraj samo na sat, `progress` = proteklo vrijeme / rok, poredak bodovi pa redovi (`detail`).
- Dvoboj: postavka `versus`; domaćin prosljeđuje `attack{stones}` (`relayAttacks`), primalac upiše `stones{count}`.
- Aplikacija: `HexaScreen` mode `race`. Stari klijent (protokol < 16) ne vidi Saće sobe.

## Slagalica: utrka (protokol v14, 2026-12-15, PLAN A17)
- `MatchSetup` `{ gameId: 'blockfit', rules: BlockFitRules, setup: {} }`. Pravila utrke `blockfit-race`: isti komadi za sve (seed), bez pomoći table (`pieces.assist: false`), 3 min. Postavke sobe: samo `timeSec` (1–10 min) i isti / svoj raspored; kraja "prvi" nema (`firstEnds` je uvijek false, lobi ne nudi red Kraj).
- Klijent šalje svako postavljanje (`place`) i tick kad mu istekne vrijeme; domaćin tiče igrače koji to nisu sami poslali (`deadlineOf` = `timeLimitMs`). Ko ostane bez mjesta (`noMoves`) završi svoju partiju i čeka ostale sa svojim bodovima.
- `progress`: `score`, `progress` = proteklo vrijeme / rok. Poredak: bodovi, pa linije (`detail`).
- Dvoboj (2026-12-15, bez nove verzije protokola): postavka sobe `versus` = `versus.enabled`. Domaćin šalje događaj `attack{stones}` isto kao kod Blokova (`relayAttacks`, poruka `{ t: 'attack', from, lines }`, `lines` = broj kamena, najviše 40), a primalac ga upiše kao svoju akciju `stones{count}` (rng tok `versus`, pa replay ostaje deterministički).
- Aplikacija: `BlockFitScreen` mode `race` (`BlockFitRace`), `OpponentsBar` iznad table, `useBottomRow` stavlja 👥 i mikrofon ispod ladice, ⚔️ Dvoboj u HUD-u i popupi za poslano / primljeno kamenje. LAN bot: `pnpm lan:bot host blockfit` (backend; dvoboj uključen, `BOT_VERSUS=0` ga gasi).

## Padajući blokovi: utrka i dvoboj (protokol v13, 2026-12-14, PLAN A16)
- `MatchSetup` `{ gameId: 'blocks', rules: BlocksRules, setup: {} }`. Postavke sobe: `timeSec` (1–10 min), `firstEnds` = `race.endMode` `lastStanding` (kad igra još samo jedan, domaćin pošalje `raceEnd`), `versus` = `versus.enabled` (dvoboj, bira vlasnik privatne i LAN sobe).
- Klijent pušta vrijeme lokalno (tick svaki frejm se ne šalje), šalje poteze i samo tick koji završi partiju. Kad nema roka (`timeLimitMs` 0), domaćin ne tiče.
- Dvoboj: kad potez igrača napravi događaj `attack`, domaćin pošalje `{ t: 'attack', from, lines }` svakom drugom igraču čije stanje je `playing`. Primalac ga upiše kao svoju akciju `garbage{lines}` i pošalje je kao običnu akciju (nije `HOST_ONLY`), pa je redoslijed sa njegovim potezima isti kod domaćina, na telefonu i u replayu. Napad koji stigne kad je primalac već napunio tablu se ne upiše.
- `progress` za blokove: `score`, `progress` = proteklo vrijeme / rok (bez roka redovi / 40), `heights` = visina svake kolone (mala tabla protivnika).
- Poredak: dvoboj prvo igrači koji nisu napunili tablu (bodovi, pa redovi), pa ostali po tome ko je duže izdržao (`nowMs`); utrka bez dvoboja po bodovima, pa redovima. Provjera tempa (`timingReport`) za blokove gleda samo okret, čuvaj i bacanje, jer držano dugme ponavlja pomak brže od 80 ms.
- Aplikacija: `attackEvents` u `match.ts`, `BlocksScreen` mode `race` (`BlocksRace`), `MiniBoard` u kolonama, `useBottomRow` stavlja 👥 i mikrofon između table i dugmadi.
