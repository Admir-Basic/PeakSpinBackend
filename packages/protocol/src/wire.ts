import { ClientMessageSchema, HostMessageSchema, type ClientMessage, type HostMessage } from './messages';

/**
 * Format na žici (LAN TCP): jedna JSON poruka po liniji (NDJSON).
 * Online transport (Colyseus) šalje iste objekte, samo bez linija.
 */
export function encodeLine(msg: ClientMessage | HostMessage): string {
  return JSON.stringify(msg) + '\n';
}

/** Max. dužina jedne poruke; start sa layoutom je najveći (~20 KB). */
export const MAX_LINE = 256 * 1024;

/** Skuplja TCP komade u cijele linije. */
export class LineDecoder {
  private buf = '';

  /** Vraća cijele linije iz komada; ostatak čeka sljedeći komad. Baca grešku na predugu liniju. */
  push(chunk: string): string[] {
    this.buf += chunk;
    const lines: string[] = [];
    let i: number;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (line) lines.push(line);
    }
    if (this.buf.length > MAX_LINE) {
      this.buf = '';
      throw new Error('LINE_TOO_LONG');
    }
    return lines;
  }
}

type Parsed<T> = { ok: true; msg: T } | { ok: false; error: string };

function parseWith<T>(schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { message: string } } }, line: string): Parsed<T> {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return { ok: false, error: 'BAD_JSON' };
  }
  const r = schema.safeParse(raw);
  return r.success ? { ok: true, msg: r.data } : { ok: false, error: r.error.message };
}

/** Host provjerava sve što dođe od klijenta (ne vjeruje ničemu). */
export const parseClientMessage = (line: string) => parseWith<ClientMessage>(ClientMessageSchema as never, line);
export const parseHostMessage = (line: string) => parseWith<HostMessage>(HostMessageSchema as never, line);
