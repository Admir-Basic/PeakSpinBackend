import { createHmac } from 'node:crypto';
import type { IceServer } from '@peakspin/protocol';
import type { Db } from './db';

/**
 * Glas u online sobi (WebRTC): ko sa kim smije pričati i ICE serveri.
 *
 * Za sada samo ljudi koji se znaju: dva igrača mogu pričati samo ako su u istoj grupi
 * (gost nema grupe, pa nema ni glasa). Server prenosi samo poruke za spajanje; zvuk ide
 * telefon ↔ telefon, ili preko TURN-a kad mreža ne pušta direktnu vezu. Ništa se ne snima.
 */
export interface VoiceConfig {
  /** STUN (javna adresa telefona); default Googleov javni */
  stunUrls: string[];
  /** TURN relej (coturn); prazno = bez releja (dio mobilnih mreža tada nema glas) */
  turnUrls: string[];
  /** coturn `static-auth-secret` (use-auth-secret): kratkotrajne lozinke po igraču */
  turnSecret?: string;
  /** koliko dugo važi TURN lozinka (s) */
  turnTtlSec: number;
}

export const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

export class VoiceService {
  constructor(
    private readonly db: Db,
    private readonly cfg: VoiceConfig,
  ) {}

  /** Parovi igrača (iz `ids`) koji dijele bar jednu grupu. */
  async pairs(ids: string[]): Promise<Set<string>> {
    const out = new Set<string>();
    const unique = [...new Set(ids)];
    if (unique.length < 2) return out;
    const rows = await this.db.groupMember.findMany({ where: { playerId: { in: unique } }, select: { groupId: true, playerId: true } });
    const byGroup = new Map<string, string[]>();
    for (const r of rows) byGroup.set(r.groupId, [...(byGroup.get(r.groupId) ?? []), r.playerId]);
    for (const members of byGroup.values())
      for (let i = 0; i < members.length; i++) for (let j = i + 1; j < members.length; j++) out.add(pairKey(members[i]!, members[j]!));
    return out;
  }

  /** ICE serveri za igrača; TURN lozinka po coturn REST šemi (korisnik = `istek:id`, lozinka = HMAC-SHA1). */
  iceServers(playerId: string, nowMs: number): IceServer[] {
    const list: IceServer[] = [];
    if (this.cfg.stunUrls.length) list.push({ urls: this.cfg.stunUrls });
    if (this.cfg.turnUrls.length && this.cfg.turnSecret) {
      const username = `${Math.floor(nowMs / 1000) + this.cfg.turnTtlSec}:${playerId}`;
      const credential = createHmac('sha1', this.cfg.turnSecret).update(username).digest('base64');
      list.push({ urls: this.cfg.turnUrls, username, credential });
    }
    return list;
  }
}
