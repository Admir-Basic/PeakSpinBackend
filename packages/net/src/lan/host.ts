import { LAN_PORT, LIVENESS_MS, LineDecoder, encodeLine, parseClientMessage } from '@peakspin/protocol';
import type { Clock } from '../clock';
import type { RoomHost } from '../room';
import { chunkToString, type ServerLike, type SocketLike, type TcpModuleLike } from './tcp';

/**
 * TCP server na telefonu domaćina. Svaku vezu predaje RoomHost-u: NDJSON poruke,
 * provjera šemom (host ne vjeruje klijentu) i zatvaranje "mrtvih" veza (bez pinga).
 */
export class LanHostServer {
  private server: ServerLike | null = null;
  private readonly sockets = new Set<SocketLike>();

  constructor(
    private readonly room: RoomHost,
    private readonly tcp: TcpModuleLike,
    private readonly clock: Clock,
    private readonly opts: { port?: number; host?: string; livenessMs?: number } = {},
  ) {}

  /** Pokreće server; vraća stvarni port (0 = bilo koji slobodan, za testove). */
  listen(): Promise<number> {
    const port = this.opts.port ?? LAN_PORT;
    return new Promise((resolve, reject) => {
      const server = this.tcp.createServer((socket) => this.onSocket(socket));
      this.server = server;
      server.on('error', reject);
      server.listen({ port, host: this.opts.host ?? '0.0.0.0' }, () => {
        const a = server.address();
        resolve(typeof a === 'object' && a ? a.port : port);
      });
    });
  }

  private onSocket(socket: SocketLike) {
    this.sockets.add(socket);
    socket.setEncoding('utf8');
    const decoder = new LineDecoder();
    let open = true;
    const liveness = this.opts.livenessMs ?? LIVENESS_MS;
    let lastSeen = this.clock.now();
    let watchdog: unknown = null;

    const close = () => {
      if (!open) return;
      open = false;
      if (watchdog !== null) this.clock.clearTimeout(watchdog);
      this.sockets.delete(socket);
      socket.destroy();
      handle.closed();
    };
    const watch = () => {
      watchdog = this.clock.setTimeout(() => {
        if (!open) return;
        if (this.clock.now() - lastSeen >= liveness) close();
        else watch();
      }, liveness);
    };

    // react-native-tcp-socket baci "Socket is closed" kad je druga strana već zatvorila vezu,
    // a 'close' još nije stigao (gost izađe dok host šalje stanje sobe): tada samo zatvori vezu
    const write = (line: string) => {
      if (!open) return;
      try {
        socket.write(line);
      } catch {
        close();
      }
    };

    const handle = this.room.attach({
      send: (msg) => write(encodeLine(msg)),
      close: () => {
        // pusti da poruka (npr. error) ode prije zatvaranja
        if (open) this.clock.setTimeout(close, 50);
      },
    });

    socket.on('data', (chunk) => {
      lastSeen = this.clock.now();
      let lines: string[];
      try {
        lines = decoder.push(chunkToString(chunk));
      } catch {
        return close();
      }
      for (const line of lines) {
        const parsed = parseClientMessage(line);
        if (!parsed.ok) {
          write(encodeLine({ t: 'error', code: 'BAD_MESSAGE', message: 'Neispravna poruka' }));
          continue;
        }
        handle.receive(parsed.msg);
      }
    });
    socket.on('close', close);
    socket.on('error', close);
    watch();
  }

  close(): Promise<void> {
    for (const s of this.sockets) s.destroy();
    this.sockets.clear();
    const server = this.server;
    this.server = null;
    return new Promise((resolve) => (server ? server.close(() => resolve()) : resolve()));
  }
}
