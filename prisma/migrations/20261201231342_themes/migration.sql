-- AlterTable
ALTER TABLE "Player" ADD COLUMN     "theme" TEXT NOT NULL DEFAULT 'classic',
ADD COLUMN     "themes" TEXT[] DEFAULT ARRAY[]::TEXT[];
