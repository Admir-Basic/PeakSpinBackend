-- AlterTable
ALTER TABLE "Player" ADD COLUMN     "boostAddTime" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "boostUndo" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "boostWild" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "RewardLedger" ADD COLUMN     "boosters" JSONB;
