-- Card statements: a credit card's posted statement (Plaid Liabilities), which
-- connections ask for them, and which figure a card-payment bill pays. Purely
-- additive.

-- CreateEnum
CREATE TYPE "StatementAmount" AS ENUM ('BALANCE', 'MINIMUM');

-- AlterTable
ALTER TABLE "Rule" ADD COLUMN     "statementAmount" "StatementAmount" NOT NULL DEFAULT 'BALANCE';

-- AlterTable
ALTER TABLE "PlaidItem" ADD COLUMN     "statementsCheckedAt" TIMESTAMP(3),
ADD COLUMN     "statementsErrorCode" TEXT,
ADD COLUMN     "statementsWanted" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "LinkAttempt" ADD COLUMN     "requestStatements" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "CardStatement" (
    "id" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "statementDate" DATE NOT NULL,
    "balance" DECIMAL(19,4) NOT NULL,
    "minimum" DECIMAL(19,4),
    "dueDate" DATE,
    "currency" TEXT NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CardStatement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CardStatement_accountId_statementDate_key" ON "CardStatement"("accountId", "statementDate");

-- AddForeignKey
ALTER TABLE "CardStatement" ADD CONSTRAINT "CardStatement_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
