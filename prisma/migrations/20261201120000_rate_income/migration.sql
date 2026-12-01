-- Income at a rate on the balance (savings interest). Purely additive.

-- AlterEnum
ALTER TYPE "EstimateMode" ADD VALUE 'RATE';

-- AlterTable
ALTER TABLE "RuleVersion" ADD COLUMN "ratePercent" DECIMAL(7,4);
ALTER TABLE "RuleVersion" ADD CONSTRAINT "RuleVersion_ratePercent_range" CHECK ("ratePercent" IS NULL OR ("ratePercent" > 0 AND "ratePercent" <= 25));
