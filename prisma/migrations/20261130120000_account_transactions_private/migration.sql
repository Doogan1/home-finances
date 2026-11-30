-- An account from a connected bank can keep its transactions private: sync
-- drops them and only balances are kept. Purely additive.

-- AlterTable
ALTER TABLE "Account" ADD COLUMN "transactionsPrivate" BOOLEAN NOT NULL DEFAULT false;

-- Only an account with a Plaid link has transactions to keep private. Deleting
-- a connection's history clears the link and this flag in one update.
ALTER TABLE "Account" ADD CONSTRAINT "Account_private_is_linked"
  CHECK ("transactionsPrivate" = false OR "plaidItemId" IS NOT NULL);
