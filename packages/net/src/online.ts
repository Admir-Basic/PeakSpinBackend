import { HostMessageSchema, type ClientMessage, type HostMessage } from '@peakspin/protocol';
import { Listeners, type Transport, type TransportStatus } from './transport';

/** Kanal poruka u Colyseus sobi (sve PeakSpin poruke idu pod ovim tipom). */
export const ONLINE_MESSAGE = 'msg';
/** Ime Colyseus sobe za utrku (obje igre). */
export const ONLINE_ROOM = 'race';

/**
 * Dio Colyseus klijentske sobe (@colyseus/sdk) koji transport koristi.
 * Paket net ne ovisi o SDK-u; aplikacija ubaci pravu sobu.
 */
export interface OnlineRoomLike {
  readonly roomId: string;
  send(type: string, payload: unknown): void;
  onMessage(type: string, cb: (payload: unknown) => void): () => void;
  onLeave(cb: (code: number, reason?: string) => void): unknown;
  onDrop(cb: (code: number, reason?: string) => void): unknown;
  onReconnect(cb: () => void): unknown;
  leave(consented?: boolean): Promise<number>;
}

/**
 * Transport prema serveru (Colyseus). Prekid veze i ponovno spajanje radi SDK
 * (server čeka igrača `reconnectGraceSec`), a server tada ponovo pošalje start sa akcijama.
 */
export class OnlineTransport implements Transport {
  readonly kind = 'online' as const;
  status: TransportStatus = 'open';
  private readonly messages = new Listeners<[HostMessage]>();
  private readonly statuses = new Listeners<[TransportStatus, string | undefined]>();

  constructor(readonly room: OnlineRoomLike) {
    room.onMessage(ONLINE_MESSAGE, (payload) => {
      const r = HostMessageSchema.safeParse(payload);
      if (r.success) this.messages.emit(r.data);
    });
    room.onDrop((_code, reason) => this.setStatus('reconnecting', reason));
    room.onReconnect(() => this.setStatus('open'));
    room.onLeave((code, reason) => this.setStatus('closed', reason ?? String(code)));
  }

  send(msg: ClientMessage) {
    if (this.status === 'open') this.room.send(ONLINE_MESSAGE, msg);
  }

  onMessage(cb: (msg: HostMessage) => void) {
    return this.messages.add(cb);
  }

  onStatus(cb: (s: TransportStatus, reason?: string) => void) {
    return this.statuses.add(cb);
  }

  close() {
    if (this.status === 'closed') return;
    this.setStatus('closed');
    void this.room.leave(true).catch(() => {});
  }

  private setStatus(s: TransportStatus, reason?: string) {
    if (this.status === s) return;
    this.status = s;
    this.statuses.emit(s, reason);
  }
}
