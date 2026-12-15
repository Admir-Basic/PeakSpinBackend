import { createHash, createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Db } from './db';

/**
 * Nalozi za dashboard (2026-12-15).
 *
 * - Tačno jedan vlasnik (`owner`): pravi se pri prvom pokretanju iz okruženja (`ADMIN_OWNER_*`, lozinka
 *   `ADMIN_OWNER_PASSWORD` ili dosadašnja `DASHBOARD_PASSWORD`). Vlasnika niko ne može obrisati, ugasiti,
 *   promijeniti mu ulogu ni resetovati lozinku (svoju mijenja sam).
 * - Vlasnik pravi, gasi, briše i resetuje ostale admine; admin radi sve ostalo u dashboardu.
 * - Prijava daje access token (15 min, potpis HMAC ključem izvedenim iz ADMIN_TOKEN, pa ga dashboard
 *   provjeri bez servera) i refresh token (u bazi samo sha256, rotira se, 7 dana, sesija najviše 30 dana).
 *   Iskorišten refresh token važi još 30 s (paralelni zahtjevi istog browsera), kasnije = krađa: sesija se gasi.
 * - Svaki /admin zahtjev (osim /admin/auth/*) nosi `authorization: Bearer <access>` uz `x-admin-token`; server
 *   provjeri sesiju i nalog (ugašen nalog ili odjavljena sesija odmah prestaju raditi). Bez Bearera samo van
 *   produkcije (testovi, razvoj bez lozinke).
 * - Dnevnik (`AdminAudit`): prijave i sve izmjene (ne-GET zahtjevi).
 */

export const ACCESS_TTL_MS = 15 * 60_000;
export const REFRESH_TTL_MS = 7 * 24 * 3600_000;
export const SESSION_MAX_MS = 30 * 24 * 3600_000;
export const REFRESH_GRACE_MS = 30_000;
const FAIL_WINDOW_MS = 15 * 60_000;
const MAX_FAILS_PER_LOGIN = 8;
const MAX_FAILS_PER_IP = 20;

export type AdminRole = 'owner' | 'admin';

export interface AdminUserDto {
  id: string;
  username: string;
  email: string;
  role: AdminRole;
  disabled: boolean;
  createdAt: string;
  createdBy: string | null;
  lastLoginAt: string | null;
  passwordChangedAt: string;
  activeSessions: number;
}

export interface AdminSessionDto {
  id: string;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
  ip: string | null;
  userAgent: string | null;
  current: boolean;
}

export interface AdminTokens {
  access: string;
  refresh: string;
  accessExpiresAt: number;
  refreshExpiresAt: number;
  user: AdminUserDto;
}

export interface AccessPayload {
  sid: string;
  uid: string;
  u: string;
  r: AdminRole;
  exp: number;
}

export interface AdminPrincipal {
  id: string;
  username: string;
  role: AdminRole;
  sessionId: string;
}

export class AdminAuthError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message?: string,
  ) {
    super(message ?? code);
  }
}

// ─────────────────────────── lozinke i tokeni ───────────────────────────

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: { N: number; r: number; p: number }) => Promise<Buffer>;
const SCRYPT = { N: 16384, r: 8, p: 1 };

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(pw, salt, 64, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [alg, n, r, p, salt, hash] = stored.split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64url');
  const key = await scrypt(pw, Buffer.from(salt, 'base64url'), expected.length, { N: Number(n), r: Number(r), p: Number(p) });
  return key.length === expected.length && timingSafeEqual(key, expected);
}

/** Za nepostojeći nalog se ipak računa hash, da vrijeme odgovora ne otkrije koji nalozi postoje. */
let dummyHash: Promise<string> | null = null;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const b64 = (s: string) => Buffer.from(s).toString('base64url');

/** Ključ za access token; isti računa dashboard (`dashboard/src/lib/session.ts`) iz istog ADMIN_TOKEN. */
export const accessKey = (adminToken: string) => `peakspin-admin-access:${adminToken}`;

export function signAccess(p: AccessPayload, adminToken: string): string {
  const body = b64(JSON.stringify(p));
  const sig = createHmac('sha256', accessKey(adminToken)).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function readAccess(token: string, adminToken: string, now = Date.now()): AccessPayload | null {
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = createHmac('sha256', accessKey(adminToken)).update(body).digest();
  const got = Buffer.from(sig, 'base64url');
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString()) as AccessPayload;
    return typeof p.exp === 'number' && p.exp > now ? p : null;
  } catch {
    return null;
  }
}

// ─────────────────────────── ulaz ───────────────────────────

const USERNAME = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9._-]{3,32}$/, 'Korisničko ime: 3–32 znaka, mala slova, brojevi, tačka, crtica, donja crta.');
const EMAIL = z.string().trim().toLowerCase().email('Neispravan email.').max(120);
const PASSWORD = z.string().min(10, 'Lozinka mora imati bar 10 znakova.').max(200);

export const AdminCreateSchema = z.object({ username: USERNAME, email: EMAIL, password: PASSWORD });
export const AdminUpdateSchema = z.object({ email: EMAIL.optional(), disabled: z.boolean().optional() });
export const AdminPasswordSchema = z.object({ password: PASSWORD });
export const MePasswordSchema = z.object({ current: z.string().min(1), next: PASSWORD });
export const MeUpdateSchema = z.object({ email: EMAIL });
const LoginSchema = z.object({ login: z.string().trim().toLowerCase().min(1).max(120), password: z.string().min(1).max(200), ip: z.string().max(64).optional(), userAgent: z.string().max(300).optional() });
const RefreshSchema = z.object({ refresh: z.string().min(20).max(200), ip: z.string().max(64).optional() });

export interface OwnerSeed {
  username: string;
  email: string;
  password?: string;
}

type UserRow = {
  id: string;
  username: string;
  email: string;
  passwordHash: string;
  role: string;
  disabled: boolean;
  createdAt: Date;
  createdBy: string | null;
  lastLoginAt: Date | null;
  passwordChangedAt: Date;
};

export class AdminAuthService {
  private readonly fails = new Map<string, number[]>();

  constructor(
    private readonly db: Db,
    private readonly opts: { adminToken: string; owner?: OwnerSeed; now?: () => number },
  ) {}

  private now() {
    return this.opts.now?.() ?? Date.now();
  }

  /** Prvo pokretanje: bez ijednog naloga napravi vlasnika iz okruženja (kasnije se okruženje više ne gleda). */
  async bootstrap(): Promise<'created' | 'exists' | 'no-password'> {
    if ((await this.db.adminUser.count()) > 0) return 'exists';
    const o = this.opts.owner;
    if (!o?.password) return 'no-password';
    await this.db.adminUser.create({
      data: { username: o.username.trim().toLowerCase(), email: o.email.trim().toLowerCase(), passwordHash: await hashPassword(o.password), role: 'owner' },
    });
    return 'created';
  }

  async hasAdmins() {
    return (await this.db.adminUser.count()) > 0;
  }

  // ── prijava, refresh, odjava ──

  private tooMany(keys: string[]) {
    const since = this.now() - FAIL_WINDOW_MS;
    return keys.some((k) => {
      const list = (this.fails.get(k) ?? []).filter((t) => t > since);
      this.fails.set(k, list);
      return list.length >= (k.startsWith('ip:') ? MAX_FAILS_PER_IP : MAX_FAILS_PER_LOGIN);
    });
  }

  private fail(keys: string[]) {
    for (const k of keys) this.fails.set(k, [...(this.fails.get(k) ?? []), this.now()]);
  }

  async login(input: unknown): Promise<AdminTokens> {
    const b = LoginSchema.safeParse(input);
    if (!b.success) throw new AdminAuthError('BAD_REQUEST', 400);
    const { login, password, ip, userAgent } = b.data;
    const keys = [`login:${login}`, ...(ip ? [`ip:${ip}`] : [])];
    if (this.tooMany(keys)) {
      await this.audit({ username: login.slice(0, 60), action: 'login-blocked', ip });
      throw new AdminAuthError('TOO_MANY_TRIES', 429, 'Previše pogrešnih pokušaja. Pokušaj ponovo za 15 minuta.');
    }
    const user = await this.db.adminUser.findFirst({ where: { OR: [{ username: login }, { email: login }] } });
    const ok = user ? await verifyPassword(password, user.passwordHash) : (await verifyPassword(password, await (dummyHash ??= hashPassword('dummy-password'))), false);
    if (!user || !ok) {
      this.fail(keys);
      await this.audit({ adminId: user?.id, username: user?.username ?? login.slice(0, 60), action: 'login-failed', ip });
      throw new AdminAuthError('WRONG', 401, 'Pogrešno korisničko ime ili lozinka.');
    }
    if (user.disabled) {
      await this.audit({ adminId: user.id, username: user.username, action: 'login-disabled', ip });
      throw new AdminAuthError('DISABLED', 403, 'Nalog je ugašen.');
    }
    this.fails.delete(`login:${login}`);
    const now = this.now();
    const session = await this.db.adminSession.create({
      data: { adminId: user.id, expiresAt: new Date(now + SESSION_MAX_MS), ip: ip ?? null, userAgent: userAgent ?? null },
    });
    await this.db.adminUser.update({ where: { id: user.id }, data: { lastLoginAt: new Date(now) } });
    await this.audit({ adminId: user.id, username: user.username, action: 'login', ip });
    return this.issue(user, session.id, session.expiresAt);
  }

  private async issue(user: UserRow, sessionId: string, sessionEnd: Date): Promise<AdminTokens> {
    const now = this.now();
    const refresh = randomBytes(32).toString('base64url');
    const refreshExpiresAt = Math.min(now + REFRESH_TTL_MS, sessionEnd.getTime());
    await this.db.adminRefreshToken.create({ data: { hash: sha256(refresh), sessionId, expiresAt: new Date(refreshExpiresAt) } });
    const accessExpiresAt = Math.min(now + ACCESS_TTL_MS, sessionEnd.getTime());
    const access = signAccess({ sid: sessionId, uid: user.id, u: user.username, r: user.role as AdminRole, exp: accessExpiresAt }, this.opts.adminToken);
    return { access, refresh, accessExpiresAt, refreshExpiresAt, user: await this.dto(user) };
  }

  async refresh(input: unknown): Promise<AdminTokens> {
    const b = RefreshSchema.safeParse(input);
    if (!b.success) throw new AdminAuthError('BAD_REQUEST', 400);
    const now = this.now();
    const row = await this.db.adminRefreshToken.findUnique({ where: { hash: sha256(b.data.refresh) }, include: { session: { include: { admin: true } } } });
    if (!row) throw new AdminAuthError('INVALID_REFRESH', 401, 'Prijava je istekla.');
    const s = row.session;
    if (s.revokedAt || s.expiresAt.getTime() <= now || row.expiresAt.getTime() <= now || s.admin.disabled) throw new AdminAuthError('INVALID_REFRESH', 401, 'Prijava je istekla.');
    if (row.usedAt && now - row.usedAt.getTime() > REFRESH_GRACE_MS) {
      // stari token ponovo upotrijebljen: neko ga je ukrao (ili je kopiran) → gasi sesiju
      await this.db.adminSession.update({ where: { id: s.id }, data: { revokedAt: new Date(now) } });
      await this.audit({ adminId: s.adminId, username: s.admin.username, action: 'refresh-reuse', ip: b.data.ip });
      throw new AdminAuthError('INVALID_REFRESH', 401, 'Prijava je istekla.');
    }
    if (!row.usedAt) await this.db.adminRefreshToken.update({ where: { hash: row.hash }, data: { usedAt: new Date(now) } });
    await this.db.adminSession.update({ where: { id: s.id }, data: { lastUsedAt: new Date(now) } });
    // stari tokeni ove sesije koji su davno iskorišteni ne trebaju
    await this.db.adminRefreshToken.deleteMany({ where: { sessionId: s.id, usedAt: { lt: new Date(now - 24 * 3600_000) } } });
    return this.issue(s.admin, s.id, s.expiresAt);
  }

  async logout(refresh: string | undefined, sessionId?: string) {
    let sid = sessionId;
    if (!sid && refresh) sid = (await this.db.adminRefreshToken.findUnique({ where: { hash: sha256(refresh) } }))?.sessionId;
    if (!sid) return;
    const s = await this.db.adminSession.update({ where: { id: sid }, data: { revokedAt: new Date(this.now()) }, include: { admin: true } }).catch(() => null);
    if (s) await this.audit({ adminId: s.adminId, username: s.admin.username, action: 'logout' });
  }

  /** Bearer access token → ko je (provjera sesije i naloga u bazi, pa odjava i gašenje rade odmah). */
  async principal(token: string): Promise<AdminPrincipal | null> {
    const p = readAccess(token, this.opts.adminToken, this.now());
    if (!p) return null;
    const s = await this.db.adminSession.findUnique({ where: { id: p.sid }, include: { admin: true } });
    if (!s || s.revokedAt || s.expiresAt.getTime() <= this.now() || s.admin.disabled || s.adminId !== p.uid) return null;
    return { id: s.admin.id, username: s.admin.username, role: s.admin.role as AdminRole, sessionId: s.id };
  }

  // ── nalozi ──

  private async dto(u: UserRow): Promise<AdminUserDto> {
    const activeSessions = await this.db.adminSession.count({ where: { adminId: u.id, revokedAt: null, expiresAt: { gt: new Date(this.now()) } } });
    return {
      id: u.id,
      username: u.username,
      email: u.email,
      role: u.role as AdminRole,
      disabled: u.disabled,
      createdAt: u.createdAt.toISOString(),
      createdBy: u.createdBy,
      lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
      passwordChangedAt: u.passwordChangedAt.toISOString(),
      activeSessions,
    };
  }

  async me(who: AdminPrincipal) {
    const u = await this.db.adminUser.findUniqueOrThrow({ where: { id: who.id } });
    const sessions = await this.db.adminSession.findMany({ where: { adminId: who.id, revokedAt: null, expiresAt: { gt: new Date(this.now()) } }, orderBy: { lastUsedAt: 'desc' } });
    return {
      user: await this.dto(u),
      sessions: sessions.map(
        (s): AdminSessionDto => ({
          id: s.id,
          createdAt: s.createdAt.toISOString(),
          lastUsedAt: s.lastUsedAt.toISOString(),
          expiresAt: s.expiresAt.toISOString(),
          ip: s.ip,
          userAgent: s.userAgent,
          current: s.id === who.sessionId,
        }),
      ),
    };
  }

  async list(): Promise<AdminUserDto[]> {
    const rows = await this.db.adminUser.findMany({ orderBy: [{ role: 'desc' }, { createdAt: 'asc' }] });
    return Promise.all(rows.map((u) => this.dto(u)));
  }

  private ownerOnly(who: AdminPrincipal) {
    if (who.role !== 'owner') throw new AdminAuthError('OWNER_ONLY', 403, 'Samo vlasnik upravlja admin nalozima.');
  }

  /** Meta izmjene vlasnika: ne smije biti vlasnik ni (preko ovih ruta) sam vlasnik. */
  private async target(id: string) {
    const u = await this.db.adminUser.findUnique({ where: { id } });
    if (!u) throw new AdminAuthError('NOT_FOUND', 404);
    if (u.role === 'owner') throw new AdminAuthError('OWNER_PROTECTED', 409, 'Vlasnika niko ne može obrisati, ugasiti ni mijenjati.');
    return u;
  }

  private async unique(username: string | undefined, email: string | undefined, exceptId?: string) {
    const clash = await this.db.adminUser.findFirst({
      where: { OR: [...(username ? [{ username }, { email: username }] : []), ...(email ? [{ email }, { username: email }] : [])], ...(exceptId ? { NOT: { id: exceptId } } : {}) },
    });
    if (clash) throw new AdminAuthError('TAKEN', 409, 'Korisničko ime ili email već koristi drugi nalog.');
  }

  async create(who: AdminPrincipal, input: unknown) {
    this.ownerOnly(who);
    const b = AdminCreateSchema.safeParse(input);
    if (!b.success) throw new AdminAuthError('BAD_REQUEST', 400, b.error.issues[0]?.message);
    await this.unique(b.data.username, b.data.email);
    const u = await this.db.adminUser.create({
      data: { username: b.data.username, email: b.data.email, passwordHash: await hashPassword(b.data.password), role: 'admin', createdBy: who.username },
    });
    return this.dto(u);
  }

  async update(who: AdminPrincipal, id: string, input: unknown) {
    this.ownerOnly(who);
    const b = AdminUpdateSchema.safeParse(input);
    if (!b.success) throw new AdminAuthError('BAD_REQUEST', 400, b.error.issues[0]?.message);
    await this.target(id);
    if (b.data.email) await this.unique(undefined, b.data.email, id);
    const u = await this.db.adminUser.update({ where: { id }, data: b.data });
    if (b.data.disabled) await this.revokeAll(id);
    return this.dto(u);
  }

  async setPassword(who: AdminPrincipal, id: string, input: unknown) {
    this.ownerOnly(who);
    const b = AdminPasswordSchema.safeParse(input);
    if (!b.success) throw new AdminAuthError('BAD_REQUEST', 400, b.error.issues[0]?.message);
    await this.target(id);
    const u = await this.db.adminUser.update({ where: { id }, data: { passwordHash: await hashPassword(b.data.password), passwordChangedAt: new Date(this.now()) } });
    await this.revokeAll(id);
    return this.dto(u);
  }

  async remove(who: AdminPrincipal, id: string) {
    this.ownerOnly(who);
    await this.target(id);
    await this.db.adminUser.delete({ where: { id } });
  }

  async changeMyPassword(who: AdminPrincipal, input: unknown) {
    const b = MePasswordSchema.safeParse(input);
    if (!b.success) throw new AdminAuthError('BAD_REQUEST', 400, b.error.issues[0]?.message);
    const u = await this.db.adminUser.findUniqueOrThrow({ where: { id: who.id } });
    if (!(await verifyPassword(b.data.current, u.passwordHash))) throw new AdminAuthError('WRONG', 401, 'Trenutna lozinka nije tačna.');
    await this.db.adminUser.update({ where: { id: who.id }, data: { passwordHash: await hashPassword(b.data.next), passwordChangedAt: new Date(this.now()) } });
    // ostale sesije (drugi uređaji) se gase, ova ostaje
    await this.db.adminSession.updateMany({ where: { adminId: who.id, revokedAt: null, NOT: { id: who.sessionId } }, data: { revokedAt: new Date(this.now()) } });
  }

  async updateMe(who: AdminPrincipal, input: unknown) {
    const b = MeUpdateSchema.safeParse(input);
    if (!b.success) throw new AdminAuthError('BAD_REQUEST', 400, b.error.issues[0]?.message);
    await this.unique(undefined, b.data.email, who.id);
    return this.dto(await this.db.adminUser.update({ where: { id: who.id }, data: { email: b.data.email } }));
  }

  /** Odjavi jednu sesiju: svoju uvijek, tuđu samo vlasnik (ne vlasnikovu). */
  async revokeSession(who: AdminPrincipal, sessionId: string) {
    const s = await this.db.adminSession.findUnique({ where: { id: sessionId }, include: { admin: true } });
    if (!s) throw new AdminAuthError('NOT_FOUND', 404);
    if (s.adminId !== who.id) {
      this.ownerOnly(who);
      if (s.admin.role === 'owner') throw new AdminAuthError('OWNER_PROTECTED', 409);
    }
    await this.db.adminSession.update({ where: { id: sessionId }, data: { revokedAt: new Date(this.now()) } });
  }

  /** Vlasnik odjavi drugog admina sa svih uređaja. */
  async logoutAdmin(who: AdminPrincipal, id: string) {
    this.ownerOnly(who);
    await this.target(id);
    await this.revokeAll(id);
  }

  async revokeAll(adminId: string) {
    await this.db.adminSession.updateMany({ where: { adminId, revokedAt: null }, data: { revokedAt: new Date(this.now()) } });
  }

  // ── dnevnik ──

  async audit(e: { adminId?: string | null; username: string; action: string; status?: number; ip?: string | null }) {
    await this.db.adminAudit.create({ data: { adminId: e.adminId ?? null, username: e.username, action: e.action.slice(0, 200), status: e.status ?? null, ip: e.ip ?? null } }).catch(() => undefined);
  }

  async auditList(q: { adminId?: string; limit?: number }) {
    const rows = await this.db.adminAudit.findMany({ where: q.adminId ? { adminId: q.adminId } : {}, orderBy: { at: 'desc' }, take: Math.min(Math.max(q.limit ?? 100, 1), 500) });
    return rows.map((r) => ({ id: r.id, at: r.at.toISOString(), adminId: r.adminId, username: r.username, action: r.action, status: r.status, ip: r.ip }));
  }
}

// ─────────────────────────── rute ───────────────────────────

declare module 'fastify' {
  interface FastifyRequest {
    adminUser?: AdminPrincipal | null;
  }
}

const sendError = (reply: FastifyReply, e: unknown) => {
  if (e instanceof AdminAuthError) return reply.code(e.status).send({ error: e.code, message: e.message });
  throw e;
};

const need = (req: FastifyRequest): AdminPrincipal => {
  if (!req.adminUser) throw new AdminAuthError('ADMIN_SESSION', 401, 'Treba prijava sa admin nalogom.');
  return req.adminUser;
};

/**
 * Kuke i rute u admin pluginu (prefix /admin, `x-admin-token` je već provjeren).
 * `required` = Bearer obavezan na svim /admin rutama osim /admin/auth/* (produkcija).
 */
export async function adminAccountRoutes(admin: FastifyInstance, svc: AdminAuthService, required: boolean) {
  admin.decorateRequest('adminUser', null);
  admin.addHook('preHandler', async (req, reply) => {
    if (req.url.startsWith('/admin/auth/')) return;
    const h = req.headers.authorization;
    const token = h?.startsWith('Bearer ') ? h.slice(7) : undefined;
    if (token) {
      req.adminUser = await svc.principal(token);
      if (!req.adminUser) return reply.code(401).send({ error: 'ADMIN_SESSION', message: 'Prijava je istekla ili je nalog ugašen.' });
    } else if (required) return reply.code(401).send({ error: 'ADMIN_SESSION', message: 'Treba prijava sa admin nalogom.' });
  });
  admin.addHook('onResponse', async (req, reply) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.url.startsWith('/admin/auth/')) return;
    const path = req.url.split('?')[0]!;
    await svc.audit({ adminId: req.adminUser?.id, username: req.adminUser?.username ?? '(token)', action: `${req.method} ${path}`, status: reply.statusCode });
  });

  const wrap =
    <T>(fn: (req: FastifyRequest, reply: FastifyReply) => Promise<T>) =>
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        return await fn(req, reply);
      } catch (e) {
        return sendError(reply, e);
      }
    };

  admin.get('/auth/status', async () => ({ hasAdmins: await svc.hasAdmins() }));
  admin.post('/auth/login', wrap((req) => svc.login(req.body)));
  admin.post('/auth/refresh', wrap((req) => svc.refresh(req.body)));
  admin.post(
    '/auth/logout',
    wrap(async (req) => {
      const b = (req.body ?? {}) as { refresh?: string };
      await svc.logout(typeof b.refresh === 'string' ? b.refresh : undefined);
      return { ok: true };
    }),
  );

  admin.get('/me', wrap((req) => svc.me(need(req))));
  admin.patch('/me', wrap((req) => svc.updateMe(need(req), req.body)));
  admin.post(
    '/me/password',
    wrap(async (req) => {
      await svc.changeMyPassword(need(req), req.body);
      return { ok: true };
    }),
  );
  admin.delete<{ Params: { id: string } }>(
    '/sessions/:id',
    wrap(async (req) => {
      await svc.revokeSession(need(req), (req.params as { id: string }).id);
      return { ok: true };
    }),
  );

  admin.get(
    '/admins',
    wrap(async (req) => {
      need(req);
      return svc.list();
    }),
  );
  admin.post('/admins', wrap((req) => svc.create(need(req), req.body)));
  admin.patch<{ Params: { id: string } }>('/admins/:id', wrap((req) => svc.update(need(req), (req.params as { id: string }).id, req.body)));
  admin.post<{ Params: { id: string } }>('/admins/:id/password', wrap((req) => svc.setPassword(need(req), (req.params as { id: string }).id, req.body)));
  admin.delete<{ Params: { id: string } }>(
    '/admins/:id',
    wrap(async (req) => {
      await svc.remove(need(req), (req.params as { id: string }).id);
      return { ok: true };
    }),
  );
  admin.post<{ Params: { id: string } }>(
    '/admins/:id/logout',
    wrap(async (req) => {
      await svc.logoutAdmin(need(req), (req.params as { id: string }).id);
      return { ok: true };
    }),
  );
  admin.get<{ Querystring: { adminId?: string; limit?: string } }>(
    '/audit',
    wrap(async (req) => {
      const who = need(req);
      const q = req.query as { adminId?: string; limit?: string };
      // admin vidi samo svoje, vlasnik sve
      return svc.auditList({ adminId: who.role === 'owner' ? q.adminId : who.id, limit: q.limit ? Number(q.limit) : undefined });
    }),
  );
}
