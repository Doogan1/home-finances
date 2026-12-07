-- Autopay or manual bills: every existing bill starts as manual, so nothing
-- due is missed until the person marks the ones the bank pays by itself.
-- Additive.

-- CreateEnum
CREATE TYPE "PayMode" AS ENUM ('AUTOPAY', 'MANUAL');

-- AlterTable
ALTER TABLE "Rule" ADD COLUMN "payMode" "PayMode" NOT NULL DEFAULT 'MANUAL';
