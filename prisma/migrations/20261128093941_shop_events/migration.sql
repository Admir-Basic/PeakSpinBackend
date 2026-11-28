-- CreateTable
CREATE TABLE "ShopEvent" (
    "playerId" UUID NOT NULL,
    "day" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "n" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ShopEvent_pkey" PRIMARY KEY ("playerId","day","key")
);

-- CreateIndex
CREATE INDEX "ShopEvent_day_idx" ON "ShopEvent"("day");

-- AddForeignKey
ALTER TABLE "ShopEvent" ADD CONSTRAINT "ShopEvent_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE CASCADE ON UPDATE CASCADE;
