import {
  LineDecoder,
  PING_INTERVAL_MS,
  encodeLine,
  parseHostMessage,
  type ClientMessage,
  type HostMessage,
  type LanInvite,
} from '@peakspin/protocol';
import type { Clock } from '../clock';
import { Listeners, type Transport, type TransportStatus } from '../transport';
import { chunkToString, type SocketLike, type TcpModuleLike } from './tcp';

export interface LanClientOptions {
  /** koliko dugo pokušavati ponovno spajanje poslije prekida (ms) */
  reconnectForMs?: number;
  reconnectEveryMs?: number;
  pingEveryMs?: number;
}

/**
 * Klijent preko TCP-a prema hostu na LAN-u / hotspotu.
 * Pinga hosta (host zatvara tihe veze), mjeri RTT i sam se ponovo spaja poslije prekida;
 * tada ponovo šalje zadnji `join`, pa host vrati igrača u meč.
 */
export class LanClientTransport implements Transport {
  readonly kind = 'lan' as const;
  status: TransportStatus = 'connecting';
  rttMs: number | null = null;

  private socket: SocketLike | null = null;
  private readonly messages = new Listeners<[HostMessage]>();
  private readonly statuses = new Listeners<[TransportStatus, string | undefined]>();
  private lastJoin: Extract<ClientMessage, { t: 'join' }> | null = null;
  private pingTimer: unknown = null;
  private retryTimer: unknown = null;
  private lostAt: number | null = null;
  private pingSeq = 0;
  private everOpened = false;
  private closedByUser = false;

  constructor(
    private readonly tcp: TcpModuleLike,
    readonly invite: LanInvite,
    private readonly clock: Clock,
    private readonly opts: LanClientOptions = {},
  ) {
    this.connect();
  }

  private connect() {
    const decoder = new LineDecoder();
    let alive = true;
    const socket = this.tcp.createConnection({ host: this.invite.host, port: this.invite.port }, () => {
      if (!alive) return;
      this.everOpened = true;
      this.lostAt = null;
      this.setStatus('open');
      if (this.lastJoin) this.write(this.lastJoin);
      this.startPing();
    });
    this.socket = socket;
    socket.setEncoding('utf8');

    socket.on('data', (chunk) => {
      let lines: string[];
      try {
        lines = decoder.push(chunkToString(chunk));
      } catch {
        return;
      }
      for (const line of lines) {
        const p = parseHostMessage(line);
        if (!p.ok) continue;
        if (p.msg.t === 'pong') this.rttMs = this.clock.now() - p.msg.sentAt;
        else if (p.msg.t === 'error') this.lastJoin = null; // host je odbio; ne pokušavaj ponovo
        this.messages.emit(p.msg);
      }
    });
    const lost = (reason: string) => {
      if (!alive) return;
      alive = false;
      this.stopPing();
      this.socket = null;
      this.onLost(reason);
    };
    socket.on('close', () => lost('close'));
    socket.on('error', (e) => lost(e.message));
  }

  private onLost(reason: string) {
    if (this.closedByUser) return;
    const window = this.opts.reconnectForMs ?? 30_000;
    // prva veza nije ni uspjela ili host je odbio join: nema smisla ponavljati
    if (!this.everOpened || !this.lastJoin) return this.setStatus('closed', reason);
    this.lostAt ??= this.clock.now();
    if (this.clock.now() - this.lostAt > window) return this.setStatus('closed', reason);
    this.setStatus('reconnecting', reason);
    this.retryTimer = this.clock.setTimeout(() => {
      this.retryTimer = null;
      if (!this.closedByUser) this.connect();
    }, this.opts.reconnectEveryMs ?? 1000);
  }

  private startPing() {
    this.stopPing();
    const every = this.opts.pingEveryMs ?? PING_INTERVAL_MS;
    const tick = () => {
      this.write({ t: 'ping', id: ++this.pingSeq, sentAt: this.clock.now() });
      this.pingTimer = this.clock.setTimeout(tick, every);
    };
    tick();
  }

  private stopPing() {
    if (this.pingTimer !== null) this.clock.clearTimeout(this.pingTimer);
    this.pingTimer = null;
  }

  private write(msg: ClientMessage) {
    // zatvorena veza (host otišao): poruka se preskače, ponovno spajanje radi 'close'
    try {
      this.socket?.write(encodeLine(msg));
    } catch {}
  }

  send(msg: ClientMessage) {
    if (msg.t === 'join') this.lastJoin = msg;
    if (msg.t === 'leave') this.lastJoin = null;
    if (this.status === 'open') this.write(msg);
  }

  onMessage(cb: (msg: HostMessage) => void) {
    return this.messages.add(cb);
  }

  onStatus(cb: (s: TransportStatus, reason?: string) => void) {
    return this.statuses.add(cb);
  }

  close() {
    this.closedByUser = true;
    this.stopPing();
    if (this.retryTimer !== null) this.clock.clearTimeout(this.retryTimer);
    this.socket?.destroy();
    this.socket = null;
    this.setStatus('closed');
  }

  private setStatus(s: TransportStatus, reason?: string) {
    if (this.status === s) return;
    this.status = s;
    this.statuses.emit(s, reason);
  }
}
