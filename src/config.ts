import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_DATABASE_URL } from './db';
import { DEFAULT_GEO_DB } from './geo';
import { pushConfig, type PushConfig } from './push';
import {
  PEAKS_DEFAULT_RULES,
  PeaksLayoutSchema,
  SPINYAMB_MULTIPLAYER_RULES,
  FREECELL_MULTIPLAYER_RULES,
  KOCKICE_DEFAULT_RULES,
  BLOCKS_RACE_RULES,
  type BlocksRules,
  BLOCKFIT_RACE_RULES,
  type BlockFitRules,
  SPIDER_MULTIPLAYER_RULES,
  type FreeCellRules,
  type KockiceRules,
  type SpiderRules,
  type PeaksLayout,
  type PeaksRules,
  type SpinYambRules,
} from '@peakspin/rules-schema';

const root = fileURLToPath(new URL('../', import.meta.url));

/**
 * Konfiguracija servera (okruženje + defaulti za lokalni razvoj).
 * Pravila za mečeve dolaze iz objavljenih RuleSetova u bazi (admin); `rules` su samo defaulti.
 * Klijent nikad ne bira pravila (fer igra).
 */
export interface ServerConfig {
  gamePort: number;
  httpPort: number;
  host: string;
  rules: { peaks: PeaksRules; spinyamb: SpinYambRules; freecell: FreeCellRules; kockice: KockiceRules; spider: SpiderRules; blocks: BlocksRules; blockfit: BlockFitRules };
  rulesVersion: number;
  /** layouti za utrku (skup "quick") */
  layouts: PeaksLayout[];
  /** kampanje iz `pnpm gen:campaign` (PLAN A8.4): rasporedi i kampanje koje server objavi kad je verzija veća */
  campaignSeed: CampaignSeed;
  /** brzi meč: koliko čekati na još igrača kad ih ima dovoljno (ms) */
  quickStartMs: number;
  /** odbrojavanje prije svake partije u sobi (ms); bez polja = zadano (3 s), testovi ga skrate */
  raceCountdownMs?: number;
  /** Postgres (Prisma); lokalno `pnpm db:up` */
  databaseUrl: string;
  /** potpis access tokena (HS256); u produkciji obavezno iz okruženja */
  jwtSecret: string;
  /** token za /admin rute (header x-admin-token); u produkciji obavezno iz okruženja */
  adminToken: string;
  /** dozvoljeni `aud` u Google / Apple ID tokenima (prazno = ta prijava je isključena) */
  googleClientIds: string[];
  appleClientIds: string[];
  /** adresa Colyseus servera koju aplikacija dobije iz GET /client-config (null = ista adresa, gamePort) */
  publicGameUrl: string | null;
  /** SMTP za kodove za prijavu (`smtps://user:pass@host:465` ili `smtp://…:587`); prazno = konzola */
  smtpUrl?: string;
  mailFrom?: string;
  /** kamo ide email o novoj poruci sa kontakt forme (prazno = samo dashboard + konzola) */
  contactEmail?: string;
  /**
   * PLAN A9.3: nagrađena reklama bez AdMob SSV-a (`POST /ads/dev-reward`, `POST /iap/dev-purchase`). Samo za razvoj:
   * test reklame nemaju SSV prema našem serveru. U produkciji je uvijek isključeno.
   */
  devRewards: boolean;
  /** javni ključevi za provjeru potpisa AdMob SSV-a */
  admobKeysUrl: string;
  /** RevenueCat webhook: vrijednost Authorization zaglavlja (podesi se u RevenueCatu); prazno = webhook isključen */
  revenueCatWebhookAuth?: string;
  /** RevenueCat tajni API ključ (`POST /iap/refresh` čita kupovine igrača); prazno = isključeno */
  revenueCatSecretKey?: string;
  /** glas u online sobi (samo ljudi iz iste grupe): STUN i TURN (coturn use-auth-secret) */
  voice: { stunUrls: string[]; turnUrls: string[]; turnSecret?: string; turnTtlSec: number };
  /** push obavijesti (src/push.ts): Android preko FCM (servisni nalog Firebase projekta), iOS preko APNs (.p8 ključ) */
  push: PushConfig;
  /**
   * Fastify `trustProxy` (PLAN A14.1): iza nginxa `req.ip` treba biti IP igrača iz X-Forwarded-For. `TRUST_PROXY`:
   * prazno = ne (server direktno na internetu), `true` / `1`, broj skokova ili lista adresa (`127.0.0.1`, `loopback`).
   */
  trustProxy: boolean | string | ((addr: string, hop: number) => boolean);
  /** PLAN A14.1: MMDB baza država (`pnpm geo:update`); `GEOIP_DB` */
  geoDbPath: string;
  /** zaglavlje sa državom koje postavlja proxy (Cloudflare: `cf-ipcountry`); prazno = samo baza. Samo iza tog proxyja! */
  geoHeader?: string;
  /**
   * PLAN A14.2: AdMob izvještaj (AdMob API, OAuth korisnika vlasnika naloga; `pnpm admob:auth` daje refresh token).
   * Bez svih četiri vrijednosti izvještaj se ne čita.
   */
  admobReport?: { publisherId: string; clientId: string; clientSecret: string; refreshToken: string };
  /**
   * Nalozi za dashboard: `required` = svaka /admin ruta traži prijavljenog admina (produkcija); `owner` = vlasnik koji se
   * napravi pri prvom pokretanju kad nema nijednog naloga (lozinka `ADMIN_OWNER_PASSWORD`, inače dosadašnja `DASHBOARD_PASSWORD`).
   */
  adminAccounts: { required: boolean; owner: { username: string; email: string; password?: string } };
}

const list = (v: string | undefined) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

export function parseTrustProxy(v: string | undefined): ServerConfig['trustProxy'] {
  const t = (v ?? '').trim();
  if (!t || t === '0' || t === 'false') return false;
  if (t === '1' || t === 'true') return true;
  // broj = vjeruj tolikom broju proxyja ispred servera (kao Fastify za broj)
  if (/^\d+$/.test(t)) {
    const hops = Number(t);
    return (_addr, hop) => hop < hops;
  }
  return t;
}

function admobReportConfig(env: Record<string, string | undefined>): ServerConfig['admobReport'] {
  const publisherId = env.ADMOB_PUBLISHER_ID?.trim();
  const clientId = env.ADMOB_CLIENT_ID?.trim();
  const clientSecret = env.ADMOB_CLIENT_SECRET?.trim();
  const refreshToken = env.ADMOB_REFRESH_TOKEN?.trim();
  return publisherId && clientId && clientSecret && refreshToken ? { publisherId, clientId, clientSecret, refreshToken } : undefined;
}

export function loadLayouts(dir = join(root, 'packages/docs/examples/layouts')): PeaksLayout[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => PeaksLayoutSchema.parse(JSON.parse(readFileSync(join(dir, f), 'utf8'))));
}

export interface CampaignSeed {
  layouts: PeaksLayout[];
  campaigns: unknown[];
}

/** Generisani sadržaj kampanja: `layouts/campaign/*.json` i `campaigns/*.json` (nema foldera = prazno). */
export function loadCampaignSeed(dir = join(root, 'packages/docs/examples')): CampaignSeed {
  const read = (d: string) => (existsSync(d) ? readdirSync(d).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(d, f), 'utf8')) as unknown) : []);
  return { layouts: read(join(dir, 'layouts/campaign')).map((l) => PeaksLayoutSchema.parse(l)), campaigns: read(join(dir, 'campaigns')) };
}

const DEV_SECRETS = new Set(['dev-jwt-secret-promijeni-u-produkciji', 'dev-admin']);

/** U produkciji (NODE_ENV=production) server ne kreće sa dev tajnama ili prekratkim tajnama. Vraća listu problema. */
export function productionProblems(cfg: Pick<ServerConfig, 'jwtSecret' | 'adminToken'>, env: Record<string, string | undefined> = process.env): string[] {
  if (env.NODE_ENV !== 'production') return [];
  const out: string[] = [];
  for (const [name, value] of [['JWT_SECRET', cfg.jwtSecret], ['ADMIN_TOKEN', cfg.adminToken]] as const) {
    if (DEV_SECRETS.has(value)) out.push(`${name} je razvojna vrijednost`);
    else if (value.length < 24) out.push(`${name} je prekratak (najmanje 24 znaka)`);
  }
  if (!env.DATABASE_URL) out.push('DATABASE_URL nije postavljen');
  return out;
}

export function defaultConfig(over: Partial<ServerConfig> = {}): ServerConfig {
  return {
    gamePort: Number(process.env.GAME_PORT ?? 2567),
    httpPort: Number(process.env.HTTP_PORT ?? 2568),
    host: process.env.HOST ?? '0.0.0.0',
    rules: { peaks: PEAKS_DEFAULT_RULES, spinyamb: SPINYAMB_MULTIPLAYER_RULES, freecell: FREECELL_MULTIPLAYER_RULES, kockice: KOCKICE_DEFAULT_RULES, spider: SPIDER_MULTIPLAYER_RULES, blocks: BLOCKS_RACE_RULES, blockfit: BLOCKFIT_RACE_RULES },
    rulesVersion: 1,
    layouts: loadLayouts(),
    campaignSeed: loadCampaignSeed(),
    quickStartMs: 10_000,
    databaseUrl: process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL,
    jwtSecret: process.env.JWT_SECRET ?? 'dev-jwt-secret-promijeni-u-produkciji',
    adminToken: process.env.ADMIN_TOKEN ?? 'dev-admin',
    googleClientIds: list(process.env.GOOGLE_CLIENT_IDS),
    appleClientIds: list(process.env.APPLE_CLIENT_IDS),
    publicGameUrl: process.env.PUBLIC_GAME_URL ?? null,
    smtpUrl: process.env.SMTP_URL || undefined,
    mailFrom: process.env.MAIL_FROM || undefined,
    contactEmail: process.env.CONTACT_EMAIL || undefined,
    devRewards: process.env.NODE_ENV !== 'production' && process.env.DEV_REWARDS !== '0',
    admobKeysUrl: process.env.ADMOB_KEYS_URL ?? 'https://www.gstatic.com/admob/reward/verifier-keys.json',
    revenueCatWebhookAuth: process.env.REVENUECAT_WEBHOOK_AUTH || undefined,
    revenueCatSecretKey: process.env.REVENUECAT_SECRET_KEY || undefined,
    voice: {
      stunUrls: process.env.VOICE_STUN_URLS !== undefined ? list(process.env.VOICE_STUN_URLS) : ['stun:stun.l.google.com:19302'],
      turnUrls: list(process.env.VOICE_TURN_URLS),
      turnSecret: process.env.VOICE_TURN_SECRET || undefined,
      turnTtlSec: Number(process.env.VOICE_TURN_TTL_SEC ?? 6 * 3600),
    },
    trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
    geoDbPath: process.env.GEOIP_DB || DEFAULT_GEO_DB,
    geoHeader: process.env.GEO_HEADER?.trim().toLowerCase() || undefined,
    admobReport: admobReportConfig(process.env),
    push: pushConfig(process.env),
    adminAccounts: {
      required: process.env.NODE_ENV === 'production',
      owner: {
        username: process.env.ADMIN_OWNER_USERNAME || 'admir',
        email: process.env.ADMIN_OWNER_EMAIL || 'admir.basic.dev@gmail.com',
        password: process.env.ADMIN_OWNER_PASSWORD || process.env.DASHBOARD_PASSWORD || undefined,
      },
    },
    ...over,
  };
}
