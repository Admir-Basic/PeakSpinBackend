# PeakSpin backend (produkcija). Gradi se na serveru iz deploy/docker-compose.yml.
# Server radi kroz tsx (kao `pnpm start`); prije starta primijeni migracije baze.
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
RUN corepack enable
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile
ENV NODE_ENV=production
EXPOSE 2567 2568
CMD ["sh", "-c", "pnpm exec prisma migrate deploy && pnpm start"]
