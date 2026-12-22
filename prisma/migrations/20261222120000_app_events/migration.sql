-- CreateTable
CREATE TABLE "AppEvent" (
    "id" BIGSERIAL NOT NULL,
    "playerId" UUID NOT NULL,
    "sid" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "name" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "ctx" TEXT NOT NULL DEFAULT '',
    "platform" TEXT,
    "version" TEXT NOT NULL DEFAULT '',
    "data" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "AppEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventDay" (
    "playerId" UUID NOT NULL,
    "day" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "ctx" TEXT NOT NULL DEFAULT '',
    "version" TEXT NOT NULL DEFAULT '',
    "platform" TEXT,
    "n" INTEGER NOT NULL DEFAULT 0,
    "ms" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "EventDay_pkey" PRIMARY KEY ("playerId","day","name","key","ctx","version")
);

-- CreateIndex
CREATE INDEX "AppEvent_playerId_at_idx" ON "AppEvent"("playerId", "at");

-- CreateIndex
CREATE INDEX "AppEvent_at_idx" ON "AppEvent"("at");

-- CreateIndex
CREATE UNIQUE INDEX "AppEvent_playerId_sid_seq_key" ON "AppEvent"("playerId", "sid", "seq");

-- CreateIndex
CREATE INDEX "EventDay_name_day_idx" ON "EventDay"("name", "day");

-- AddForeignKey
ALTER TABLE "AppEvent" ADD CONSTRAINT "AppEvent_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventDay" ADD CONSTRAINT "EventDay_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE CASCADE ON UPDATE CASCADE;
