import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from './generated/prisma/client';

export const DEFAULT_DATABASE_URL = 'postgresql://peakspin:peakspin@localhost:5440/peakspin?schema=public';

/** Šema po klijentu: adapter je dodaje samo Prisma upitima, sirovi SQL je mora navesti sam. */
const schemas = new WeakMap<object, string>();

/** Puno ime tabele za sirovi SQL ("šema"."Tabela"). */
export const table = (db: object, name: string) => Prisma.raw(`"${schemas.get(db) ?? 'public'}"."${name}"`);

/** Jedan PrismaClient po procesu (svaki ima svoj pool). `?schema=` iz URL-a ide adapteru. */
export function createPrisma(url: string = process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL): PrismaClient {
  const schema = /[?&]schema=([a-z0-9_]+)/i.exec(url)?.[1];
  const connectionString = url.replace(/([?&])schema=[^&]+&?/, '$1').replace(/[?&]$/, '');
  const adapter = new PrismaPg({ connectionString }, schema ? { schema } : undefined);
  const client = new PrismaClient({ adapter });
  schemas.set(client, schema ?? 'public');
  return client;
}

export type Db = PrismaClient;
export { Prisma } from './generated/prisma/client';
