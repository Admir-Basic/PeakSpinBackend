-- CreateTable
CREATE TABLE "DailyAttempt" (
    "playerId" UUID NOT NULL,
    "board" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "seed" TEXT NOT NULL,
    "score" INTEGER,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "DailyAttempt_pkey" PRIMARY KEY ("playerId","board","day")
);

-- CreateIndex
CREATE INDEX "DailyAttempt_board_day_score_idx" ON "DailyAttempt"("board", "day", "score");

-- AddForeignKey
ALTER TABLE "DailyAttempt" ADD CONSTRAINT "DailyAttempt_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE CASCADE ON UPDATE CASCADE;
