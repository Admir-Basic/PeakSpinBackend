-- CreateTable
CREATE TABLE "CampaignProgress" (
    "playerId" UUID NOT NULL,
    "layoutId" TEXT NOT NULL,
    "layoutVersion" INTEGER NOT NULL,
    "bestScore" INTEGER NOT NULL,
    "stars" INTEGER NOT NULL,
    "cleared" BOOLEAN NOT NULL,
    "ruleSetId" TEXT NOT NULL,
    "rulesVersion" INTEGER NOT NULL,
    "seed" TEXT NOT NULL,
    "replay" JSONB NOT NULL,
    "suspicious" BOOLEAN NOT NULL DEFAULT false,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CampaignProgress_pkey" PRIMARY KEY ("playerId","layoutId")
);

-- AddForeignKey
ALTER TABLE "CampaignProgress" ADD CONSTRAINT "CampaignProgress_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE CASCADE ON UPDATE CASCADE;
