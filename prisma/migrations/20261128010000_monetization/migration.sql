-- PLAN A9: neograničena energija i "Bez reklama"
ALTER TABLE "Player" ADD COLUMN "energyUnlimitedUntil" TIMESTAMP(3),
ADD COLUMN "noAds" BOOLEAN NOT NULL DEFAULT false;
