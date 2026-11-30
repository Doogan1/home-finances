import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import type { Account, PlaidItem, PrismaClient } from "@/generated/prisma/client";
import { attachBankAccount } from "@/features/accounts/attach";
import { AccountInputError, createManualAccount, setHouseholdTimeZone } from "@/features/accounts/manual";
import { countSavedTransactions, setTransactionsPrivate } from "@/features/accounts/privacy";
import { loadForecastInput } from "@/features/forecast/queries";
import { refreshItemAccounts } from "@/features/plaid/accounts";
import { deleteConnectionHistory, disconnectConnection } from "@/features/plaid/lifecycle";
import { syncItem } from "@/features/plaid/sync";
import { createRuleInput } from "@/features/rules/input";
import { createRule } from "@/features/rules/service";
import { account, accountsGetResponse, createFakePlaidApi, syncPage, txn } from "./helpers/fake-plaid";
import { makeDeps, seedConnection, seedPerson } from "./helpers/plaid-fixtures";
import { createTestClient, truncateAll } from "./helpers/test-db";

// Keeping a bank account's transactions private (balance only), against the
// throwaway database with a fake Plaid SDK. Every value is synthetic.

const { ownerUrl, appUrl } = inject("testDatabase");
const NY = "America/New_York";
const NOW = new Date("2026-11-20T17:00:00Z");
const CHECKING = "item_synthetic_1_checking";
const SAVINGS = "item_synthetic_1_savings";

let owner: PrismaClient;
let app: PrismaClient;
let api: ReturnType<typeof createFakePlaidApi>;
let householdId: string;
let item: PlaidItem;
let checking: Account;
let savings: Account;

beforeAll(() => {
  owner = createTestClient(ownerUrl);
  app = createTestClient(appUrl);
});
afterAll(async () => {
  await owner.$disconnect();
  await app.$disconnect();
});
beforeEach(async () => {
  await truncateAll(owner);
  api = createFakePlaidApi();
  ({ householdId } = await seedPerson(owner, "owner@example.test"));
  await setHouseholdTimeZone(app, householdId, NY);
  item = await seedConnection(owner, householdId);
  checking = await owner.account.findFirstOrThrow({ where: { plaidItemId: item.id, externalAccountId: CHECKING } });
  savings = await owner.account.findFirstOrThrow({ where: { plaidItemId: item.id, externalAccountId: SAVINGS } });
});

const deps = () => makeDeps(app, api, { now: () => NOW });
const setPrivate = (accountId: string, value: boolean, home: string = householdId) =>
  setTransactionsPrivate(app, home, accountId, value, { environment: "SANDBOX" });
const bothAccountsPage = (cursor: string) =>
  syncPage({
    added: [
      txn({ transaction_id: "txn_synthetic_checking", account_id: CHECKING }),
      txn({ transaction_id: "txn_synthetic_savings", account_id: SAVINGS }),
    ],
    next_cursor: cursor,
  });
const savedFor = (accountId: string) => owner.transaction.count({ where: { accountId } });

async function seedMatchedTransaction(accountId: string) {
  const spend = await createManualAccount(app, householdId, { name: "Test Spend", kind: "checking", ownerLabel: null, cushion: null });
  const rule = await createRule(
    app,
    householdId,
    createRuleInput.parse({
      kind: "BILL",
      name: "Synthetic rent",
      amount: "700",
      schedule: { recurrence: "MONTHLY", interval: 1, anchorDate: "2026-12-01", dayOfMonth: 1 },
      allocations: [{ accountId: spend.id, mode: "REMAINDER" }],
    }),
  );
  const transaction = await owner.transaction.create({
    data: {
      accountId,
      plaidItemId: item.id,
      providerTransactionId: "txn_synthetic_matched",
      amount: "700",
      currency: "USD",
      date: new Date("2026-11-01T00:00:00Z"),
      description: "Synthetic rent",
    },
  });
  await owner.payment.create({ data: { householdId, ruleId: rule.id, transactionId: transaction.id, source: "PERSON" } });
  return transaction;
}

describe("sync with a private account", () => {
  it("drops the private account's transactions and keeps the others'", async () => {
    await setPrivate(checking.id, true);
    api.transactionsSync.mockResolvedValueOnce(bothAccountsPage("c1"));

    const summary = await syncItem(deps(), householdId, item.id);

    expect(summary).toMatchObject({ status: "SUCCEEDED", added: 1 });
    expect(await savedFor(checking.id)).toBe(0);
    expect(await savedFor(savings.id)).toBe(1);
    expect(await owner.syncRun.findUniqueOrThrow({ where: { id: summary.runId } })).toMatchObject({ addedCount: 1 });
    expect((await owner.plaidItem.findUniqueOrThrow({ where: { id: item.id } })).syncCursor).toBe("c1");
  });

  it("drops changes to a private account's transactions too", async () => {
    await setPrivate(checking.id, true);
    api.transactionsSync.mockResolvedValueOnce(
      syncPage({ modified: [txn({ transaction_id: "txn_synthetic_checking", account_id: CHECKING })], next_cursor: "c1" }),
    );

    expect(await syncItem(deps(), householdId, item.id)).toMatchObject({ status: "SUCCEEDED", modified: 0 });
    expect(await savedFor(checking.id)).toBe(0);
  });

  it("still records the balance, and the account still feeds the forecast", async () => {
    await setPrivate(checking.id, true);
    api.accountsGet.mockResolvedValueOnce({
      data: accountsGetResponse([
        account({ account_id: CHECKING, balances: { available: 1234.5, current: 1234.5, limit: null, iso_currency_code: "USD", unofficial_currency_code: null } }),
        account({ account_id: SAVINGS, subtype: "savings" }),
      ]),
    });

    await refreshItemAccounts(deps(), householdId, item.id);

    const latest = await owner.balanceSnapshot.findFirstOrThrow({ where: { accountId: checking.id }, orderBy: { observedAt: "desc" } });
    expect(latest.current?.toFixed(2)).toBe("1234.50");
    const input = await loadForecastInput(app, householdId, { environment: "SANDBOX", timeZone: NY, today: "2026-11-20" });
    expect(input.accounts.some((a) => a.id === checking.id)).toBe(true);
  });
});

describe("turning privacy on", () => {
  it("deletes the saved transactions with their matched payments, and leaves other accounts alone", async () => {
    const matched = await seedMatchedTransaction(checking.id);
    await owner.transaction.create({
      data: { accountId: savings.id, plaidItemId: item.id, providerTransactionId: "txn_synthetic_other", amount: "5", currency: "USD", date: new Date("2026-11-02T00:00:00Z"), description: "Other" },
    });
    expect((await countSavedTransactions(app, householdId, { environment: "SANDBOX" })).get(checking.id)).toEqual({ transactions: 1, payments: 1 });

    expect(await setPrivate(checking.id, true)).toEqual({ transactionsPrivate: true, deletedTransactions: 1, deletedPayments: 1 });

    expect(await owner.transaction.findUnique({ where: { id: matched.id } })).toBeNull();
    expect(await owner.payment.count()).toBe(0);
    expect(await savedFor(savings.id)).toBe(1);
    expect(await owner.balanceSnapshot.count({ where: { accountId: checking.id } })).toBe(1);
    expect((await owner.account.findUniqueOrThrow({ where: { id: checking.id } })).transactionsPrivate).toBe(true);
  });

  it("does nothing when the account is already private", async () => {
    await setPrivate(checking.id, true);
    const before = await owner.plaidItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(await setPrivate(checking.id, true)).toEqual({ transactionsPrivate: true, deletedTransactions: 0, deletedPayments: 0 });
    expect((await owner.plaidItem.findUniqueOrThrow({ where: { id: item.id } })).syncCursorVersion).toBe(before.syncCursorVersion);
  });

  it("makes a sync that started before the switch save nothing for that account", async () => {
    // The sync reads its page first; privacy is switched on while it is "on the network".
    api.transactionsSync.mockImplementationOnce(async () => {
      await setPrivate(checking.id, true);
      return bothAccountsPage("c1");
    });

    expect(await syncItem(deps(), householdId, item.id)).toMatchObject({ status: "SUCCEEDED", added: 1 });
    expect(await savedFor(checking.id)).toBe(0);
    expect(await savedFor(savings.id)).toBe(1);
  });
});

describe("turning privacy off", () => {
  it("resets the connection's cursor, so the next sync brings the history back", async () => {
    await owner.plaidItem.update({ where: { id: item.id }, data: { syncCursor: "c-old", syncCursorVersion: 4 } });
    await setPrivate(checking.id, true);

    expect(await setPrivate(checking.id, false)).toEqual({ transactionsPrivate: false, deletedTransactions: 0, deletedPayments: 0 });
    expect(await owner.plaidItem.findUniqueOrThrow({ where: { id: item.id } })).toMatchObject({ syncCursor: null, syncCursorVersion: 5 });

    api.transactionsSync.mockResolvedValueOnce(bothAccountsPage("c-new"));
    await syncItem(deps(), householdId, item.id);
    expect(api.transactionsSync).toHaveBeenLastCalledWith(expect.not.objectContaining({ cursor: "c-old" }));
    expect(await savedFor(checking.id)).toBe(1);
    expect(await savedFor(savings.id)).toBe(1);
  });

  it("makes a sync already reading from the old cursor fail rather than save", async () => {
    await owner.plaidItem.update({ where: { id: item.id }, data: { syncCursor: "c-old" } });
    await setPrivate(checking.id, true);
    api.transactionsSync.mockImplementationOnce(async () => {
      await setPrivate(checking.id, false);
      return bothAccountsPage("c1");
    });

    expect(await syncItem(deps(), householdId, item.id)).toMatchObject({ status: "FAILED", errorCode: "cursor_conflict" });
    expect(await owner.transaction.count()).toBe(0);
    expect((await owner.plaidItem.findUniqueOrThrow({ where: { id: item.id } })).syncCursor).toBeNull();
  });
});

describe("refusals and the account's other lives", () => {
  it("refuses an account entered by hand, another household's, and another environment's", async () => {
    const manual = await createManualAccount(app, householdId, { name: "By hand", kind: "checking", ownerLabel: null, cushion: null });
    const other = await seedPerson(owner, "other@example.test");
    const theirItem = await seedConnection(owner, other.householdId, { plaidItemId: "item_theirs" });
    const theirs = await owner.account.findFirstOrThrow({ where: { plaidItemId: theirItem.id } });
    const live = await owner.plaidItem.create({ data: { householdId, environment: "PRODUCTION", plaidItemId: "item_live", status: "ACTIVE" } });
    const liveBank = await owner.account.create({
      data: { householdId, plaidItemId: live.id, externalAccountId: "acct_live", name: "Live", type: "depository", currency: "USD" },
    });

    await expect(setPrivate(manual.id, true)).rejects.toEqual(new AccountInputError("not_plaid"));
    await expect(setPrivate(theirs.id, true)).rejects.toEqual(new AccountInputError("account_not_found"));
    await expect(setPrivate(liveBank.id, true)).rejects.toEqual(new AccountInputError("account_not_found"));
    expect(await owner.account.count({ where: { transactionsPrivate: true } })).toBe(0);
  });

  it("stays private when the bank account is attached to a hand-entered one", async () => {
    await setPrivate(checking.id, true);
    const spend = await createManualAccount(app, householdId, { name: "Test Spend", kind: "checking", ownerLabel: null, cushion: null });

    await attachBankAccount(app, householdId, spend.id, { plaidAccountId: checking.id }, { environment: "SANDBOX", now: NOW });

    expect((await owner.account.findUniqueOrThrow({ where: { id: spend.id } })).transactionsPrivate).toBe(true);
  });

  it("is cleared when a connection's saved history is deleted and the account goes back to being entered by hand", async () => {
    const spend = await createManualAccount(app, householdId, { name: "Test Spend", kind: "checking", ownerLabel: null, cushion: null });
    await attachBankAccount(app, householdId, spend.id, { plaidAccountId: checking.id }, { environment: "SANDBOX", now: NOW });
    await setPrivate(spend.id, true);
    api.itemRemove.mockResolvedValueOnce({ data: { request_id: "req" } });
    await disconnectConnection(deps(), householdId, item.id);

    await deleteConnectionHistory(deps(), householdId, item.id);

    expect(await owner.account.findUniqueOrThrow({ where: { id: spend.id } })).toMatchObject({ plaidItemId: null, transactionsPrivate: false });
  });

  it("is refused by the database on an account with no bank link", async () => {
    await expect(
      owner.account.create({ data: { householdId, name: "Broken", type: "depository", currency: "USD", transactionsPrivate: true } }),
    ).rejects.toThrow();
  });
});
