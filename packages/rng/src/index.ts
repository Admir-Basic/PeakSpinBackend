/**
 * @peakspin/rng
 *
 * Deterministički (seeded) generator slučajnih brojeva.
 * Isti seed + iste labele = isti niz brojeva na telefonu, LAN hostu i serveru.
 *
 * Nikad ne koristiti Math.random() u engine kodu.
 */

export type Seed = string;

/** cyrb128: brzi string hash → četiri 32-bitna broja (početno stanje za sfc32). */
function cyrb128(str: string): [number, number, number, number] {
  let h1 = 1779033703,
    h2 = 3144134277,
    h3 = 1013904242,
    h4 = 2773480762;
  for (let i = 0, k; i < str.length; i++) {
    k = str.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4;
  h2 ^= h1;
  h3 ^= h1;
  h4 ^= h1;
  return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
}

/** sfc32: mali, brz i kvalitetan PRNG. Vraća float u [0, 1). */
function sfc32(a: number, b: number, c: number, d: number): () => number {
  return () => {
    a >>>= 0;
    b >>>= 0;
    c >>>= 0;
    d >>>= 0;
    let t = (a + b) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    d = (d + 1) | 0;
    t = (t + d) | 0;
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
}

export interface Rng {
  /** float u [0, 1) */
  next(): number;
  /** cijeli broj u [min, max] (uključivo) */
  int(min: number, max: number): number;
  /** nasumičan element niza */
  pick<T>(items: readonly T[]): T;
  /** izbor po težinama (težine ne moraju sumirati na 1) */
  weighted<T>(items: readonly { value: T; weight: number }[]): T;
  /** nova izmiješana kopija niza (Fisher–Yates) */
  shuffle<T>(items: readonly T[]): T[];
}

/** 128-bitni hash stringa (cyrb128) kao 32 hex znaka. Za otkrivanje izmjena (pravila, layout), nije kriptografski. */
export function hashString(str: string): string {
  return cyrb128(str)
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
}

export type SeedLabel = string | number;

/** Izvodi pod-seed za nezavisan tok, npr. deriveSeed(seed, 'reel', 2, 7). */
export function deriveSeed(seed: Seed, ...labels: SeedLabel[]): Seed {
  return labels.length === 0 ? seed : `${seed}/${labels.join('/')}`;
}

/**
 * Kreira RNG za dati seed i (opciono) labele toka.
 * Različite labele daju nezavisne tokove iz istog seeda meča.
 */
export function createRng(seed: Seed, ...labels: SeedLabel[]): Rng {
  const [a, b, c, d] = cyrb128(deriveSeed(seed, ...labels));
  const next = sfc32(a, b, c, d);
  // zagrijavanje: prvih nekoliko izlaza sfc32 je slabije izmiješano
  for (let i = 0; i < 12; i++) next();

  const int = (min: number, max: number) => {
    if (!Number.isInteger(min) || !Number.isInteger(max) || max < min) {
      throw new RangeError(`rng.int: neispravan opseg [${min}, ${max}]`);
    }
    return min + Math.floor(next() * (max - min + 1));
  };

  return {
    next,
    int,
    pick<T>(items: readonly T[]): T {
      if (items.length === 0) throw new RangeError('rng.pick: prazan niz');
      return items[int(0, items.length - 1)]!;
    },
    weighted<T>(items: readonly { value: T; weight: number }[]): T {
      const total = items.reduce((s, i) => s + Math.max(0, i.weight), 0);
      if (total <= 0) throw new RangeError('rng.weighted: zbir težina mora biti > 0');
      let r = next() * total;
      for (const item of items) {
        r -= Math.max(0, item.weight);
        if (r < 0) return item.value;
      }
      return items[items.length - 1]!.value;
    },
    shuffle<T>(items: readonly T[]): T[] {
      const arr = items.slice();
      for (let i = arr.length - 1; i > 0; i--) {
        const j = int(0, i);
        [arr[i], arr[j]] = [arr[j]!, arr[i]!];
      }
      return arr;
    },
  };
}

/**
 * Novi seed meča (128 bita, hex). Online ga generiše server,
 * na LAN-u domaćin. Zahtijeva globalThis.crypto (Node 19+, RN uz
 * react-native-get-random-values).
 */
export function generateSeed(): Seed {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
