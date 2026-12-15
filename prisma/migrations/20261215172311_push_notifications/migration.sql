-- AlterTable
ALTER TABLE "Player" ADD COLUMN     "energyFullPushAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "PushToken" (
    "token" TEXT NOT NULL,
    "playerId" UUID NOT NULL,
    "platform" TEXT NOT NULL,
    "lang" TEXT NOT NULL DEFAULT 'bs',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PushToken_pkey" PRIMARY KEY ("token")
);

-- CreateIndex
CREATE INDEX "PushToken_playerId_idx" ON "PushToken"("playerId");

-- AddForeignKey
ALTER TABLE "PushToken" ADD CONSTRAINT "PushToken_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE CASCADE ON UPDATE CASCADE;
