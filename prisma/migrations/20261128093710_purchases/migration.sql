-- AlterTable
ALTER TABLE "PlayerDay" ADD COLUMN     "interstitials" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "Purchase" (
    "transactionId" TEXT NOT NULL,
    "playerId" UUID NOT NULL,
    "productId" TEXT NOT NULL,
    "productKey" TEXT NOT NULL,
    "store" TEXT NOT NULL,
    "sandbox" BOOLEAN NOT NULL DEFAULT false,
    "priceUsd" DOUBLE PRECISION,
    "price" DOUBLE PRECISION,
    "currency" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "refundedAt" TIMESTAMP(3),

    CONSTRAINT "Purchase_pkey" PRIMARY KEY ("transactionId")
);

-- CreateIndex
CREATE INDEX "Purchase_at_idx" ON "Purchase"("at");

-- CreateIndex
CREATE INDEX "Purchase_playerId_at_idx" ON "Purchase"("playerId", "at");

-- AddForeignKey
ALTER TABLE "Purchase" ADD CONSTRAINT "Purchase_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE CASCADE ON UPDATE CASCADE;
