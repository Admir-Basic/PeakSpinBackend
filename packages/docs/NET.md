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
pnpm lan:bot host spinyamb   # ili peaks
```

Na pravoj mreži: `pnpm lan:bot join 192.168.x.y KOD`, ili telefon ulazi na IP računara. mDNS ne radi kroz NAT emulatora, zato je tu ručni unos.

## Server (`backend`)

```bash
pnpm start           # (u backend/) Colyseus ws://0.0.0.0:2567 + REST http://0.0.0.0:2568
pnpm dev             # isto, sa restartom na izmjenu
pnpm lan:bot online KOD              # bot ulazi u online sobu (SERVER_URL=ws://...)
pnpm lan:bot online quick spinyamb   # bot traži brzi meč
```

- **Soba `race`** (`RaceRoom.ts`): `filterBy(['gameId', 'mode', 'variant'])`. Opcije su `{ gameId: 'peaks' | 'spinyamb' | 'freecell', mode: 'quick' | 'private', variant? }` (Peaks: `variant` = `mahjong` | `classic`). FreeCell utrka radi kao Peaks: svako igra svoje stanje istog seeda, napredak = karte u kućama / 52, `race.endMode` = `timer` | `firstSolve`. `PROTOCOL_VERSION = 7` (5: prepreke u rasporedu i nova pravila; 6: Kockice; 7: Spider). Spider utrka radi kao FreeCell (napredak = nizovi / 8, `race.endMode` timer | firstSolve). Kockice utrka radi kao FreeCell: svako igra svoje stanje istog seeda, napredak = upisani bodovi / cilj, `race.endMode` = `timer` | `firstTarget`.
  - `quick`: `joinOrCreate` spaja igrače. Kreće sama kad je soba puna, ili `quickStartMs` (10 s) poslije što ih je dovoljno.
  - `private`: `create` pa `joinById(KOD)`. **Kod sobe je `roomId`** (5 znakova). Pokreće je vlasnik (prvi igrač) porukom `{ t: 'start' }`. Ako ne može, dobije `startFailed`.
  - Kad meč počne, soba se zaključa. Pravila bira server (`config.ts`), nikad klijent.
- **Prekid veze**: Colyseus SDK se sam ponovo spaja (`allowReconnection`, `room.reconnectGraceSec` = 30 s). Server tada ponovo pošalje `start` sa svim akcijama igrača, a usred pauze i tabelu poretka. Klijent odigra akcije i nastavlja.
- **Kraj meča**: `RoomHost.onEnd` daje replay svakog igrača. Server ga ponovo odigra (`verifyMatch`: `verifyReplay` + hash pravila/setupa + tempo: 5 ljudskih akcija zaredom brže od 80 ms je "sumnjivo"). Rezultat čuva u Postgresu (`Match`, `MatchPlayer`).
- **REST** (Fastify, port 2568):
  - `GET /health`
  - `GET /rooms` (javne sobe koje čekaju)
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
