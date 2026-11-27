import { defineConfig } from 'prisma/config';

// Lokalna baza: `pnpm db:up` (docker-compose.yml u root-u, port 5440).
export const DEFAULT_DATABASE_URL = 'postgresql://peakspin:peakspin@localhost:5440/peakspin?schema=public';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL },
});
