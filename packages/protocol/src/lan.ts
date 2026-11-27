/** LAN konstante i poziv u sobu (QR / ručni unos). */

export const LAN_PORT = 47820;
/** mDNS servis: _peakspin._tcp */
export const MDNS_SERVICE = 'peakspin';
export const MDNS_PROTOCOL = 'tcp';
export const MDNS_DOMAIN = 'local.';

/** Klijent šalje ping ovako često; host zatvara vezu bez poruka duže od LIVENESS_MS. */
export const PING_INTERVAL_MS = 2000;
export const LIVENESS_MS = 8000;

export interface LanInvite {
  host: string;
  port: number;
  code: string;
}

/** Tekst u QR kodu: peakspin://lan?h=192.168.1.5&p=47820&c=K7QX */
export function lanInviteUrl(inv: LanInvite): string {
  return `peakspin://lan?h=${encodeURIComponent(inv.host)}&p=${inv.port}&c=${inv.code}`;
}

const HOST_RE = /^[A-Za-z0-9.:-]{1,64}$/;

/** Prihvata QR tekst ili ručni unos "192.168.1.5:47820 K7QX" / "192.168.1.5 K7QX". */
export function parseLanInvite(text: string): LanInvite | null {
  const s = text.trim();
  if (s.startsWith('peakspin://lan?')) {
    const q = new Map(
      s
        .slice('peakspin://lan?'.length)
        .split('&')
        .map((kv) => {
          const [k, v = ''] = kv.split('=');
          return [k!, decodeURIComponent(v)] as const;
        }),
    );
    return validInvite(q.get('h'), q.get('p'), q.get('c'));
  }
  const m = /^([^\s:]+)(?::(\d+))?\s+([A-Za-z0-9]{4,8})$/.exec(s);
  // ručni unos: IPv4 ili ime sa tačkom (npr. phone.local), da običan tekst ne prođe
  if (!m || !m[1]!.includes('.')) return null;
  return validInvite(m[1], m[2] ?? String(LAN_PORT), m[3]);
}

function validInvite(host?: string, port?: string, code?: string): LanInvite | null {
  if (!host || !HOST_RE.test(host)) return null;
  const p = Number(port);
  if (!Number.isInteger(p) || p < 1 || p > 65535) return null;
  if (!code || !/^[A-Za-z0-9]{4,8}$/.test(code)) return null;
  return { host, port: p, code: code.toUpperCase() };
}
