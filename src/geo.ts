import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createGunzip } from 'node:zlib';
import { Reader, type CountryResponse } from 'mmdb-lib';

/**
 * PLAN A14.1: država igrača iz IP adrese. Samo ISO 3166-1 alpha-2 (npr. "BA"); IP se ne čuva i ne šalje nikome.
 * Baza je lokalni MMDB fajl (DB-IP "IP to Country Lite", CC BY 4.0, ili MaxMind GeoLite2 Country, isti oblik),
 * `pnpm geo:update` ga skine. Bez fajla lookup vraća null (aplikacija tada šalje regiju telefona).
 */
export type GeoLookup = (ip: string) => string | null;

/** Oznake koje nisu država (nepoznato, Tor, kontinent, anonimni proxy). */
const NOT_COUNTRY = new Set(['ZZ', 'XX', 'T1', 'EU', 'AP', 'A1', 'A2', 'O1']);

export function normCountry(c: unknown): string | null {
  if (typeof c !== 'string') return null;
  const u = c.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(u) && !NOT_COUNTRY.has(u) ? u : null;
}

export const DEFAULT_GEO_DB = fileURLToPath(new URL('../data/geo/country.mmdb', import.meta.url));

/**
 * Lookup iz MMDB fajla. Fajl se učita lijeno i ponovo kad se promijeni (provjera najviše jednom na sat), pa mjesečna
 * zamjena (`pnpm geo:update` iz crona) ne traži restart servera.
 */
export function mmdbLookup(path = DEFAULT_GEO_DB, log: (m: string) => void = console.log): GeoLookup {
  let reader: Reader<CountryResponse> | null = null;
  let mtime = 0;
  let checkedAt = -Infinity;
  let warned = false;
  const refresh = () => {
    const now = Date.now();
    if (now - checkedAt < 3_600_000) return;
    checkedAt = now;
    try {
      const st = statSync(path);
      if (st.mtimeMs === mtime && reader) return;
      reader = new Reader<CountryResponse>(readFileSync(path));
      mtime = st.mtimeMs;
      log(`[geo] baza država učitana (${path})`);
    } catch {
      if (!warned) log(`[geo] nema baze država (${path}); pokreni pnpm geo:update`);
      warned = true;
    }
  };
  return (ip) => {
    refresh();
    if (!reader || !ip) return null;
    try {
      const r = reader.get(ip.replace(/^::ffff:/, ''));
      return normCountry(r?.country?.iso_code ?? r?.registered_country?.iso_code);
    } catch {
      return null;
    }
  };
}

/** Adresa DB-IP Lite baze za mjesec (YYYY-MM). */
export const dbipUrl = (month: string) => `https://download.db-ip.com/free/dbip-country-lite-${month}.mmdb.gz`;

/** Skine DB-IP Lite bazu (ovaj mjesec, inače prošli) u `path`. Upis preko privremenog fajla, pa server nikad ne čita pola. */
export async function downloadGeoDb(path = DEFAULT_GEO_DB, now = new Date()) {
  const months = [0, 1].map((back) => {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));
    return d.toISOString().slice(0, 7);
  });
  if (!existsSync(dirname(path))) mkdirSync(dirname(path), { recursive: true });
  for (const m of months) {
    const res = await fetch(dbipUrl(m));
    if (!res.ok || !res.body) continue;
    const tmp = `${path}.tmp`;
    await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream), createGunzip(), createWriteStream(tmp));
    // provjera da je fajl ispravna baza prije zamjene
    new Reader<CountryResponse>(readFileSync(tmp));
    renameSync(tmp, path);
    return m;
  }
  throw new Error('DB-IP baza nije dostupna (ovaj ni prošli mjesec)');
}
