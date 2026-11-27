-- PLAN A8: kampanje za sve igre. Samo dodavanje: postojeći napredak ostaje.

-- CreateTable
CREATE TABLE "Campaign" (
    "id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "game" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedAt" TIMESTAMP(3),

    CONSTRAINT "Campaign_pkey" PRIMARY KEY ("id","version")
);

-- CreateIndex
CREATE INDEX "Campaign_game_status_idx" ON "Campaign"("game", "status");

-- AlterTable: napredak po igri (Mahjong nivoi dobiju 'mahjong' po rasporedu)
ALTER TABLE "CampaignProgress" ADD COLUMN "game" TEXT NOT NULL DEFAULT 'peaks';
UPDATE "CampaignProgress" cp SET "game" = 'mahjong' FROM "Layout" l WHERE l."id" = cp."layoutId" AND l."data"->>'variant' = 'mahjong';
ALTER TABLE "CampaignProgress" DROP CONSTRAINT "CampaignProgress_pkey";
ALTER TABLE "CampaignProgress" ADD CONSTRAINT "CampaignProgress_pkey" PRIMARY KEY ("playerId", "game", "layoutId");
