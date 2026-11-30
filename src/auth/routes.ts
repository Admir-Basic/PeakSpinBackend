import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AuthError, type AuthService } from './service';
import type { TokenService } from './tokens';

const STATUS: Record<AuthError['code'], number> = {
  INVALID_REFRESH: 401,
  INVALID_CODE: 400,
  CODE_EXPIRED: 400,
  TOO_MANY_ATTEMPTS: 429,
  RATE_LIMITED: 429,
  MAIL_FAILED: 503,
  INVALID_ID_TOKEN: 401,
  PROVIDER_DISABLED: 501,
  NOT_REGISTERED: 403,
  NICKNAME_TAKEN: 409,
  NO_NAME_CHANGE: 409,
  BAD_NICKNAME: 400,
  NOT_FOUND: 404,
};

const bearer = (req: FastifyRequest) => {
  const h = req.headers.authorization;
  return h?.startsWith('Bearer ') ? h.slice(7) : null;
};

/**
 * /auth i /me. Gost: POST /auth/guest. Registracija/prijava: email kod, Google, Apple ID token.
 * Uz Bearer token gosta, nova prijava se veže za tog gosta (napredak ostaje).
 */
export async function authRoutes(app: FastifyInstance, auth: AuthService, tokens: TokenService) {
  const playerOf = async (req: FastifyRequest) => (await tokens.verifyAccess(bearer(req)))?.sub ?? null;
  const fail = (reply: FastifyReply, e: unknown) => {
    if (e instanceof AuthError) return reply.code(STATUS[e.code]).send({ error: e.code, message: e.message });
    throw e;
  };
  const body = <T extends z.ZodType>(schema: T, req: FastifyRequest, reply: FastifyReply): z.infer<T> | null => {
    const r = schema.safeParse(req.body ?? {});
    if (!r.success) {
      void reply.code(400).send({ error: 'BAD_REQUEST', issues: r.error.issues });
      return null;
    }
    return r.data;
  };
  const Device = z.object({ deviceName: z.string().max(60).optional() });

  app.post('/auth/guest', async (req, reply) => {
    const b = body(Device, req, reply);
    if (!b) return;
    return auth.createGuest(b.deviceName);
  });

  app.post('/auth/refresh', async (req, reply) => {
    const b = body(Device.extend({ refreshToken: z.string().min(20).max(200) }), req, reply);
    if (!b) return;
    return auth.refresh(b.refreshToken, b.deviceName).catch((e) => fail(reply, e));
  });

  app.post('/auth/logout', async (req, reply) => {
    const b = body(z.object({ refreshToken: z.string().min(20).max(200) }), req, reply);
    if (!b) return;
    await auth.logout(b.refreshToken);
    return { ok: true };
  });

  app.post('/auth/email/start', async (req, reply) => {
    const b = body(z.object({ email: z.string().max(254) }), req, reply);
    if (!b) return;
    return auth.startEmail(b.email).then(() => ({ ok: true }), (e) => fail(reply, e));
  });

  app.post('/auth/email/verify', async (req, reply) => {
    const b = body(Device.extend({ email: z.string().max(254), code: z.string().regex(/^\s*\d{6}\s*$/) }), req, reply);
    if (!b) return;
    return auth.verifyEmail(b.email, b.code, await playerOf(req), b.deviceName).catch((e) => fail(reply, e));
  });

  for (const provider of ['google', 'apple'] as const) {
    app.post(`/auth/${provider}`, async (req, reply) => {
      const b = body(Device.extend({ idToken: z.string().min(20).max(8000) }), req, reply);
      if (!b) return;
      return auth.signInWithIdToken(provider, b.idToken, await playerOf(req), b.deviceName).catch((e) => fail(reply, e));
    });
  }

  app.get('/me', async (req, reply) => {
    const id = await playerOf(req);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    return auth.me(id).catch((e) => fail(reply, e));
  });

  // brisanje naloga; aplikacija poslije pravi novog gosta
  app.delete('/me', async (req, reply) => {
    const id = await playerOf(req);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    return auth.deleteAccount(id).catch((e) => fail(reply, e));
  });

  app.patch('/me', async (req, reply) => {
    const id = await playerOf(req);
    if (!id) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    const b = body(z.object({ nickname: z.string().max(40) }), req, reply);
    if (!b) return;
    return auth.setNickname(id, b.nickname).catch((e) => fail(reply, e));
  });
}
