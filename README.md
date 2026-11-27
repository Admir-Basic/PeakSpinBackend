# PeakSpin backend

Colyseus (realtime sobe, port 2567) + Fastify (REST, port 2568) + Postgres (Prisma 7). Soba `race` omota `RoomHost` iz `@peakspin/net`, isti kod kao LAN domaćin na telefonu.

```bash
pnpm install
pnpm db:up         # Postgres u dockeru (port 5440)
pnpm db:migrate    # primijeni/napravi migracije
pnpm start         # ili pnpm dev (restart na izmjenu)
pnpm typecheck && pnpm test
```

Okruženje (`.env`, primjer u `.env.example`): `DATABASE_URL`, `JWT_SECRET`, `ADMIN_TOKEN`, `SMTP_URL`, `MAIL_FROM`, `GOOGLE_CLIENT_IDS`, `APPLE_CLIENT_IDS`, `PUBLIC_GAME_URL`. Svi imaju defaulte za lokalni razvoj; sa `NODE_ENV=production` server ne kreće sa dev tajnama.

Zajednički paketi su kopija u `packages/` (isti u app i dashboard repozitoriju): poslije izmjene `pnpm shared:push`, provjera `pnpm shared:check`.

- `src/app.ts`: `createServer(config, { db, mailer, verifiers })` (Colyseus + Fastify), koriste ga i testovi
- `src/auth/`: tokeni (JWT + refresh), gost, email kod, Google/Apple ID token, nadimak
- `src/RaceRoom.ts`: soba (brzi meč / privatna sa kodom = roomId, onAuth, prekid veze, brzi start)
- `src/content.ts`: RuleSetovi i nivoi (baza + keš u memoriji), `resolve` za mečeve
- `src/results.ts`: verifikacija i čuvanje mečeva (Match, MatchPlayer sa replayem)
- `prisma/schema.prisma`: šema; `src/generated/prisma`: generisan klijent (ne uređivati)

- `src/seasons.ts`, `src/leagues.ts`, `src/progress.ts`, `src/tournaments.ts`, `src/rewards.ts`, `src/social.ts`: sezone, lige, misije, turniri, nagrade i rang liste, prijatelji i grupe

Detalji: `packages/docs/NET.md`, `CLAUDE.md`.
