import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';

export const ACCESS_TTL_SEC = 15 * 60;
export const REFRESH_TTL_DAYS = 90;

/** Šta nosi access token (čita ga i Colyseus soba bez baze). */
export interface AccessClaims {
  /** Player.id */
  sub: string;
  /** guestNumber → ime `guest{gn}` dok nema nadimka */
  gn: number;
  /** registrovan (ima bar jedan identitet) */
  reg: boolean;
  /** nadimak (samo registrovani) */
  nick?: string;
}

export interface SoloClaims {
  playerId: string;
  gameId: 'peaks' | 'spinyamb' | 'freecell' | 'kockice' | 'spider' | 'blocks' | 'blockfit' | 'ludo' | 'hexa' | 'five' | 'tictac';
  seed: string;
  layoutId?: string;
}

/** Takmičenje od 10 rundi (Solitaire): seed i pravila sa servera; `group` = LAN karta za cijelu sobu. */
export interface CompetitionClaims {
  playerId: string;
  sub: 'tripeaks' | 'golf' | 'pyramid';
  seed: string;
  ruleSetId: string;
  rulesVersion: number;
  group: boolean;
  /** kad je karta izdata (ms) */
  issuedAt: number;
}

/** Dnevni izazov: seed, nivo i pravila koje je server dao za taj dan (PLAN A5.3). */
export interface DailyClaims {
  playerId: string;
  board: string;
  day: string;
  seed: string;
  layoutId?: string;
  ruleSetId: string;
  rulesVersion: number;
}

export class TokenService {
  private readonly key: Uint8Array;

  constructor(secret: string) {
    if (secret.length < 16) throw new Error('JWT_SECRET mora imati bar 16 znakova');
    this.key = new TextEncoder().encode(secret);
  }

  async signAccess(c: AccessClaims): Promise<string> {
    return new SignJWT({ gn: c.gn, reg: c.reg, ...(c.nick ? { nick: c.nick } : {}) })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(c.sub)
      .setIssuedAt()
      .setIssuer('peakspin')
      .setExpirationTime(`${ACCESS_TTL_SEC}s`)
      .sign(this.key);
  }

  /** Solo partija sa serverskim seedom (i nivoom za Peaks): samo takve ulaze u rang liste. */
  async signSolo(c: SoloClaims): Promise<string> {
    return new SignJWT({ g: c.gameId, s: c.seed, ...(c.layoutId ? { l: c.layoutId } : {}) })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(c.playerId)
      .setIssuedAt()
      .setIssuer('peakspin-solo')
      .setExpirationTime('24h')
      .sign(this.key);
  }

  async verifySolo(token: string): Promise<SoloClaims | null> {
    try {
      const { payload: p } = await jwtVerify(token, this.key, { issuer: 'peakspin-solo', algorithms: ['HS256'] });
      if (typeof p.sub !== 'string' || (p.g !== 'peaks' && p.g !== 'spinyamb' && p.g !== 'freecell' && p.g !== 'kockice' && p.g !== 'spider' && p.g !== 'blocks' && p.g !== 'blockfit' && p.g !== 'ludo' && p.g !== 'hexa' && p.g !== 'five' && p.g !== 'tictac') || typeof p.s !== 'string') return null;
      return { playerId: p.sub, gameId: p.g, seed: p.s, layoutId: typeof p.l === 'string' ? p.l : undefined };
    } catch {
      return null;
    }
  }

  async signCompetition(c: Omit<CompetitionClaims, 'issuedAt'>): Promise<string> {
    return new SignJWT({ v: c.sub, s: c.seed, r: c.ruleSetId, n: c.rulesVersion, ...(c.group ? { g: 1 } : {}) })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(c.playerId)
      .setIssuedAt()
      .setIssuer('peakspin-competition')
      .setExpirationTime('24h')
      .sign(this.key);
  }

  async verifyCompetition(token: string): Promise<CompetitionClaims | null> {
    try {
      const { payload: p } = await jwtVerify(token, this.key, { issuer: 'peakspin-competition', algorithms: ['HS256'] });
      if (typeof p.sub !== 'string' || (p.v !== 'tripeaks' && p.v !== 'golf' && p.v !== 'pyramid') || typeof p.s !== 'string' || typeof p.r !== 'string' || typeof p.n !== 'number') return null;
      return { playerId: p.sub, sub: p.v, seed: p.s, ruleSetId: p.r, rulesVersion: p.n, group: p.g === 1, issuedAt: (p.iat ?? 0) * 1000 };
    } catch {
      return null;
    }
  }

  async signDaily(c: DailyClaims): Promise<string> {
    return new SignJWT({ b: c.board, d: c.day, s: c.seed, r: c.ruleSetId, v: c.rulesVersion, ...(c.layoutId ? { l: c.layoutId } : {}) })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(c.playerId)
      .setIssuedAt()
      .setIssuer('peakspin-daily')
      .setExpirationTime('26h')
      .sign(this.key);
  }

  async verifyDaily(token: string): Promise<DailyClaims | null> {
    try {
      const { payload: p } = await jwtVerify(token, this.key, { issuer: 'peakspin-daily', algorithms: ['HS256'] });
      if (typeof p.sub !== 'string' || typeof p.b !== 'string' || typeof p.d !== 'string' || typeof p.s !== 'string' || typeof p.r !== 'string' || typeof p.v !== 'number') return null;
      return { playerId: p.sub, board: p.b, day: p.d, seed: p.s, ruleSetId: p.r, rulesVersion: p.v, layoutId: typeof p.l === 'string' ? p.l : undefined };
    } catch {
      return null;
    }
  }

  /** null ako token nije ispravan ili je istekao. */
  async verifyAccess(token: string | undefined | null): Promise<AccessClaims | null> {
    if (!token) return null;
    try {
      const { payload } = await jwtVerify(token, this.key, { issuer: 'peakspin', algorithms: ['HS256'] });
      if (typeof payload.sub !== 'string' || typeof payload.gn !== 'number') return null;
      return { sub: payload.sub, gn: payload.gn, reg: payload.reg === true, nick: typeof payload.nick === 'string' ? payload.nick : undefined };
    } catch {
      return null;
    }
  }
}

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const newRefreshToken = () => randomBytes(32).toString('base64url');
export const newEmailCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0');
export const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Ime igrača kako ga vide drugi: nadimak ili guest{broj}. */
export const displayName = (p: { guestNumber: number; nickname: string | null }) => p.nickname ?? `guest${p.guestNumber}`;
