import { randomBytes } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, type ItemStatus } from "@/generated/prisma/client";
import { primaryOf } from "@/features/spending/categories";
import { createHouseholdWithOwner } from "./lib/users.mjs";

/**
 * Creates and removes a throwaway household + user for the browser (Playwright)
 * tests, which run against the live development app. Everything it makes is
 * labelled so it can be told apart from real data, and `delete` refuses to
 * touch anything without that label.
 *
 *   tsx scripts/e2e-user.mts create   -> prints {"email","password","householdId"} as JSON
 *   tsx scripts/e2e-user.mts delete <email>
 *   tsx scripts/e2e-user.mts reset-throttle
 *   tsx scripts/e2e-user.mts seed-bank <email>   -> synthetic connections with fake accounts
 *   tsx scripts/e2e-user.mts seed-payments <email> <today>   -> an attached account with payments to match;
 *                                                               prints {"accountId"} as JSON
 *   tsx scripts/e2e-user.mts seed-statement <email> <today> -> a card with a bank attached and a posted
 *                                                               statement; prints {"cardId","spendId"} as JSON
 *   tsx scripts/e2e-user.mts seed-spending <email> <YYYY-MM> -> two cards, a checking account and a private one,
 *                                                               with categorized transactions that month and the
 *                                                               month before; prints {"blueId","greenId","checkingId"}
 *
 * The password is random per run and exists only in the test process.
 */

const EMAIL_PATTERN = /^e2e\.[a-f0-9]{12}@example\.test$/;
const HOUSEHOLD_PREFIX = "E2E test household ";
// Planted in the fake stored token so tests can prove it never reaches a browser.
const SENTINEL_CIPHERTEXT = "v1.e2e.E2E-SENTINEL-CIPHERTEXT.not-a-real-token.x";

type SeedAccount = {
  id: string;
  name: string;
  mask: string;
  type: string;
  subtype: string;
  current: string;
  available: string | null;
  limit: string | null;
  ageHours: number;
};

// Three states a connection can be in. None of them can reach Plaid: the fake
// token is not decryptable, and tests never click anything that would call out.
const SEEDED_CONNECTIONS: {
  key: string;
  institutionName: string;
  status: ItemStatus;
  hasToken: boolean;
  accounts: SeedAccount[];
}[] = [
  {
    key: "main",
    institutionName: "First Platypus Bank (E2E)",
    status: "ACTIVE",
    hasToken: true,
    accounts: [
      { id: "checking", name: "E2E Checking", mask: "0000", type: "depository", subtype: "checking", current: "110", available: "100", limit: null, ageHours: 0 },
      { id: "card", name: "E2E Credit Card", mask: "3333", type: "credit", subtype: "credit card", current: "410", available: null, limit: "2000", ageHours: 72 },
      { id: "savings", name: "E2E Savings", mask: "1111", type: "depository", subtype: "savings", current: "1234.5", available: null, limit: null, ageHours: 0 },
    ],
  },
  {
    key: "reauth",
    institutionName: "E2E Needs Sign-in Bank",
    status: "LOGIN_REQUIRED",
    hasToken: true,
    accounts: [
      { id: "reauth", name: "E2E Reauth Account", mask: "4444", type: "depository", subtype: "checking", current: "50", available: "50", limit: null, ageHours: 5 },
    ],
  },
  {
    key: "closed",
    institutionName: "E2E Closed Bank",
    status: "DISCONNECTED",
    hasToken: false,
    accounts: [
      { id: "closed", name: "E2E Closed Account", mask: "5555", type: "depository", subtype: "checking", current: "75.25", available: "75.25", limit: null, ageHours: 48 },
    ],
  },
];

async function main() {
  const [command, argument, extra] = process.argv.slice(2);
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is not set");
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl, max: 1 }) });

  try {
    if (command === "create") {
      const id = randomBytes(6).toString("hex");
      const email = `e2e.${id}@example.test`;
      const password = randomBytes(18).toString("base64url");
      const { householdId } = await createHouseholdWithOwner(db, {
        householdName: `${HOUSEHOLD_PREFIX}${id}`,
        name: "E2E Tester",
        email,
        password,
      });
      console.log(JSON.stringify({ email, password, householdId }));
    } else if (command === "reset-throttle") {
      // Sign-in attempts share one counter, so a test run that exercises the
      // limit would otherwise leave the real user locked out for a minute.
      await db.rateLimit.deleteMany();
    } else if (command === "seed-bank" && argument && EMAIL_PATTERN.test(argument)) {
      const user = await db.user.findUniqueOrThrow({
        where: { email: argument },
        include: { memberships: { include: { household: true } } },
      });
      const household = user.memberships.map((m) => m.household).find((h) => h.name.startsWith(HOUSEHOLD_PREFIX));
      if (!household) throw new Error("Refusing to seed a household that is not an E2E household");

      const now = Date.now();
      for (const connection of SEEDED_CONNECTIONS) {
        const item = await db.plaidItem.create({
          data: {
            householdId: household.id,
            environment: "SANDBOX",
            plaidItemId: `item_e2e_${connection.key}_${randomBytes(4).toString("hex")}`,
            accessTokenCiphertext: connection.hasToken ? SENTINEL_CIPHERTEXT : null,
            institutionName: connection.institutionName,
            status: connection.status,
            lastErrorCode: connection.status === "LOGIN_REQUIRED" ? "ITEM_LOGIN_REQUIRED" : null,
          },
        });
        const accountIds = new Map<string, string>();
        for (const a of connection.accounts) {
          const account = await db.account.create({
            data: {
              householdId: household.id,
              plaidItemId: item.id,
              externalAccountId: `acct_e2e_${a.id}`,
              name: a.name,
              mask: a.mask,
              type: a.type,
              subtype: a.subtype,
              currency: "USD",
              active: connection.status !== "DISCONNECTED",
              unavailableSince: connection.status === "DISCONNECTED" ? new Date(now - 24 * 3_600_000) : null,
            },
          });
          await db.balanceSnapshot.create({
            data: {
              accountId: account.id,
              observedAt: new Date(now - a.ageHours * 3_600_000),
              current: a.current,
              available: a.available,
              limit: a.limit,
              currency: "USD",
              source: "ACCOUNTS_GET",
            },
          });
          accountIds.set(a.id, account.id);
        }

        if (connection.key === "main") {
          // A little transaction history and a finished sync run, so the
          // Transactions page has something real to show without calling Plaid.
          const day = (daysAgo: number) => new Date(Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate() - daysAgo));
          const rows = [
            { id: "coffee", account: "checking", amount: "4.50", daysAgo: 1, name: "E2E Coffee Shop", pending: true, removed: false },
            { id: "grocery", account: "checking", amount: "82.17", daysAgo: 2, name: "E2E Grocery Store", pending: false, removed: false },
            { id: "payroll", account: "checking", amount: "-2500.00", daysAgo: 3, name: "E2E Payroll Deposit", pending: false, removed: false },
            { id: "refund", account: "card", amount: "-15.00", daysAgo: 4, name: "E2E Store Refund", pending: false, removed: false },
            // Plaid removed this one (or a posted version replaced it): it must never be shown.
            { id: "removed", account: "checking", amount: "99.99", daysAgo: 5, name: "E2E Removed Charge", pending: false, removed: true },
          ];
          for (const r of rows) {
            await db.transaction.create({
              data: {
                accountId: accountIds.get(r.account)!,
                plaidItemId: item.id,
                providerTransactionId: `txn_e2e_${r.id}`,
                amount: r.amount,
                currency: "USD",
                date: day(r.daysAgo),
                pending: r.pending,
                description: r.name,
                merchantName: r.name,
                removedAt: r.removed ? new Date(now) : null,
              },
            });
          }
          const finished = new Date(now - 2 * 3_600_000);
          await db.syncRun.create({
            data: {
              plaidItemId: item.id,
              status: "SUCCEEDED",
              startedAt: finished,
              finishedAt: finished,
              addedCount: 4,
              providerStatus: "HISTORICAL_UPDATE_COMPLETE",
              pageCount: 1,
            },
          });
          await db.plaidItem.update({ where: { id: item.id }, data: { lastSuccessfulSyncAt: finished } });
        }
      }
    } else if (command === "seed-payments" && argument && EMAIL_PATTERN.test(argument) && extra && /^\d{4}-\d{2}-\d{2}$/.test(extra)) {
      const user = await db.user.findUniqueOrThrow({
        where: { email: argument },
        include: { memberships: { include: { household: true } } },
      });
      const household = user.memberships.map((m) => m.household).find((h) => h.name.startsWith(HOUSEHOLD_PREFIX));
      if (!household) throw new Error("Refusing to seed a household that is not an E2E household");

      // One of the person's own accounts with a bank attached, and a lawn
      // service paid from it about weekly. Dates count back from the test's today.
      const item = await db.plaidItem.create({
        data: {
          householdId: household.id,
          environment: "SANDBOX",
          plaidItemId: `item_e2e_payments_${randomBytes(4).toString("hex")}`,
          accessTokenCiphertext: SENTINEL_CIPHERTEXT,
          institutionName: "E2E Payments Bank",
          status: "ACTIVE",
        },
      });
      const account = await db.account.create({
        data: {
          householdId: household.id,
          plaidItemId: item.id,
          externalAccountId: "acct_e2e_bills",
          attachedAt: new Date(),
          name: "E2E Bills Checking",
          mask: "7777",
          type: "depository",
          subtype: "checking",
          currency: "USD",
        },
      });
      await db.balanceSnapshot.create({
        data: { accountId: account.id, observedAt: new Date(), current: "3000", available: "3000", currency: "USD", source: "ACCOUNTS_GET" },
      });
      const day = (daysAgo: number) => new Date(Date.parse(`${extra}T00:00:00Z`) - daysAgo * 86_400_000);
      const rows = [
        { id: "lawn1", amount: "64.00", daysAgo: 35 },
        { id: "lawn2", amount: "66.00", daysAgo: 20 },
        { id: "lawn3", amount: "62.50", daysAgo: 13 },
        { id: "lawn4", amount: "58.00", daysAgo: 7 },
      ];
      for (const r of rows) {
        await db.transaction.create({
          data: {
            accountId: account.id,
            plaidItemId: item.id,
            providerTransactionId: `txn_e2e_${r.id}`,
            amount: r.amount,
            currency: "USD",
            date: day(r.daysAgo),
            description: `GREENTHUMB LAWN ${r.id.toUpperCase()}`,
            merchantName: "E2E Greenthumb Lawn",
          },
        });
      }
      console.log(JSON.stringify({ accountId: account.id }));
    } else if (command === "seed-statement" && argument && EMAIL_PATTERN.test(argument) && extra && /^\d{4}-\d{2}-\d{2}$/.test(extra)) {
      const user = await db.user.findUniqueOrThrow({
        where: { email: argument },
        include: { memberships: { include: { household: true } } },
      });
      const household = user.memberships.map((m) => m.household).find((h) => h.name.startsWith(HOUSEHOLD_PREFIX));
      if (!household) throw new Error("Refusing to seed a household that is not an E2E household");

      // A card with a bank attached whose statement posted five days ago (due in
      // twenty), as if card statements were on; and a hand-entered checking
      // account to pay it from. Every figure is made up.
      const item = await db.plaidItem.create({
        data: {
          householdId: household.id,
          environment: "SANDBOX",
          plaidItemId: `item_e2e_statement_${randomBytes(4).toString("hex")}`,
          accessTokenCiphertext: SENTINEL_CIPHERTEXT,
          institutionName: "E2E Card Bank",
          status: "ACTIVE",
          statementsWanted: true,
          statementsCheckedAt: new Date(),
        },
      });
      const card = await db.account.create({
        data: {
          householdId: household.id,
          plaidItemId: item.id,
          externalAccountId: "acct_e2e_card",
          attachedAt: new Date(),
          name: "E2E Test Card",
          mask: "3333",
          type: "credit",
          subtype: "credit card",
          currency: "USD",
          includeInForecast: false,
        },
      });
      const spend = await db.account.create({
        data: { householdId: household.id, name: "E2E Card Bills Checking", type: "depository", subtype: "checking", currency: "USD" },
      });
      const day = (offset: number) => new Date(Date.parse(`${extra}T00:00:00Z`) + offset * 86_400_000);
      await db.balanceSnapshot.create({
        data: { accountId: spend.id, observedAt: new Date(), asOfDate: day(0), current: "5000", currency: "USD", source: "MANUAL" },
      });
      await db.cardStatement.create({
        data: { accountId: card.id, statementDate: day(-5), balance: "412.50", minimum: "35.00", dueDate: day(20), currency: "USD", observedAt: new Date() },
      });
      console.log(JSON.stringify({ cardId: card.id, spendId: spend.id }));
    } else if (command === "seed-spending" && argument && EMAIL_PATTERN.test(argument) && extra && /^\d{4}-(0[1-9]|1[0-2])$/.test(extra)) {
      const user = await db.user.findUniqueOrThrow({
        where: { email: argument },
        include: { memberships: { include: { household: true } } },
      });
      const household = user.memberships.map((m) => m.household).find((h) => h.name.startsWith(HOUSEHOLD_PREFIX));
      if (!household) throw new Error("Refusing to seed a household that is not an E2E household");

      // Two cards and a checking account at one bank, plus a private account,
      // with a month of categorized spending (and some of the month before).
      // Card payments, a transfer and a paycheck are there to be left out.
      // Every name and figure is made up.
      const item = await db.plaidItem.create({
        data: {
          householdId: household.id,
          environment: "SANDBOX",
          plaidItemId: `item_e2e_spending_${randomBytes(4).toString("hex")}`,
          accessTokenCiphertext: SENTINEL_CIPHERTEXT,
          institutionName: "E2E Spending Bank",
          status: "ACTIVE",
        },
      });
      const account = (externalAccountId: string, name: string, mask: string, type: string, subtype: string, transactionsPrivate = false) =>
        db.account.create({
          data: { householdId: household.id, plaidItemId: item.id, externalAccountId, name, mask, type, subtype, currency: "USD", transactionsPrivate },
        });
      const blue = await account("acct_e2e_blue", "E2E Blue Card", "1212", "credit", "credit card");
      const green = await account("acct_e2e_green", "E2E Green Card", "3434", "credit", "credit card");
      const checking = await account("acct_e2e_spend_checking", "E2E Spend Checking", "5656", "depository", "checking");
      await account("acct_e2e_private", "E2E Private Checking", "7878", "depository", "checking", true);

      const [year, month] = extra.split("-").map(Number);
      const previous = month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, "0")}`;
      const rows: [string, string, number, string, string, string][] = [
        [blue.id, extra, 3, "120.00", "E2E Corner Market", "FOOD_AND_DRINK_GROCERIES"],
        [green.id, extra, 5, "80.00", "E2E Corner Market", "FOOD_AND_DRINK_GROCERIES"],
        [blue.id, extra, 7, "-20.00", "E2E Corner Market", "FOOD_AND_DRINK_GROCERIES"],
        [green.id, extra, 9, "45.00", "E2E Noodle Bar", "FOOD_AND_DRINK_RESTAURANT"],
        [blue.id, extra, 12, "200.00", "E2E Big Box", "GENERAL_MERCHANDISE_SUPERSTORES"],
        [checking.id, extra, 14, "300.00", "E2E Blue Card Payment", "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT"],
        [blue.id, extra, 14, "-300.00", "E2E Payment Thank You", "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT"],
        [checking.id, extra, 15, "500.00", "E2E To Savings", "TRANSFER_OUT_SAVINGS"],
        [checking.id, extra, 15, "-2000.00", "E2E Payroll", "INCOME_SALARY"],
        [green.id, extra, 18, "35.00", "E2E Fuel Stop", "FOOD_AND_DRINK_GROCERIES"],
        [checking.id, extra, 20, "1200.00", "E2E Home Loan", "LOAN_PAYMENTS_MORTGAGE_PAYMENT"],
        [blue.id, previous, 10, "150.00", "E2E Corner Market", "FOOD_AND_DRINK_GROCERIES"],
        [green.id, previous, 11, "30.00", "E2E Noodle Bar", "FOOD_AND_DRINK_RESTAURANT"],
      ];
      let serial = 0;
      for (const [accountId, inMonth, day, amount, merchantName, detailed] of rows) {
        await db.transaction.create({
          data: {
            accountId,
            plaidItemId: item.id,
            providerTransactionId: `txn_e2e_spending_${++serial}`,
            amount,
            currency: "USD",
            date: new Date(`${inMonth}-${String(day).padStart(2, "0")}T00:00:00.000Z`),
            description: merchantName.toUpperCase(),
            merchantName,
            categoryPrimary: primaryOf(detailed),
            categoryDetailed: detailed,
            categoryConfidence: "HIGH",
          },
        });
      }
      console.log(JSON.stringify({ blueId: blue.id, greenId: green.id, checkingId: checking.id }));
    } else if (command === "delete" && argument && EMAIL_PATTERN.test(argument)) {
      const user = await db.user.findUnique({
        where: { email: argument },
        include: { memberships: { include: { household: true } } },
      });
      if (!user) return;
      const households = user.memberships
        .map((m) => m.household)
        .filter((h) => h.name.startsWith(HOUSEHOLD_PREFIX));
      const householdIds = households.map((h) => h.id);
      // Deleting the user cascades to sessions, credentials and memberships.
      await db.user.delete({ where: { id: user.id } });
      // A household cannot be deleted while it still has connections or link
      // attempts (by design), so remove those first; accounts, balances and
      // transactions go with their connection.
      await db.linkAttempt.deleteMany({ where: { householdId: { in: householdIds } } });
      // Rules (and, through them, their versions and allocations) point at
      // accounts, so they go first.
      await db.occurrenceOverride.deleteMany({ where: { householdId: { in: householdIds } } });
      await db.rule.deleteMany({ where: { householdId: { in: householdIds } } });
      // Hand-entered accounts belong to the household, not to a connection.
      await db.account.deleteMany({ where: { householdId: { in: householdIds } } });
      await db.plaidItem.deleteMany({ where: { householdId: { in: householdIds } } });
      await db.household.deleteMany({ where: { id: { in: householdIds } } });
    } else {
      throw new Error("Usage: e2e-user.mts create | reset-throttle | seed-bank | seed-payments | seed-statement | seed-spending | delete <e2e.xxxxxxxxxxxx@example.test>");
    }
  } finally {
    await db.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "e2e-user failed");
  process.exitCode = 1;
});
