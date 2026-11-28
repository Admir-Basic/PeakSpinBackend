-- AlterTable
ALTER TABLE "Player" ADD COLUMN     "appVersion" TEXT,
ADD COLUMN     "platform" TEXT;

-- CreateTable
CREATE TABLE "PlayerDay" (
    "playerId" UUID NOT NULL,
    "day" TEXT NOT NULL,
    "platform" TEXT,
    "opens" INTEGER NOT NULL DEFAULT 0,
    "firstAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlayerDay_pkey" PRIMARY KEY ("playerId","day")
);

-- CreateTable
CREATE TABLE "GamePlay" (
    "id" UUID NOT NULL,
    "playerId" UUID NOT NULL,
    "game" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "won" BOOLEAN,
    "score" INTEGER NOT NULL,
    "ref" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GamePlay_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WebDay" (
    "day" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "views" INTEGER NOT NULL DEFAULT 0,
    "visitors" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "WebDay_pkey" PRIMARY KEY ("day","path")
);

-- CreateTable
CREATE TABLE "WebReferrer" (
    "day" TEXT NOT NULL,
    "host" TEXT NOT NULL,
    "views" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "WebReferrer_pkey" PRIMARY KEY ("day","host")
);

-- CreateTable
CREATE TABLE "WebVisitor" (
    "day" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "paths" TEXT[],

    CONSTRAINT "WebVisitor_pkey" PRIMARY KEY ("day","hash")
);

-- CreateIndex
CREATE INDEX "PlayerDay_day_idx" ON "PlayerDay"("day");

-- CreateIndex
CREATE INDEX "GamePlay_at_idx" ON "GamePlay"("at");

-- CreateIndex
CREATE INDEX "GamePlay_playerId_at_idx" ON "GamePlay"("playerId", "at");

-- CreateIndex
CREATE UNIQUE INDEX "GamePlay_playerId_ref_key" ON "GamePlay"("playerId", "ref");

-- AddForeignKey
ALTER TABLE "PlayerDay" ADD CONSTRAINT "PlayerDay_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GamePlay" ADD CONSTRAINT "GamePlay_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE CASCADE ON UPDATE CASCADE;
