import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

export interface VerifiedIdToken {
  sub: string;
  email?: string;
  emailVerified: boolean;
}

/** Provjera ID tokena koji telefon dobije od Google/Apple prijave (potpis, issuer, audience, rok). */
export type IdTokenVerifier = (idToken: string) => Promise<VerifiedIdToken | null>;

export function jwksVerifier(opts: { jwks: JWTVerifyGetKey; issuers: string[]; audiences: string[] }): IdTokenVerifier {
  return async (idToken) => {
    if (opts.audiences.length === 0) return null; // provider nije podešen
    try {
      const { payload } = await jwtVerify(idToken, opts.jwks, { issuer: opts.issuers, audience: opts.audiences });
      if (typeof payload.sub !== 'string') return null;
      const email = typeof payload.email === 'string' ? payload.email.toLowerCase() : undefined;
      const ev = payload.email_verified;
      return { sub: payload.sub, email, emailVerified: ev === true || ev === 'true' };
    } catch {
      return null;
    }
  };
}

export const googleVerifier = (clientIds: string[]) =>
  jwksVerifier({
    jwks: createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs')),
    issuers: ['https://accounts.google.com', 'accounts.google.com'],
    audiences: clientIds,
  });

export const appleVerifier = (clientIds: string[]) =>
  jwksVerifier({
    jwks: createRemoteJWKSet(new URL('https://appleid.apple.com/auth/keys')),
    issuers: ['https://appleid.apple.com'],
    audiences: clientIds,
  });
