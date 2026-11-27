-- PLAN A8.6: pomoć "pokaži potez" je potrošna (novčanik + ledger). Postojeći igrači dobiju početnih 5.
ALTER TABLE "Player" ADD COLUMN "hints" INTEGER NOT NULL DEFAULT 0;
UPDATE "Player" SET "hints" = 5;
ALTER TABLE "RewardLedger" ADD COLUMN "hints" INTEGER NOT NULL DEFAULT 0;
