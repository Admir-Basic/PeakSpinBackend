-- CreateTable
CREATE TABLE "SeasonSettlement" (
    "id" TEXT NOT NULL,
    "settledAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SeasonSettlement_pkey" PRIMARY KEY ("id")
);
