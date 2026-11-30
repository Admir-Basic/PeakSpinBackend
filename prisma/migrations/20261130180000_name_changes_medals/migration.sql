-- Promjena nadimka: jedna besplatna, dalje kupovina u prodavnici; izabrana medalja za prikaz
ALTER TABLE "Player" ADD COLUMN "nameChanges" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Player" ADD COLUMN "featuredMedal" TEXT;
