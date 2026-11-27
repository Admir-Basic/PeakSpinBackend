import { createRng, generateSeed } from '@peakspin/rng';

export * from './clock';
export * from './room';
export * from './transport';
export * from './lan/tcp';
export * from './lan/host';
export * from './lan/client';
export * from './online';
export * from './replay';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // bez 0/O i 1/I

/** Kod sobe za QR i ručni unos (4 znaka). */
export function randomRoomCode(len = 4): string {
  const rng = createRng(generateSeed(), 'room-code');
  return Array.from({ length: len }, () => CODE_CHARS[Math.floor(rng.next() * CODE_CHARS.length)]).join('');
}

/** Lokalni id igrača dok nema naloga (gost); čuva se na telefonu. */
export function randomPlayerId(): string {
  return `p_${generateSeed().slice(0, 12)}`;
}
