import { startBoosters } from '../rewards';
import type { Db } from '../db';
import { currentRewardRules, walletOf, type Wallet } from '../rewards';
import type { IdTokenVerifier } from './idtoken';
import { REFRESH_TTL_DAYS, displayName, newEmailCode, newRefreshToken, sameHash, sha256, type TokenService } from './tokens';

export type Provider = 'email' | 'google' | 'apple';

export interface Mailer {
  sendLoginCode(email: string, code: string): Promise<void>;
}

/** Razvoj: kod se samo ispiše u konzolu servera. */
export const consoleMailer: Mailer = {
  async sendLoginCode(email, code) {
    console.log(`[mail] kod za prijavu ${email}: ${code}`);
  },
};

export class AuthError extends Error {
  constructor(
    readonly code:
      | 'INVALID_REFRESH'
      | 'INVALID_CODE'
      | 'CODE_EXPIRED'
      | 'TOO_MANY_ATTEMPTS'
      | 'RATE_LIMITED'
      | 'INVALID_ID_TOKEN'
      | 'PROVIDER_DISABLED'
      | 'NOT_REGISTERED'
      | 'NICKNAME_TAKEN'
      | 'BAD_NICKNAME'
      | 'NO_NAME_CHANGE'
      | 'NOT_FOUND'
      | 'MAIL_FAILED',
    message: string = code,
  ) {
    super(message);
  }
}

export interface Session {
  player: PlayerDto;
  accessToken: string;
  refreshToken: string;
  /** true kad je prijava ušla u postojeći nalog umjesto u trenutnog gosta */
  switchedAccount?: boolean;
}

export interface PlayerDto {
  id: string;
  guestNumber: number;
  name: string;
  nickname: string | null;
  registered: boolean;
  providers: Provider[];
  createdAt: string;
  wallet: Wallet;
}

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const NICK_RE = /^[\p{L}\p{N}_.-]{3,16}$/u;
const CODE_TTL_MS = 10 * 60_000;
const CODE_MAX_ATTEMPTS = 5;
/** najviše ovoliko kodova po emailu u 15 minuta */
const CODE_RATE = 3;

/**
 * Nalozi. Gost (`guest{broj}`) dobija se jednim pozivom i ostaje zauvijek. Registracija
 * (email kod, Google, Apple) dodaje identitet istom igraču, pa napredak ostaje.
 * Ako identitet već pripada drugom igraču, prijava ulazi u taj nalog (npr. novi telefon).
 */
export class AuthService {
  constructor(
    private readonly db: Db,
    private readonly tokens: TokenService,
    private readonly mailer: Mailer,
    private readonly verifiers: { google: IdTokenVerifier; apple: IdTokenVerifier },
  ) {}

  async createGuest(deviceName?: string): Promise<Session> {
    const p = await this.db.player.create({ data: { hints: currentRewardRules().hintsStart, energy: currentRewardRules().economy.energyMax, ...startBoosters() } });
    return this.issue(p.id, deviceName);
  }

  async refresh(refreshToken: string, deviceName?: string): Promise<Session> {
    const row = await this.db.refreshToken.findUnique({ where: { tokenHash: sha256(refreshToken) } });
    if (!row || row.revokedAt || row.expiresAt < new Date()) {
      // ponovna upotreba već rotiranog tokena: neko ga je ukrao, ugasi sve sesije tog igrača
      if (row?.revokedAt) await this.db.refreshToken.updateMany({ where: { playerId: row.playerId, revokedAt: null }, data: { revokedAt: new Date() } });
      throw new AuthError('INVALID_REFRESH');
    }
    await this.db.refreshToken.update({ where: { id: row.id }, data: { revokedAt: new Date() } });
    return this.issue(row.playerId, deviceName ?? row.deviceName ?? undefined);
  }

  async logout(refreshToken: string) {
    await this.db.refreshToken.updateMany({ where: { tokenHash: sha256(refreshToken), revokedAt: null }, data: { revokedAt: new Date() } });
  }

  async me(playerId: string): Promise<PlayerDto> {
    const p = await this.db.player.update({ where: { id: playerId }, data: { lastSeenAt: new Date() }, include: { identities: true } }).catch(() => null);
    if (!p) throw new AuthError('NOT_FOUND');
    return toDto(p);
  }

  /**
   * Brisanje naloga (zahtjev Google Playa i App Storea). Briše igrača i sve vezano za njega
   * (identiteti, sesije, napredak, nagrade, rezultati, prijatelji, članstva). U mečevima ostaje
   * samo anoniman red. Grupa koju vodi dobije novog vlasnika (najstariji admin, pa najstariji član),
   * a grupa bez drugih članova se briše.
   */
  async deleteAccount(playerId: string) {
    const player = await this.db.player.findUnique({ where: { id: playerId }, include: { identities: true } });
    if (!player) throw new AuthError('NOT_FOUND');
    await this.db.$transaction(async (tx) => {
      const owned = await tx.groupMember.findMany({ where: { playerId, role: 'owner' } });
      for (const g of owned) {
        const others = await tx.groupMember.findMany({ where: { groupId: g.groupId, playerId: { not: playerId } }, orderBy: { joinedAt: 'asc' } });
        const heir = others.find((m) => m.role === 'admin') ?? others[0];
        if (heir) await tx.groupMember.update({ where: { groupId_playerId: { groupId: g.groupId, playerId: heir.playerId } }, data: { role: 'owner' } });
        else await tx.group.delete({ where: { id: g.groupId } });
      }
      const emails = player.identities.filter((i) => i.provider === 'email').map((i) => i.subject);
      if (emails.length) await tx.emailCode.deleteMany({ where: { email: { in: emails } } });
      await tx.player.delete({ where: { id: playerId } });
    });
    return { deleted: true };
  }

  // ─────────────────────────── email kod ───────────────────────────

  async startEmail(rawEmail: string) {
    const email = rawEmail.trim().toLowerCase();
    if (!EMAIL_RE.test(email)) throw new AuthError('INVALID_CODE', 'Neispravan email');
    const recent = await this.db.emailCode.count({ where: { email, createdAt: { gt: new Date(Date.now() - 15 * 60_000) } } });
    if (recent >= CODE_RATE) throw new AuthError('RATE_LIMITED', 'Previše kodova, pokušaj za nekoliko minuta');
    const code = newEmailCode();
    await this.db.emailCode.create({ data: { email, codeHash: sha256(`${email}:${code}`), expiresAt: new Date(Date.now() + CODE_TTL_MS) } });
    try {
      await this.mailer.sendLoginCode(email, code);
    } catch (e) {
      console.error('[mail] slanje nije uspjelo:', (e as Error).message);
      throw new AuthError('MAIL_FAILED', 'Email trenutno ne može biti poslan, pokušaj kasnije');
    }
  }

  async verifyEmail(rawEmail: string, code: string, currentPlayerId: string | null, deviceName?: string): Promise<Session> {
    const email = rawEmail.trim().toLowerCase();
    const row = await this.db.emailCode.findFirst({ where: { email, consumedAt: null }, orderBy: { createdAt: 'desc' } });
    if (!row) throw new AuthError('INVALID_CODE');
    if (row.expiresAt < new Date()) throw new AuthError('CODE_EXPIRED');
    if (row.attempts >= CODE_MAX_ATTEMPTS) throw new AuthError('TOO_MANY_ATTEMPTS');
    if (!sameHash(row.codeHash, sha256(`${email}:${code.trim()}`))) {
      await this.db.emailCode.update({ where: { id: row.id }, data: { attempts: { increment: 1 } } });
      throw new AuthError('INVALID_CODE');
    }
    await this.db.emailCode.update({ where: { id: row.id }, data: { consumedAt: new Date() } });
    return this.signIn('email', email, email, currentPlayerId, deviceName);
  }

  // ─────────────────────────── Google / Apple ───────────────────────────

  async signInWithIdToken(provider: 'google' | 'apple', idToken: string, currentPlayerId: string | null, deviceName?: string): Promise<Session> {
    const v = await this.verifiers[provider](idToken);
    if (!v) throw new AuthError('INVALID_ID_TOKEN');
    return this.signIn(provider, v.sub, v.emailVerified ? v.email : undefined, currentPlayerId, deviceName);
  }

  /**
   * Zajednički tok: identitet postoji → prijava u taj nalog; ne postoji → dodaj ga
   * trenutnom gostu (registracija bez gubitka napretka) ili napravi novog igrača.
   */
  private async signIn(provider: Provider, subject: string, email: string | undefined, currentPlayerId: string | null, deviceName?: string): Promise<Session> {
    const existing = await this.db.identity.findUnique({ where: { provider_subject: { provider, subject } } });
    if (existing) {
      const s = await this.issue(existing.playerId, deviceName);
      return { ...s, switchedAccount: currentPlayerId !== null && currentPlayerId !== existing.playerId };
    }
    let playerId = currentPlayerId;
    if (playerId && !(await this.db.player.findUnique({ where: { id: playerId } }))) playerId = null;
    if (!playerId) playerId = (await this.db.player.create({ data: { hints: currentRewardRules().hintsStart, energy: currentRewardRules().economy.energyMax, ...startBoosters() } })).id;
    await this.db.identity.create({ data: { playerId, provider, subject, email } });
    return this.issue(playerId, deviceName);
  }

  // ─────────────────────────── profil ───────────────────────────

  async setNickname(playerId: string, raw: string): Promise<PlayerDto> {
    const nickname = raw.trim();
    if (!NICK_RE.test(nickname) || /^guest\d*$/i.test(nickname)) throw new AuthError('BAD_NICKNAME', 'Nadimak: 3–16 slova, brojeva, _ . -');
    const p = await this.db.player.findUnique({ where: { id: playerId }, include: { identities: true } });
    if (!p) throw new AuthError('NOT_FOUND');
    if (p.identities.length === 0) throw new AuthError('NOT_REGISTERED', 'Nadimak traži registraciju');
    // isti nadimak: ništa se ne troši
    if (p.nickname === nickname) return toDto(p);
    // svaka promjena troši jednu (prva je besplatna, dalje "Promjena imena" u prodavnici)
    if (p.nameChanges < 1) throw new AuthError('NO_NAME_CHANGE', 'Za novu promjenu imena kupi "Promjena imena" u prodavnici');
    try {
      const u = await this.db.player.update({
        where: { id: playerId, nameChanges: { gte: 1 } },
        data: { nickname, nicknameKey: nickname.toLowerCase(), nameChanges: { decrement: 1 } },
        include: { identities: true },
      });
      return toDto(u);
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new AuthError('NICKNAME_TAKEN', 'Nadimak je zauzet');
      // istovremena promjena je potrošila zadnju
      if ((e as { code?: string }).code === 'P2025') throw new AuthError('NO_NAME_CHANGE', 'Za novu promjenu imena kupi "Promjena imena" u prodavnici');
      throw e;
    }
  }

  // ─────────────────────────── tokeni ───────────────────────────

  private async issue(playerId: string, deviceName?: string): Promise<Session> {
    const p = await this.db.player.update({ where: { id: playerId }, data: { lastSeenAt: new Date() }, include: { identities: true } });
    const refreshToken = newRefreshToken();
    await this.db.refreshToken.create({
      data: { playerId, tokenHash: sha256(refreshToken), deviceName: deviceName?.slice(0, 60), expiresAt: new Date(Date.now() + REFRESH_TTL_DAYS * 86_400_000) },
    });
    const dto = toDto(p);
    const accessToken = await this.tokens.signAccess({ sub: p.id, gn: p.guestNumber, reg: dto.registered, nick: p.nickname ?? undefined });
    return { player: dto, accessToken, refreshToken };
  }
}

function toDto(p: { id: string; guestNumber: number; nickname: string | null; createdAt: Date; coins: number; xp: number; identities: { provider: string }[] }): PlayerDto {
  return {
    id: p.id,
    guestNumber: p.guestNumber,
    name: displayName(p),
    nickname: p.nickname,
    registered: p.identities.length > 0,
    providers: [...new Set(p.identities.map((i) => i.provider as Provider))],
    createdAt: p.createdAt.toISOString(),
    wallet: walletOf(p),
  };
}
