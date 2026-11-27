/**
 * Najmanji dio TCP API-ja koji LAN treba. Odgovara i `node:net` (testovi, kasnije server)
 * i `react-native-tcp-socket` (telefon), pa se modul ubacuje spolja.
 */
export interface SocketLike {
  write(data: string): unknown;
  destroy(): unknown;
  setEncoding(enc: 'utf8'): unknown;
  on(event: 'data', cb: (chunk: string | { toString(enc?: string): string }) => void): unknown;
  on(event: 'connect' | 'close', cb: () => void): unknown;
  on(event: 'error', cb: (err: Error) => void): unknown;
}

export interface ServerLike {
  listen(opts: { port: number; host?: string }, cb?: () => void): unknown;
  close(cb?: (err?: Error) => void): unknown;
  on(event: 'error', cb: (err: Error) => void): unknown;
  address(): { port: number; address?: string } | string | null;
}

export interface TcpModuleLike {
  createServer(onConnection: (socket: SocketLike) => void): ServerLike;
  createConnection(opts: { host: string; port: number }, onConnect?: () => void): SocketLike;
}

export const chunkToString = (c: string | { toString(enc?: string): string }) => (typeof c === 'string' ? c : c.toString('utf8'));
