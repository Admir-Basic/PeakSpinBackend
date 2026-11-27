-- AlterTable
ALTER TABLE "Player" ADD COLUMN     "leagueTier" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "StatCounter" (
    "playerId" UUID NOT NULL,
    "periodKey" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "StatCounter_pkey" PRIMARY KEY ("playerId","periodKey","key")
);

-- CreateTable
CREATE TABLE "LeagueMember" (
    "week" TEXT NOT NULL,
    "playerId" UUID NOT NULL,
    "tier" INTEGER NOT NULL,
    "bucket" INTEGER NOT NULL,
    "points" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "LeagueMember_pkey" PRIMARY KEY ("week","playerId")
);

-- CreateTable
CREATE TABLE "LeagueWeek" (
    "week" TEXT NOT NULL,
    "settledAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LeagueWeek_pkey" PRIMARY KEY ("week")
);

-- CreateTable
CREATE TABLE "Tournament" (
    "id" TEXT NOT NULL,
    "name" JSONB NOT NULL,
    "gameId" TEXT NOT NULL,
    "ruleSetId" TEXT NOT NULL,
    "rulesVersion" INTEGER NOT NULL,
    "seeds" JSONB NOT NULL,
    "attempts" INTEGER NOT NULL,
    "prizes" JSONB NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "settledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Tournament_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TournamentEntry" (
    "tournamentId" TEXT NOT NULL,
    "playerId" UUID NOT NULL,
    "attempt" INTEGER NOT NULL,
    "score" INTEGER,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TournamentEntry_pkey" PRIMARY KEY ("tournamentId","playerId","attempt")
);

-- CreateIndex
CREATE INDEX "StatCounter_periodKey_key_idx" ON "StatCounter"("periodKey", "key");

-- CreateIndex
CREATE INDEX "LeagueMember_week_tier_bucket_idx" ON "LeagueMember"("week", "tier", "bucket");

-- CreateIndex
CREATE INDEX "TournamentEntry_tournamentId_score_idx" ON "TournamentEntry"("tournamentId", "score");

-- AddForeignKey
ALTER TABLE "StatCounter" ADD CONSTRAINT "StatCounter_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeagueMember" ADD CONSTRAINT "LeagueMember_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentEntry" ADD CONSTRAINT "TournamentEntry_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentEntry" ADD CONSTRAINT "TournamentEntry_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE CASCADE ON UPDATE CASCADE;
