import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';

/** slike dizajna karata koje se preuzimaju (PLAN A12.4); piše ih `pnpm gen:cards` u ../app za dizajne sa `bundled: false` */
export const THEME_ASSETS_DIR = join(import.meta.dirname, '../public/themes');

const SKIN = /^[a-z0-9-]{1,32}$/;
/** 52 lica (c0–c51), poleđina, 42 Mahjong lica (m0–m41) */
const FILE = /^(c([0-9]|[1-4][0-9]|5[01])|back|m([0-9]|[1-3][0-9]|4[01]))\.png$/;

/**
 * `GET /themes/:skin/:file` (javno): slika dizajna. Adresa u aplikaciji nosi `?v=<hash slika>`, pa se slika smije
 * dugo keširati (nova verzija dizajna = nova adresa). Kasnije isto može dati CDN.
 */
export async function themeAssetRoutes(http: FastifyInstance, dir = THEME_ASSETS_DIR) {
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
