-- Spending by category: keep Plaid's personal finance category on each
-- transaction, the person's own choice beside it, and "always use this for this
-- payee" rules. Additive.

-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN "categoryPrimary" TEXT,
ADD COLUMN "categoryDetailed" TEXT,
ADD COLUMN "categoryConfidence" TEXT,
ADD COLUMN "categoryOverride" TEXT;

-- CreateTable
CREATE TABLE "CategoryRule" (
    "id" UUID NOT NULL,
    "householdId" UUID NOT NULL,
    "payeeKey" TEXT NOT NULL,
    "detailed" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CategoryRule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CategoryRule_householdId_payeeKey_key" ON "CategoryRule"("householdId", "payeeKey");

-- AddForeignKey
ALTER TABLE "CategoryRule" ADD CONSTRAINT "CategoryRule_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill: transactions saved so far have no category. Starting each
-- connection's sync again from the beginning makes the next sync download the
-- whole history again; its upserts fill the new columns and keep every row (and
-- so every matched payment). Bumping the version makes a sync that is reading
-- pages from the old cursor right now fail its commit instead of saving.
UPDATE "PlaidItem" SET "syncCursor" = NULL, "syncCursorVersion" = "syncCursorVersion" + 1;
