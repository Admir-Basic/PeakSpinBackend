import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { createPrisma } from '../src/db';

const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgresql://peakspin:peakspin@localhost:5440/peakspin_test';
const migrationsDir = fileURLToPath(new URL('../prisma/migrations/', import.meta.url));

/**
 * Svaki test fajl dobija svoju šemu u bazi peakspin_test (testovi se vrte paralelno).
 * Šema se pravi iznova i na nju se primijene sve migracije. Treba `pnpm db:up`.
 */
export async function testDatabase(name: string) {
  const schema = `t_${name.replace(/[^a-z0-9_]/gi, '_').toLowerCase()}`;
  const client = new pg.Client({ connectionString: TEST_DB });
  try {
    await client.connect();
  } catch (e) {
    throw new Error(`Test baza nije dostupna (${TEST_DB}). Pokreni "pnpm db:up". ${(e as Error).message}`);
  }
  await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE; CREATE SCHEMA "${schema}"; SET search_path TO "${schema}";`);
  for (const dir of readdirSync(migrationsDir).filter((d) => /^\d+_/.test(d)).sort()) {
    await client.query(readFileSync(join(migrationsDir, dir, 'migration.sql'), 'utf8'));
  }
  await client.end();
  const url = `${TEST_DB}?schema=${schema}`;
  return { url, db: createPrisma(url) };
}
