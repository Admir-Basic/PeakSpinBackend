import { readFileSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { CatalogTheme } from '@peakspin/rules-schema';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';

/** slike dizajna karata koje se preuzimaju (PLAN A12.4); piše ih `pnpm gen:cards` u ../app za dizajne sa `bundled: false` */
export const THEME_ASSETS_DIR = join(import.meta.dirname, '../public/themes');

const SKIN = /^[a-z0-9-]{1,32}$/;

/** folder slika (testovi ga mijenjaju kroz `deps.themeAssetsDir`) */
let assetsDir = THEME_ASSETS_DIR;
export const setThemeAssetsDir = (dir: string) => {
  assetsDir = dir;
  manifests.clear();
};
const manifests = new Map<string, { mtimeMs: number; version: string | undefined }>();

/**
 * Verzija slika teme iz kataloga: `public/themes/<id>/manifest.json` (`{ "version": "<hash>" }`, piše ga `pnpm gen:cards`).
 * Čita se ponovo kad se fajl promijeni, pa nova slika na serveru odmah dobije novu adresu u aplikaciji. undefined = nema slika.
 */
export function themeImagesVersion(id: string): string | undefined {
  if (!SKIN.test(id)) return undefined;
  const file = join(assetsDir, id, 'manifest.json');
  try {
    const { mtimeMs } = statSync(file);
    const hit = manifests.get(id);
    if (hit && hit.mtimeMs === mtimeMs) return hit.version;
    const v = (JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown }).version;
    const version = typeof v === 'string' && v.length <= 40 ? v : undefined;
    manifests.set(id, { mtimeMs, version });
    return version;
  } catch {
    manifests.delete(id);
    return undefined;
  }
}

/** katalog tema sa verzijom slika (aplikacija je stavi u adresu slike, `?v=`) */
export const withImageVersions = (list: readonly CatalogTheme[]): CatalogTheme[] =>
  list.map((t) => {
    const version = themeImagesVersion(t.id);
    return version ? { ...t, version } : t;
  });
/** 52 lica (c0–c51), poleđina, 42 Mahjong lica (m0–m41) */
const FILE = /^(c([0-9]|[1-4][0-9]|5[01])|back|m([0-9]|[1-3][0-9]|4[01]))\.png$/;

/**
 * `GET /themes/:skin/:file` (javno): slika dizajna. Adresa u aplikaciji nosi `?v=<hash slika>`, pa se slika smije
 * dugo keširati (nova verzija dizajna = nova adresa). Kasnije isto može dati CDN.
 */
export async function themeAssetRoutes(http: FastifyInstance, dir = THEME_ASSETS_DIR) {
  setThemeAssetsDir(dir);
  http.get<{ Params: { skin: string; file: string } }>('/themes/:skin/:file', async (req, reply) => {
    const { skin, file } = req.params;
    if (!SKIN.test(skin) || !FILE.test(file)) return reply.code(404).send({ error: 'NOT_FOUND' });
    try {
      const data = await readFile(join(dir, skin, file));
      return reply.header('content-type', 'image/png').header('cache-control', 'public, max-age=31536000, immutable').send(data);
    } catch {
      return reply.code(404).send({ error: 'NOT_FOUND' });
    }
  });
}
