import { connect as netConnect, type Socket } from 'node:net';
import { connect as tlsConnect, type TLSSocket } from 'node:tls';
import { consoleMailer, type Mailer } from './service';

/**
 * Slanje emaila preko SMTP-a, bez dodatnih paketa.
 * `SMTP_URL`:
 *  - `smtps://korisnik:lozinka@smtp.example.com:465` (TLS od početka)
 *  - `smtp://korisnik:lozinka@smtp.example.com:587` (STARTTLS ako ga server nudi; obavezan kad ima lozinke)
 * Korisnik i lozinka se URL-enkodiraju (`@` → `%40`). `MAIL_FROM` je adresa pošiljaoca.
 * Bez `SMTP_URL` kod ide u konzolu servera (razvoj).
 */
export interface SmtpOptions {
  url: string;
  from: string;
  /** samo za testove (self-signed) */
  rejectUnauthorized?: boolean;
  timeoutMs?: number;
}

export class SmtpError extends Error {
  constructor(
    message: string,
    readonly reply?: string,
  ) {
    super(message);
  }
}

type Conn = Socket | TLSSocket;

/** Čita SMTP odgovore (više linija `250-…`, zadnja `250 …`). */
class Reader {
  private buf = '';
  private waiting: ((line: string) => void) | null = null;
  private failed: Error | null = null;
  private onFail: ((e: Error) => void) | null = null;

  attach(sock: Conn) {
    sock.setEncoding('utf8');
    sock.on('data', (d: string) => {
      this.buf += d;
      this.pump();
    });
    sock.on('error', (e) => this.fail(e));
    sock.on('close', () => this.fail(new SmtpError('SMTP veza zatvorena')));
  }

  private fail(e: Error) {
    if (this.failed) return;
    this.failed = e;
    this.onFail?.(e);
  }

  private pump() {
    if (!this.waiting) return;
    // kompletan odgovor: linija sa "NNN " (razmak) na kraju bloka
    const lines = this.buf.split('\r\n');
    for (let i = 0; i < lines.length - 1; i++) {
      if (/^\d{3}( |$)/.test(lines[i] ?? '')) {
        const reply = lines.slice(0, i + 1).join('\n');
        this.buf = lines.slice(i + 1).join('\r\n');
        const w = this.waiting;
        this.waiting = null;
        this.onFail = null;
        w(reply);
        return;
      }
    }
  }

  read(timeoutMs: number): Promise<string> {
    if (this.failed) return Promise.reject(this.failed);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new SmtpError('SMTP timeout')), timeoutMs);
      this.waiting = (r) => (clearTimeout(timer), resolve(r));
      this.onFail = (e) => (clearTimeout(timer), reject(e));
      this.pump();
    });
  }
}

const code = (reply: string) => Number(reply.slice(0, 3));

/** Tijelo poruke: tačka na početku reda se duplira (RFC 5321 4.5.2). */
const dotStuff = (s: string) => s.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
/** Zaglavlje sa ne-ASCII znakovima (RFC 2047). */
const header = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);

export async function sendSmtp(opts: SmtpOptions, msg: { to: string; subject: string; text: string }): Promise<void> {
  const u = new URL(opts.url);
  const secure = u.protocol === 'smtps:';
  if (!secure && u.protocol !== 'smtp:') throw new SmtpError(`SMTP_URL: nepoznat protokol ${u.protocol}`);
  const host = u.hostname;
  const port = Number(u.port || (secure ? 465 : 587));
  const user = decodeURIComponent(u.username);
  const pass = decodeURIComponent(u.password);
  const timeout = opts.timeoutMs ?? 15_000;
  const tlsOpts = { servername: host, rejectUnauthorized: opts.rejectUnauthorized ?? true };

  let sock: Conn = await new Promise<Conn>((resolve, reject) => {
    const s: Conn = secure ? tlsConnect({ host, port, ...tlsOpts }, () => resolve(s)) : netConnect({ host, port }, () => resolve(s));
    s.once('error', reject);
  });
  let reader = new Reader();
  reader.attach(sock);

  const cmd = async (line: string | null, ok: number[], hide = false) => {
    if (line !== null) sock.write(line + '\r\n');
    const r = await reader.read(timeout);
    if (!ok.includes(code(r))) throw new SmtpError(`SMTP ${hide ? '(auth)' : line?.split(' ')[0]}: ${r}`, r);
    return r;
  };

  try {
    await cmd(null, [220]);
    let ehlo = await cmd('EHLO peakspin', [250]);
    if (!secure && /STARTTLS/i.test(ehlo)) {
      await cmd('STARTTLS', [220]);
      sock.removeAllListeners('data');
      sock = await new Promise<TLSSocket>((resolve, reject) => {
        const t = tlsConnect({ socket: sock as Socket, ...tlsOpts }, () => resolve(t));
        t.once('error', reject);
      });
      reader = new Reader();
      reader.attach(sock);
      ehlo = await cmd('EHLO peakspin', [250]);
    } else if (!secure && user) {
      throw new SmtpError('SMTP server ne nudi STARTTLS; lozinka se ne šalje nešifrovano');
    }
    if (user) {
      if (/AUTH[^\n]*PLAIN/i.test(ehlo)) await cmd(`AUTH PLAIN ${Buffer.from(`\0${user}\0${pass}`, 'utf8').toString('base64')}`, [235], true);
      else {
        await cmd('AUTH LOGIN', [334]);
        await cmd(b64(user), [334], true);
        await cmd(b64(pass), [235], true);
      }
    }
    const fromAddr = opts.from.match(/<([^>]+)>/)?.[1] ?? opts.from;
    await cmd(`MAIL FROM:<${fromAddr}>`, [250]);
    await cmd(`RCPT TO:<${msg.to}>`, [250, 251]);
    await cmd('DATA', [354]);
    const body = [
      `From: ${opts.from}`,
      `To: ${msg.to}`,
      `Subject: ${header(msg.subject)}`,
      `Date: ${new Date().toUTCString()}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      (b64(msg.text).match(/.{1,76}/g) ?? []).join('\r\n'),
    ].join('\r\n');
    await cmd(`${dotStuff(body)}\r\n.`, [250]);
    await cmd('QUIT', [221]).catch(() => {});
  } finally {
    sock.destroy();
  }
}

/** Mailer za kod za prijavu. Bez SMTP_URL: konzola (razvoj). */
export function createMailer(env: { smtpUrl?: string; mailFrom?: string }): Mailer {
  if (!env.smtpUrl) return consoleMailer;
  const opts: SmtpOptions = { url: env.smtpUrl, from: env.mailFrom ?? 'PeakSpin <no-reply@peakspin.app>' };
  return {
    async sendLoginCode(email, code) {
      await sendSmtp(opts, {
        to: email,
        subject: `PeakSpin kod: ${code}`,
        text: `Tvoj kod za prijavu u PeakSpin je ${code}.\nVaži 10 minuta. Ako ga nisi tražio, samo ignoriši ovu poruku.\n\nYour PeakSpin sign-in code is ${code}. It is valid for 10 minutes.\n`,
      });
    },
  };
}
