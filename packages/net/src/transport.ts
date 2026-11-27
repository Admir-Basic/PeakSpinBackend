import type { ClientMessage, HostMessage } from '@peakspin/protocol';
import type { PeerHandle, RoomHost } from './room';

export type TransportStatus = 'connecting' | 'open' | 'reconnecting' | 'closed';

/**
 * Veza klijenta prema autoritetu meča. Isti interfejs za LAN (TCP), loopback (host igra
 * na svom telefonu) i kasnije online (Colyseus). UI i logika meča ne znaju koji je.
 */
export interface Transport {
  readonly kind: 'lan' | 'loopback' | 'online';
  readonly status: TransportStatus;
  send(msg: ClientMessage): void;
  onMessage(cb: (msg: HostMessage) => void): () => void;
  onStatus(cb: (status: TransportStatus, reason?: string) => void): () => void;
  close(): void;
}

/** Mali emiter za transporte. */
export class Listeners<A extends unknown[]> {
  private set = new Set<(...a: A) => void>();
  add(cb: (...a: A) => void) {
    this.set.add(cb);
    return () => void this.set.delete(cb);
  }
  emit(...a: A) {
    for (const cb of [...this.set]) cb(...a);
  }
  clear() {
    this.set.clear();
  }
}

/** Asinhrono, ali odmah poslije trenutnog koda (kao microtask), bez ovisnosti o globalima. */
const defer = (fn: () => unknown) => void Promise.resolve().then(fn);

/**
 * Host igra na svom telefonu: njegov klijent priča sa RoomHost direktno, bez mreže.
 * Poruke idu asinhrono (microtask), kao preko mreže, da ne bi bilo ugniježđenih poziva.
 */
export class LoopbackTransport implements Transport {
  readonly kind = 'loopback' as const;
  status: TransportStatus = 'open';
  private readonly messages = new Listeners<[HostMessage]>();
  private readonly statuses = new Listeners<[TransportStatus, string | undefined]>();
  private readonly handle: PeerHandle;

  constructor(room: RoomHost) {
    this.handle = room.attach({
      send: (msg) => defer(() => this.status === 'open' && this.messages.emit(msg)),
      close: () => this.setClosed('closed by host'),
    });
  }

  send(msg: ClientMessage) {
    if (this.status !== 'open') return;
    defer(() => this.handle.receive(msg));
  }

  onMessage(cb: (msg: HostMessage) => void) {
    return this.messages.add(cb);
  }

  onStatus(cb: (s: TransportStatus, reason?: string) => void) {
    return this.statuses.add(cb);
  }

  close() {
    if (this.status === 'closed') return;
    this.handle.closed();
    this.setClosed();
  }

  private setClosed(reason?: string) {
    if (this.status === 'closed') return;
    this.status = 'closed';
    this.statuses.emit('closed', reason);
  }
}
