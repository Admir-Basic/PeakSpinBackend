-- AlterTable
ALTER TABLE "Player" ADD COLUMN     "coins" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "xp" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "RewardLedger" (
    "id" UUID NOT NULL,
    "playerId" UUID NOT NULL,
    "source" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "coins" INTEGER NOT NULL,
    "xp" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RewardLedger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScoreEntry" (
    "id" UUID NOT NULL,
    "playerId" UUID NOT NULL,
    "gameId" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "seed" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ScoreEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RewardLedger_playerId_source_createdAt_idx" ON "RewardLedger"("playerId", "source", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "RewardLedger_playerId_source_sourceId_key" ON "RewardLedger"("playerId", "source", "sourceId");

-- CreateIndex
CREATE UNIQUE INDEX "ScoreEntry_seed_key" ON "ScoreEntry"("seed");

-- CreateIndex
CREATE INDEX "ScoreEntry_gameId_createdAt_idx" ON "ScoreEntry"("gameId", "createdAt");

-- CreateIndex
CREATE INDEX "ScoreEntry_playerId_gameId_idx" ON "ScoreEntry"("playerId", "gameId");

-- AddForeignKey
ALTER TABLE "RewardLedger" ADD CONSTRAINT "RewardLedger_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScoreEntry" ADD CONSTRAINT "ScoreEntry_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE CASCADE ON UPDATE CASCADE;
