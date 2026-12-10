-- AlterTable
ALTER TABLE "Player" ADD COLUMN     "country" TEXT;

-- AlterTable
ALTER TABLE "PlayerDay" ADD COLUMN     "country" TEXT;

-- AlterTable
ALTER TABLE "Purchase" ADD COLUMN     "country" TEXT;

-- CreateTable
CREATE TABLE "AdRevenueDay" (
    "playerId" UUID NOT NULL,
    "day" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "micros" BIGINT NOT NULL DEFAULT 0,
    "impressions" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "AdRevenueDay_pkey" PRIMARY KEY ("playerId","day","format","currency")
);

-- CreateTable
CREATE TABLE "AdmobReportDay" (
    "day" TEXT NOT NULL,
    "country" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "earningsMicros" BIGINT NOT NULL DEFAULT 0,
    "impressions" INTEGER NOT NULL DEFAULT 0,
    "requests" INTEGER NOT NULL DEFAULT 0,
    "matched" INTEGER NOT NULL DEFAULT 0,
    "clicks" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdmobReportDay_pkey" PRIMARY KEY ("day","country","format","platform")
);

-- CreateIndex
CREATE INDEX "AdRevenueDay_day_idx" ON "AdRevenueDay"("day");

-- CreateIndex
CREATE INDEX "AdmobReportDay_day_idx" ON "AdmobReportDay"("day");

-- AddForeignKey
ALTER TABLE "AdRevenueDay" ADD CONSTRAINT "AdRevenueDay_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE CASCADE ON UPDATE CASCADE;
