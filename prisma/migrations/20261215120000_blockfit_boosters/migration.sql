-- PLAN A17 faza 5 (Slagalica): 🔨 čekić i 🔄 nova tri u novčaniku; postojeći igrači dobiju po 2 (kao boostersStart)
ALTER TABLE "Player" ADD COLUMN "boostHammer" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Player" ADD COLUMN "boostShuffle" INTEGER NOT NULL DEFAULT 0;
UPDATE "Player" SET "boostHammer" = 2, "boostShuffle" = 2;
