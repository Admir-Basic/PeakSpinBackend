import { existsSync, readFileSync } from 'node:fs';
import http2 from 'node:http2';
import type { FastifyInstance } from 'fastify';
import { SignJWT, importPKCS8 } from 'jose';
import { z } from 'zod';
import { currentRewardRules } from './rewards';
import type { Db } from './db';
import type { TokenService } from './auth/tokens';

/**
 * Push obavijesti (2026-12-15).
 * - Aplikacija javi token uređaja: `POST /push/token { platform, token, lang }` (Android = FCM token, iOS = APNs token),
 *   `DELETE /push/token { token }` kad igrač isključi obavijesti.
 * - Slanje: Android preko FCM HTTP v1 (servisni nalog Firebase projekta, `FCM_SERVICE_ACCOUNT`), iOS direktno preko APNs
 *   (`APNS_KEY`, `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_TOPIC`, `APNS_SANDBOX`). Bez ključeva se ništa ne šalje (tokeni se ipak pamte).
 * - Okidači: zahtjev za prijateljstvo, prihvaćen zahtjev, poziv u sobu (`SocialService.events`), puna energija (`energyTick`,
 *   svake 2 min, samo igrači koji nisu u aplikaciji) i obavijest iz dashboarda (`POST /admin/push/send`).
 * - Token koji store odbije (deinstalirana aplikacija) se briše.
 */
export interface PushConfig {
  /** JSON servisnog naloga (ili base64 JSON-a, ili putanja do fajla) */
  fcmServiceAccount?: string;
  apns?: { key: string; keyId: string; teamId: string; topic: string; sandbox: boolean };
}

const fileOr = (v: string) => (!v.trim().startsWith('{') && !v.includes('-----BEGIN') && existsSync(v) ? readFileSync(v, 'utf8') : v);

export function pushConfig(env: Record<string, string | undefined>): PushConfig {
  const apnsKey = env.APNS_KEY?.trim();
  return {
    fcmServiceAccount: env.FCM_SERVICE_ACCOUNT?.trim() || undefined,
    apns:
      apnsKey && env.APNS_KEY_ID && env.APNS_TEAM_ID
        ? { key: apnsKey, keyId: env.APNS_KEY_ID.trim(), teamId: env.APNS_TEAM_ID.trim(), topic: env.APNS_TOPIC?.trim() || 'com.peakspin', sandbox: env.APNS_SANDBOX === '1' }
        : undefined,
  };
}

export type PushPlatform = 'android' | 'ios';
export type Lang = 'bs' | 'en';
export interface PushMessage {
  title: string;
  body: string;
  /** šta aplikacija otvori na dodir (`type`, `route`) */
  data?: Record<string, string>;
}
export type SendResult = 'ok' | 'invalid' | 'error';
/** slanje na jedan uređaj; testovi ubace svoj */
export interface PushTransport {
  configured: Record<PushPlatform, boolean>;
  send(platform: PushPlatform, token: string, msg: PushMessage): Promise<SendResult>;
}

// ─────────────────────────── FCM (Android) ───────────────────────────

interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

function parseServiceAccount(raw: string): ServiceAccount | null {
  try {
    let text = fileOr(raw);
    if (!text.trim().startsWith('{')) text = Buffer.from(text, 'base64').toString('utf8');
    const sa = JSON.parse(text) as Partial<ServiceAccount>;
    return sa.project_id && sa.client_email && sa.private_key ? (sa as ServiceAccount) : null;
  } catch {
    return null;
  }
}

class FcmSender {
  private token: { value: string; until: number } | null = null;
  constructor(private readonly sa: ServiceAccount) {}

  private async accessToken() {
    if (this.token && this.token.until > Date.now() + 60_000) return this.token.value;
    const key = await importPKCS8(this.sa.private_key, 'RS256');
    const now = Math.floor(Date.now() / 1000);
    const assertion = await new SignJWT({ scope: 'https://www.googleapis.com/auth/firebase.messaging' })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
      .setIssuer(this.sa.client_email)
      .setAudience('https://oauth2.googleapis.com/token')
      .setIssuedAt(now)
      .setExpirationTime(now + 3600)
      .sign(key);
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
    });
    const j = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!res.ok || !j.access_token) throw new Error(`FCM OAuth ${res.status}`);
    this.token = { value: j.access_token, until: Date.now() + (j.expires_in ?? 3600) * 1000 };
    return j.access_token;
  }

  async send(token: string, msg: PushMessage): Promise<SendResult> {
    const res = await fetch(`https://fcm.googleapis.com/v1/projects/${this.sa.project_id}/messages:send`, {
      method: 'POST',
      headers: { authorization: `Bearer ${await this.accessToken()}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        message: {
          token,
          notification: { title: msg.title, body: msg.body },
          data: msg.data ?? {},
          android: { priority: 'HIGH', notification: { channel_id: 'general', sound: 'default' } },
        },
      }),
    });
    if (res.ok) return 'ok';
    const text = await res.text().catch(() => '');
    // 404 UNREGISTERED = aplikacija obrisana; 400 sa tokenom = pogrešan token
    if (res.status === 404 || (res.status === 400 && /registration token|UNREGISTERED|INVALID_ARGUMENT.*token/i.test(text))) return 'invalid';
    console.warn(`[push] FCM ${res.status} ${text.slice(0, 200)}`);
    return 'error';
  }
}

// ─────────────────────────── APNs (iOS) ───────────────────────────

class ApnsSender {
  private jwt: { value: string; until: number } | null = null;
  private session: http2.ClientHttp2Session | null = null;
  constructor(private readonly cfg: NonNullable<PushConfig['apns']>) {}

  private async bearer() {
    if (this.jwt && this.jwt.until > Date.now()) return this.jwt.value;
    // .p8 sadržaj (sa \n umjesto novih redova), base64 tog sadržaja ili putanja do fajla
    let pem = fileOr(this.cfg.key);
    if (!pem.includes('BEGIN')) pem = Buffer.from(pem, 'base64').toString('utf8');
    pem = pem.replace(/\\n/g, '\n');
    const key = await importPKCS8(pem, 'ES256');
    const value = await new SignJWT({}).setProtectedHeader({ alg: 'ES256', kid: this.cfg.keyId }).setIssuer(this.cfg.teamId).setIssuedAt().sign(key);
    // Apple: token vrijedi sat, novi najviše svakih 20 min
    this.jwt = { value, until: Date.now() + 40 * 60_000 };
    return value;
  }

  private connect() {
    if (this.session && !this.session.closed && !this.session.destroyed) return this.session;
    const s = http2.connect(this.cfg.sandbox ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com');
    s.on('error', () => s.destroy());
    s.on('goaway', () => s.close());
    // bez slanja 5 min: zatvori vezu
    s.setTimeout(5 * 60_000, () => s.close());
    s.unref();
    this.session = s;
    return s;
  }

  async send(token: string, msg: PushMessage): Promise<SendResult> {
    const auth = await this.bearer();
    const body = JSON.stringify({ aps: { alert: { title: msg.title, body: msg.body }, sound: 'default' }, ...(msg.data ?? {}) });
    return new Promise<SendResult>((resolve) => {
      let req: http2.ClientHttp2Stream;
      try {
        req = this.connect().request({
          ':method': 'POST',
          ':path': `/3/device/${token}`,
          authorization: `bearer ${auth}`,
          'apns-topic': this.cfg.topic,
          'apns-push-type': 'alert',
          'apns-priority': '10',
          'content-type': 'application/json',
        });
      } catch {
        return resolve('error');
      }
      let status = 0;
      let data = '';
      req.setEncoding('utf8');
      req.on('response', (h) => (status = Number(h[':status'])));
      req.on('data', (c: string) => (data += c));
      req.on('end', () => {
        if (status === 200) return resolve('ok');
        if (status === 410 || /BadDeviceToken|Unregistered|DeviceTokenNotForTopic/.test(data)) return resolve('invalid');
        console.warn(`[push] APNs ${status} ${data.slice(0, 200)}`);
        resolve('error');
      });
      req.on('error', () => resolve('error'));
      req.setTimeout(10_000, () => (req.close(), resolve('error')));
      req.end(body);
    });
  }

  close() {
    this.session?.close();
  }
}

export function createPushTransport(cfg: PushConfig): PushTransport {
  const sa = cfg.fcmServiceAccount ? parseServiceAccount(cfg.fcmServiceAccount) : null;
  if (cfg.fcmServiceAccount && !sa) console.warn('[push] FCM_SERVICE_ACCOUNT nije ispravan JSON servisnog naloga');
  const fcm = sa ? new FcmSender(sa) : null;
  const apns = cfg.apns ? new ApnsSender(cfg.apns) : null;
  return {
    configured: { android: fcm !== null, ios: apns !== null },
    async send(platform, token, msg) {
      try {
        if (platform === 'android') return fcm ? await fcm.send(token, msg) : 'error';
        return apns ? await apns.send(token, msg) : 'error';
      } catch (e) {
        console.warn(`[push] ${platform}: ${(e as Error).message}`);
        return 'error';
      }
    },
  };
}

// ─────────────────────────── tekstovi ───────────────────────────

const GAME_NAMES: Record<string, Record<Lang, string>> = {
  peaks: { bs: 'Solitaire', en: 'Solitaire' },
  mahjong: { bs: 'Mahjong', en: 'Mahjong' },
  spinyamb: { bs: 'Pickup', en: 'Pickup' },
  freecell: { bs: 'FreeCell', en: 'FreeCell' },
  kockice: { bs: 'Kockice', en: 'Dice' },
  spider: { bs: 'Spider', en: 'Spider' },
  blocks: { bs: 'Blokove', en: 'Blocks' },
  blockfit: { bs: 'Slagalicu', en: 'Block Fit' },
  hexa: { bs: 'Saće', en: 'Honeycomb' },
};

export const PUSH_TEXTS = {
  friendRequest: (l: Lang, name: string): PushMessage => ({
    title: l === 'en' ? 'New friend request' : 'Novi zahtjev za prijateljstvo',
    body: l === 'en' ? `${name} wants to be your friend.` : `${name} te želi dodati za prijatelja.`,
    data: { type: 'friendRequest', route: 'social' },
  }),
  friendAccepted: (l: Lang, name: string): PushMessage => ({
    title: l === 'en' ? 'New friend' : 'Novi prijatelj',
    body: l === 'en' ? `You and ${name} are now friends.` : `${name} i ti ste sada prijatelji.`,
    data: { type: 'friendAccepted', route: 'social' },
  }),
  invite: (l: Lang, name: string, game: string): PushMessage => ({
    title: l === 'en' ? 'Invite to a room' : 'Poziv u sobu',
    body: l === 'en' ? `${name} invites you to play ${GAME_NAMES[game]?.en ?? game}.` : `${name} te zove da igrate ${GAME_NAMES[game]?.bs ?? game}.`,
    data: { type: 'invite', route: 'social' },
  }),
  energyFull: (l: Lang): PushMessage => ({
    title: l === 'en' ? 'Energy is full ⚡' : 'Energija je puna ⚡',
    body: l === 'en' ? 'Your energy is full. Time for the next level!' : 'Energija ti je puna. Vrijeme je za sljedeći nivo!',
    data: { type: 'energyFull', route: 'home' },
  }),
};

// ─────────────────────────── servis ───────────────────────────

export class PushService {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly db: Db,
    private readonly transport: PushTransport,
  ) {}

  get configured() {
    return this.transport.configured;
  }

  /** uređaj javlja token (prijava u drugi nalog na istom telefonu prebaci token na taj nalog) */
  async register(playerId: string, platform: PushPlatform, token: string, lang: Lang) {
    await this.db.pushToken.upsert({ where: { token }, create: { token, playerId, platform, lang }, update: { playerId, platform, lang } });
  }

  async unregister(playerId: string, token: string) {
    await this.db.pushToken.deleteMany({ where: { token, playerId } });
  }

  /** pošalji igračima (svaki dobija tekst na svom jeziku); tokeni koje store odbije se brišu */
  async notify(playerIds: string[], build: (lang: Lang) => PushMessage) {
    if (playerIds.length === 0) return { sent: 0, failed: 0, removed: 0, tokens: 0 };
    const rows = await this.db.pushToken.findMany({ where: { playerId: { in: playerIds } } });
    return this.deliver(rows, build);
  }

  private async deliver(rows: { token: string; platform: string; lang: string }[], build: (lang: Lang) => PushMessage) {
    let sent = 0;
    let failed = 0;
    const invalid: string[] = [];
    const usable = rows.filter((r) => this.transport.configured[r.platform as PushPlatform]);
    // po 20 istovremeno
    for (let i = 0; i < usable.length; i += 20) {
      const chunk = usable.slice(i, i + 20);
      const res = await Promise.all(chunk.map((r) => this.transport.send(r.platform as PushPlatform, r.token, build(r.lang === 'en' ? 'en' : 'bs'))));
      res.forEach((r, j) => {
        if (r === 'ok') sent++;
        else {
          failed++;
          if (r === 'invalid') invalid.push(chunk[j]!.token);
        }
      });
    }
    if (invalid.length) await this.db.pushToken.deleteMany({ where: { token: { in: invalid } } });
    return { sent, failed, removed: invalid.length, tokens: rows.length };
  }

  /** dashboard: obavijest svima, jednoj platformi ili jednom igraču */
  async broadcast(target: 'all' | PushPlatform | 'player', msg: { title: Record<Lang, string>; body: Record<Lang, string> }, playerId?: string) {
    const where = target === 'player' ? { playerId: playerId ?? '' } : target === 'all' ? {} : { platform: target };
    const rows = await this.db.pushToken.findMany({ where, select: { token: true, platform: true, lang: true } });
    return this.deliver(rows, (l) => ({ title: msg.title[l] || msg.title.bs, body: msg.body[l] || msg.body.bs, data: { type: 'admin', route: 'home' } }));
  }

  async stats() {
    const rows = await this.db.pushToken.groupBy({ by: ['platform'], _count: { _all: true } });
    const players = await this.db.pushToken.findMany({ distinct: ['playerId'], select: { playerId: true } });
    const by = Object.fromEntries(rows.map((r) => [r.platform, r._count._all])) as Partial<Record<PushPlatform, number>>;
    return { configured: this.configured, tokens: { android: by.android ?? 0, ios: by.ios ?? 0 }, players: players.length };
  }

  /**
   * "Energija je puna": igrači sa tokenom kojima se energija napunila u zadnjih 30 min, a nisu u aplikaciji
   * (viđeni prije više od 2 min). Jednom po punjenju (`energyFullPushAt` = vrijeme punjenja).
   */
  async energyTick(now = Date.now()) {
    const e = currentRewardRules().economy;
    const period = e.energyRegenMinutes * 60_000;
    const oldest = new Date(now - e.energyMax * period - 30 * 60_000);
    const players = await this.db.player.findMany({
      where: {
        pushTokens: { some: {} },
        energy: { lt: e.energyMax },
        energyAt: { gte: oldest },
        lastSeenAt: { lt: new Date(now - 2 * 60_000) },
        OR: [{ energyUnlimitedUntil: null }, { energyUnlimitedUntil: { lt: new Date(now) } }],
      },
      select: { id: true, energy: true, energyAt: true, energyFullPushAt: true },
    });
    const due: string[] = [];
    for (const p of players) {
      const fullAt = p.energyAt.getTime() + (e.energyMax - Math.max(0, p.energy)) * period;
      if (fullAt > now || fullAt < now - 30 * 60_000) continue;
      if (p.energyFullPushAt?.getTime() === fullAt) continue;
      await this.db.player.update({ where: { id: p.id }, data: { energyFullPushAt: new Date(fullAt) } });
      due.push(p.id);
    }
    if (due.length) await this.notify(due, PUSH_TEXTS.energyFull);
    return due.length;
  }

  start(everyMs = 2 * 60_000) {
    if (this.timer || (!this.configured.android && !this.configured.ios)) return;
    this.timer = setInterval(() => void this.energyTick().catch((e) => console.warn(`[push] energija: ${(e as Error).message}`)), everyMs);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

// ─────────────────────────── rute ───────────────────────────

const TokenSchema = z.object({ platform: z.enum(['android', 'ios']), token: z.string().min(20).max(4096), lang: z.enum(['bs', 'en']).default('bs') });
const Lang2 = z.object({ bs: z.string().trim().min(1).max(80), en: z.string().trim().max(80).default('') });
const Body2 = z.object({ bs: z.string().trim().min(1).max(240), en: z.string().trim().max(240).default('') });
const SendSchema = z.object({
  target: z.enum(['all', 'android', 'ios', 'player']),
  playerId: z.string().uuid().optional(),
  title: Lang2,
  body: Body2,
});

export async function pushRoutes(http: FastifyInstance, push: PushService, tokens: TokenService) {
  const playerOf = async (h: string | undefined) => (await tokens.verifyAccess(h?.startsWith('Bearer ') ? h.slice(7) : null))?.sub ?? null;

  http.post('/push/token', async (req, reply) => {
    const id = await playerOf(req.headers.authorization);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    const b = TokenSchema.safeParse(req.body ?? {});
    if (!b.success) return reply.code(400).send({ error: 'BAD_REQUEST' });
    await push.register(id, b.data.platform, b.data.token, b.data.lang);
    return { ok: true };
  });

  http.delete('/push/token', async (req, reply) => {
    const id = await playerOf(req.headers.authorization);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    const b = z.object({ token: z.string().min(1).max(4096) }).safeParse(req.body ?? {});
    if (!b.success) return reply.code(400).send({ error: 'BAD_REQUEST' });
    await push.unregister(id, b.data.token);
    return { ok: true };
  });
}

export async function pushAdminRoutes(admin: FastifyInstance, push: PushService) {
  admin.get('/push', async () => push.stats());
  admin.post('/push/send', async (req, reply) => {
    const b = SendSchema.safeParse(req.body ?? {});
    if (!b.success) return reply.code(422).send({ error: 'INVALID', issues: b.error.issues });
    if (b.data.target === 'player' && !b.data.playerId) return reply.code(422).send({ error: 'INVALID', message: 'Nedostaje igrač' });
    const c = push.configured;
    if (!c.android && !c.ios) return reply.code(409).send({ error: 'NOT_CONFIGURED', message: 'Push ključevi nisu podešeni na serveru' });
    return push.broadcast(b.data.target, { title: b.data.title, body: b.data.body }, b.data.playerId);
  });
}
