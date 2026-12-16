import { randomInt } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { displayName, type AccessClaims, type TokenService } from './auth/tokens';
import type { Db } from './db';

/** Limiti iz PLAN-a (B4.3). Kasnije idu u admin (socijalna pravila). */
export interface SocialLimits {
  maxGroupSize: number;
  maxGroupsPerUser: number;
  maxFriends: number;
  inviteTtlSec: number;
}
export const DEFAULT_SOCIAL_LIMITS: SocialLimits = { maxGroupSize: 30, maxGroupsPerUser: 5, maxFriends: 200, inviteTtlSec: 600 };

export type Role = 'owner' | 'admin' | 'member';

export class SocialError extends Error {
  constructor(
    readonly code:
      | 'NOT_REGISTERED'
      | 'NOT_FOUND'
      | 'SELF'
      | 'ALREADY_FRIENDS'
      | 'ALREADY_REQUESTED'
      | 'FRIEND_LIMIT'
      | 'NOT_FRIENDS'
      | 'BAD_NAME'
      | 'GROUP_FULL'
      | 'GROUP_LIMIT'
      | 'ALREADY_MEMBER'
      | 'NOT_MEMBER'
      | 'FORBIDDEN'
      | 'OWNER_MUST_TRANSFER',
    message: string = code,
  ) {
    super(message);
  }
}

const STATUS: Record<SocialError['code'], number> = {
  NOT_REGISTERED: 403,
  NOT_FOUND: 404,
  SELF: 400,
  ALREADY_FRIENDS: 409,
  ALREADY_REQUESTED: 409,
  FRIEND_LIMIT: 409,
  NOT_FRIENDS: 403,
  BAD_NAME: 400,
  GROUP_FULL: 409,
  GROUP_LIMIT: 409,
  ALREADY_MEMBER: 409,
  NOT_MEMBER: 403,
  FORBIDDEN: 403,
  OWNER_MUST_TRANSFER: 409,
};

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const groupCode = () => Array.from({ length: 6 }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join('');
const RANK: Record<Role, number> = { owner: 3, admin: 2, member: 1 };

type P = { id: string; guestNumber: number; nickname: string | null };
const pub = (p: P) => ({ id: p.id, name: displayName(p) });

/**
 * Prijatelji, pozivi u sobu i grupe. Sve traži registrovan nalog (PLAN: gost igra solo).
 * Uloge u grupi: vlasnik (sve), admin (članovi, kod, naziv), član.
 */
/** događaji za push obavijesti (src/push.ts); pozivaju se poslije upisa, greška se ne vraća igraču */
export interface SocialEvents {
  friendRequest?(from: P, toId: string): void;
  friendAccepted?(by: P, toId: string): void;
  invite?(from: P, toId: string, gameId: string): void;
}

export class SocialService {
  events: SocialEvents = {};

  constructor(
    private readonly db: Db,
    readonly limits: SocialLimits = DEFAULT_SOCIAL_LIMITS,
  ) {}

  private async me(id: string) {
    return this.db.player.findUnique({ where: { id }, select: { id: true, guestNumber: true, nickname: true } });
  }

  /** push ne smije oboriti zahtjev */
  private emit(fn: (me: P) => void, meId: string) {
    void this.me(meId)
      .then((p) => p && fn(p))
      .catch(() => {});
  }

  // ─────────────────────────── prijatelji ───────────────────────────

  private async pair(a: string, b: string) {
    return this.db.friendship.findFirst({ where: { OR: [{ requesterId: a, addresseeId: b }, { requesterId: b, addresseeId: a }] } });
  }

  private async countFriends(id: string) {
    return this.db.friendship.count({ where: { status: 'accepted', OR: [{ requesterId: id }, { addresseeId: id }] } });
  }

  /** Zahtjev po nadimku. Ako je drugi već poslao zahtjev meni, to je prihvatanje. */
  async requestFriend(me: string, nickname: string) {
    const other = await this.db.player.findUnique({ where: { nicknameKey: nickname.trim().toLowerCase() } });
    if (!other) throw new SocialError('NOT_FOUND', 'Nema igrača sa tim nadimkom');
    if (other.id === me) throw new SocialError('SELF');
    const existing = await this.pair(me, other.id);
    if (existing?.status === 'accepted') throw new SocialError('ALREADY_FRIENDS');
    if (existing && existing.requesterId === me) throw new SocialError('ALREADY_REQUESTED');
    if ((await this.countFriends(me)) >= this.limits.maxFriends) throw new SocialError('FRIEND_LIMIT');
    if (existing) {
      await this.db.friendship.update({ where: { id: existing.id }, data: { status: 'accepted', respondedAt: new Date() } });
      this.emit((p) => this.events.friendAccepted?.(p, other.id), me);
      return { status: 'accepted' as const, friend: pub(other) };
    }
    await this.db.friendship.create({ data: { requesterId: me, addresseeId: other.id, status: 'pending' } });
    this.emit((p) => this.events.friendRequest?.(p, other.id), me);
    return { status: 'pending' as const, friend: pub(other) };
  }

  async respond(me: string, requesterId: string, accept: boolean) {
    const f = await this.db.friendship.findUnique({ where: { requesterId_addresseeId: { requesterId, addresseeId: me } } });
    if (!f || f.status !== 'pending') throw new SocialError('NOT_FOUND', 'Nema zahtjeva');
    if (!accept) return void (await this.db.friendship.delete({ where: { id: f.id } }));
    if ((await this.countFriends(me)) >= this.limits.maxFriends) throw new SocialError('FRIEND_LIMIT');
    await this.db.friendship.update({ where: { id: f.id }, data: { status: 'accepted', respondedAt: new Date() } });
    this.emit((p) => this.events.friendAccepted?.(p, requesterId), me);
  }

  /** Ukloni prijatelja ili otkaži poslani zahtjev. */
  async removeFriend(me: string, otherId: string) {
    const f = await this.pair(me, otherId);
    if (!f) throw new SocialError('NOT_FOUND');
    await this.db.friendship.delete({ where: { id: f.id } });
  }

  async friends(me: string) {
    const rows = await this.db.friendship.findMany({
      where: { OR: [{ requesterId: me }, { addresseeId: me }] },
      include: { requester: true, addressee: true },
      orderBy: { createdAt: 'asc' },
    });
    const other = (r: (typeof rows)[number]) => (r.requesterId === me ? r.addressee : r.requester);
    const since = Date.now() - 5 * 60_000;
    return {
      friends: rows
        .filter((r) => r.status === 'accepted')
        .map((r) => ({ ...pub(other(r)), recentlyActive: other(r).lastSeenAt.getTime() > since }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      incoming: rows.filter((r) => r.status === 'pending' && r.addresseeId === me).map((r) => pub(r.requester)),
      outgoing: rows.filter((r) => r.status === 'pending' && r.requesterId === me).map((r) => pub(r.addressee)),
    };
  }

  // ─────────────────────────── pozivi u sobu ───────────────────────────

  async invite(me: string, friendId: string, gameId: 'peaks' | 'spinyamb' | 'freecell' | 'kockice' | 'spider' | 'blocks' | 'blockfit' | 'ludo' | 'hexa' | 'five' | 'tictac', roomCode: string) {
    const f = await this.pair(me, friendId);
    if (f?.status !== 'accepted') throw new SocialError('NOT_FRIENDS');
    // jedan aktivan poziv po paru: novi zamijeni stari
    await this.db.roomInvite.deleteMany({ where: { fromId: me, toId: friendId } });
    await this.db.roomInvite.create({ data: { fromId: me, toId: friendId, gameId, roomCode, expiresAt: new Date(Date.now() + this.limits.inviteTtlSec * 1000) } });
    this.emit((p) => this.events.invite?.(p, friendId, gameId), me);
  }

  async invites(me: string) {
    const rows = await this.db.roomInvite.findMany({ where: { toId: me, expiresAt: { gt: new Date() } }, include: { from: true }, orderBy: { createdAt: 'desc' } });
    return rows.map((r) => ({ id: r.id, from: pub(r.from), gameId: r.gameId, roomCode: r.roomCode, expiresAt: r.expiresAt.toISOString() }));
  }

  /** Zaključana soba (A13.1): da li igrač ima važeći poziv u sobu od nekog ko je u njoj. */
  async invitedTo(toId: string, roomCode: string, fromIds: string[]) {
    if (fromIds.length === 0) return false;
    const n = await this.db.roomInvite.count({ where: { toId, roomCode, fromId: { in: fromIds }, expiresAt: { gt: new Date() } } });
    return n > 0;
  }

  async dismissInvite(me: string, id: string) {
    await this.db.roomInvite.deleteMany({ where: { id, toId: me } });
  }

  // ─────────────────────────── grupe ───────────────────────────

  private async member(groupId: string, playerId: string) {
    return this.db.groupMember.findUnique({ where: { groupId_playerId: { groupId, playerId } } });
  }

  private async requireRole(groupId: string, me: string, min: Role) {
    const m = await this.member(groupId, me);
    if (!m) throw new SocialError('NOT_MEMBER');
    if (RANK[m.role as Role] < RANK[min]) throw new SocialError('FORBIDDEN');
    return m;
  }

  private checkName(raw: string) {
    const name = raw.trim();
    if (name.length < 3 || name.length > 32) throw new SocialError('BAD_NAME', 'Naziv grupe: 3–32 znaka');
    return name;
  }

  private async checkGroupLimit(me: string) {
    if ((await this.db.groupMember.count({ where: { playerId: me } })) >= this.limits.maxGroupsPerUser) {
      throw new SocialError('GROUP_LIMIT', `Najviše ${this.limits.maxGroupsPerUser} grupa`);
    }
  }

  async createGroup(me: string, rawName: string) {
    const name = this.checkName(rawName);
    await this.checkGroupLimit(me);
    for (let i = 0; ; i++) {
      try {
        const g = await this.db.group.create({ data: { name, code: groupCode(), members: { create: { playerId: me, role: 'owner' } } } });
        return this.group(me, g.id);
      } catch (e) {
        if ((e as { code?: string }).code !== 'P2002' || i > 5) throw e; // kod već postoji: novi
      }
    }
  }

  async joinGroup(me: string, rawCode: string) {
    const g = await this.db.group.findUnique({ where: { code: rawCode.trim().toUpperCase() } });
    if (!g) throw new SocialError('NOT_FOUND', 'Pogrešan kod grupe');
    if (await this.member(g.id, me)) throw new SocialError('ALREADY_MEMBER');
    await this.checkGroupLimit(me);
    // limit članova u transakciji, da dva istovremena ulaska ne probiju 30
    await this.db.$transaction(async (tx) => {
      if ((await tx.groupMember.count({ where: { groupId: g.id } })) >= this.limits.maxGroupSize) throw new SocialError('GROUP_FULL', `Grupa je puna (${this.limits.maxGroupSize})`);
      await tx.groupMember.create({ data: { groupId: g.id, playerId: me, role: 'member' } });
    });
    return this.group(me, g.id);
  }

  async myGroups(me: string) {
    const rows = await this.db.groupMember.findMany({ where: { playerId: me }, include: { group: { include: { _count: { select: { members: true } } } } }, orderBy: { joinedAt: 'asc' } });
    return rows.map((r) => ({ id: r.group.id, name: r.group.name, role: r.role as Role, members: r.group._count.members }));
  }

  async group(me: string, groupId: string) {
    const mine = await this.member(groupId, me);
    if (!mine) throw new SocialError('NOT_MEMBER');
    const g = await this.db.group.findUnique({ where: { id: groupId }, include: { members: { include: { player: true }, orderBy: { joinedAt: 'asc' } } } });
    if (!g) throw new SocialError('NOT_FOUND');
    return {
      id: g.id,
      name: g.name,
      code: g.code,
      myRole: mine.role as Role,
      maxMembers: this.limits.maxGroupSize,
      members: g.members
        .map((m) => ({ ...pub(m.player), role: m.role as Role, joinedAt: m.joinedAt.toISOString() }))
        .sort((a, b) => RANK[b.role] - RANK[a.role] || a.joinedAt.localeCompare(b.joinedAt)),
    };
  }

  async renameGroup(me: string, groupId: string, rawName: string) {
    await this.requireRole(groupId, me, 'admin');
    await this.db.group.update({ where: { id: groupId }, data: { name: this.checkName(rawName) } });
    return this.group(me, groupId);
  }

  /** Novi kod (stari link/QR prestaje važiti). */
  async newCode(me: string, groupId: string) {
    await this.requireRole(groupId, me, 'admin');
    for (let i = 0; ; i++) {
      try {
        await this.db.group.update({ where: { id: groupId }, data: { code: groupCode() } });
        return this.group(me, groupId);
      } catch (e) {
        if ((e as { code?: string }).code !== 'P2002' || i > 5) throw e;
      }
    }
  }

  /** Izbaci člana: vlasnik sve, admin samo obične članove. */
  async kick(me: string, groupId: string, playerId: string) {
    const actor = await this.requireRole(groupId, me, 'admin');
    const target = await this.member(groupId, playerId);
    if (!target) throw new SocialError('NOT_FOUND');
    if (playerId === me || RANK[target.role as Role] >= RANK[actor.role as Role]) throw new SocialError('FORBIDDEN');
    await this.db.groupMember.delete({ where: { groupId_playerId: { groupId, playerId } } });
    return this.group(me, groupId);
  }

  /** Vlasnik mijenja ulogu člana (admin / member) ili predaje vlasništvo (owner). */
  async setRole(me: string, groupId: string, playerId: string, role: Role) {
    await this.requireRole(groupId, me, 'owner');
    if (playerId === me) throw new SocialError('FORBIDDEN');
    const target = await this.member(groupId, playerId);
    if (!target) throw new SocialError('NOT_FOUND');
    await this.db.$transaction(async (tx) => {
      if (role === 'owner') await tx.groupMember.update({ where: { groupId_playerId: { groupId, playerId: me } }, data: { role: 'admin' } });
      await tx.groupMember.update({ where: { groupId_playerId: { groupId, playerId } }, data: { role } });
    });
    return this.group(me, groupId);
  }

  /** Izlazak. Vlasnik mora prvo predati vlasništvo; ako je sam, grupa se briše. */
  async leave(me: string, groupId: string) {
    const m = await this.member(groupId, me);
    if (!m) throw new SocialError('NOT_MEMBER');
    const count = await this.db.groupMember.count({ where: { groupId } });
    if (m.role === 'owner') {
      if (count > 1) throw new SocialError('OWNER_MUST_TRANSFER', 'Prvo predaj vlasništvo drugom članu');
      await this.db.group.delete({ where: { id: groupId } });
      return { deleted: true };
    }
    await this.db.groupMember.delete({ where: { groupId_playerId: { groupId, playerId: me } } });
    return { deleted: false };
  }

  async deleteGroup(me: string, groupId: string) {
    await this.requireRole(groupId, me, 'owner');
    await this.db.group.delete({ where: { id: groupId } });
  }
}

// ─────────────────────────── rute ───────────────────────────

export async function socialRoutes(app: FastifyInstance, social: SocialService, tokens: TokenService) {
  /** Svaka socijalna ruta traži registrovan nalog (token sa reg = true). */
  const auth = async (req: FastifyRequest, reply: FastifyReply): Promise<AccessClaims | null> => {
    const h = req.headers.authorization;
    const c = await tokens.verifyAccess(h?.startsWith('Bearer ') ? h.slice(7) : null);
    if (!c) return void reply.code(401).send({ error: 'UNAUTHORIZED' }), null;
    if (!c.reg) return void reply.code(403).send({ error: 'NOT_REGISTERED', message: 'Prijatelji i grupe traže registraciju' }), null;
    return c;
  };
  const run = async <T>(reply: FastifyReply, fn: () => Promise<T>) => {
    try {
      return (await fn()) ?? { ok: true };
    } catch (e) {
      if (e instanceof SocialError) return reply.code(STATUS[e.code]).send({ error: e.code, message: e.message });
      throw e;
    }
  };
  const parse = <S extends z.ZodType>(s: S, body: unknown, reply: FastifyReply): z.infer<S> | null => {
    const r = s.safeParse(body ?? {});
    if (!r.success) return void reply.code(400).send({ error: 'BAD_REQUEST', issues: r.error.issues }), null;
    return r.data;
  };
  type Id = { Params: { id: string } };
  type Member = { Params: { id: string; playerId: string } };
  const Uuid = z.uuid();

  app.get('/friends', async (req, reply) => {
    const c = await auth(req, reply);
    if (c) return run(reply, () => social.friends(c.sub));
  });
  app.post('/friends', async (req, reply) => {
    const c = await auth(req, reply);
    const b = c && parse(z.object({ nickname: z.string().min(1).max(40) }), req.body, reply);
    if (c && b) return run(reply, () => social.requestFriend(c.sub, b.nickname));
  });
  app.post<Id>('/friends/:id/accept', async (req, reply) => {
    const c = await auth(req, reply);
    if (c && Uuid.safeParse(req.params.id).success) return run(reply, () => social.respond(c.sub, req.params.id, true));
  });
  app.post<Id>('/friends/:id/decline', async (req, reply) => {
    const c = await auth(req, reply);
    if (c && Uuid.safeParse(req.params.id).success) return run(reply, () => social.respond(c.sub, req.params.id, false));
  });
  app.delete<Id>('/friends/:id', async (req, reply) => {
    const c = await auth(req, reply);
    if (c && Uuid.safeParse(req.params.id).success) return run(reply, () => social.removeFriend(c.sub, req.params.id));
  });
  app.post<Id>('/friends/:id/invite', async (req, reply) => {
    const c = await auth(req, reply);
    const b = c && parse(z.object({ gameId: z.enum(['peaks', 'spinyamb', 'freecell', 'kockice', 'spider', 'blocks', 'blockfit', 'ludo', 'hexa', 'five', 'tictac']), roomCode: z.string().regex(/^[A-Z0-9]{4,8}$/) }), req.body, reply);
    if (c && b && Uuid.safeParse(req.params.id).success) return run(reply, () => social.invite(c.sub, req.params.id, b.gameId, b.roomCode));
  });
  app.get('/invites', async (req, reply) => {
    const c = await auth(req, reply);
    if (c) return run(reply, () => social.invites(c.sub));
  });
  app.delete<Id>('/invites/:id', async (req, reply) => {
    const c = await auth(req, reply);
    if (c && Uuid.safeParse(req.params.id).success) return run(reply, () => social.dismissInvite(c.sub, req.params.id));
  });

  app.get('/groups', async (req, reply) => {
    const c = await auth(req, reply);
    if (c) return run(reply, () => social.myGroups(c.sub));
  });
  app.post('/groups', async (req, reply) => {
    const c = await auth(req, reply);
    const b = c && parse(z.object({ name: z.string().max(64) }), req.body, reply);
    if (c && b) return run(reply, () => social.createGroup(c.sub, b.name));
  });
  app.post('/groups/join', async (req, reply) => {
    const c = await auth(req, reply);
    const b = c && parse(z.object({ code: z.string().min(4).max(12) }), req.body, reply);
    if (c && b) return run(reply, () => social.joinGroup(c.sub, b.code));
  });
  app.get<Id>('/groups/:id', async (req, reply) => {
    const c = await auth(req, reply);
    if (c && Uuid.safeParse(req.params.id).success) return run(reply, () => social.group(c.sub, req.params.id));
  });
  app.patch<Id>('/groups/:id', async (req, reply) => {
    const c = await auth(req, reply);
    const b = c && parse(z.object({ name: z.string().max(64) }), req.body, reply);
    if (c && b) return run(reply, () => social.renameGroup(c.sub, req.params.id, b.name));
  });
  app.post<Id>('/groups/:id/code', async (req, reply) => {
    const c = await auth(req, reply);
    if (c) return run(reply, () => social.newCode(c.sub, req.params.id));
  });
  app.post<Id>('/groups/:id/leave', async (req, reply) => {
    const c = await auth(req, reply);
    if (c) return run(reply, () => social.leave(c.sub, req.params.id));
  });
  app.delete<Id>('/groups/:id', async (req, reply) => {
    const c = await auth(req, reply);
    if (c) return run(reply, () => social.deleteGroup(c.sub, req.params.id));
  });
  app.delete<Member>('/groups/:id/members/:playerId', async (req, reply) => {
    const c = await auth(req, reply);
    if (c) return run(reply, () => social.kick(c.sub, req.params.id, req.params.playerId));
  });
  app.patch<Member>('/groups/:id/members/:playerId', async (req, reply) => {
    const c = await auth(req, reply);
    const b = c && parse(z.object({ role: z.enum(['owner', 'admin', 'member']) }), req.body, reply);
    if (c && b) return run(reply, () => social.setRole(c.sub, req.params.id, req.params.playerId, b.role));
  });
}
