import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { syncAllConnections, syncConnection } from "@/features/plaid/sync-all";
import { syncItem } from "@/features/plaid/sync";
import type { SyncDeps } from "@/features/plaid/types";
import { account, accountsGetResponse, createFakePlaidApi, sdkError, syncPage, txn } from "./helpers/fake-plaid";
import { makeDeps, seedConnection, seedPerson } from "./helpers/plaid-fixtures";
import { createTestClient, truncateAll } from "./helpers/test-db";

// One bank's whole refresh (transactions, then balances, then card statements),
// and the scheduled run over every bank, against a throwaway database and a fake
// Plaid SDK. All figures are synthetic.

const { ownerUrl, appUrl } = inject("testDatabase");
const CHECKING = "item_synthetic_1_checking";
const SAVINGS = "item_synthetic_1_savings";
const usd = (current: number) => ({ available: current, current, limit: null, iso_currency_code: "USD", unofficial_currency_code: null });

let owner: PrismaClient;
let app: PrismaClient;
let api: ReturnType<typeof createFakePlaidApi>;
let clock: Date;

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
  api.accountsGet.mockImplementation(async () => ({
    data: accountsGetResponse([
      account({ account_id: CHECKING, balances: usd(42.5) }),
      account({ account_id: SAVINGS, balances: usd(7) }),
    ]),
  }));
  clock = new Date("2026-11-03T12:00:00Z");
});

function deps(): SyncDeps {
  return {
    ...makeDeps(app, api, { now: () => clock }),
    sync: {
      pageSize: 100,
      maxPages: 50,
      maxRestarts: 2,
      maxAttempts: 1,
      leaseMs: 5 * 60_000,
      backoffMs: () => 0,
      sleep: async () => undefined,
    },
  };
}

const latestBalance = (externalAccountId: string) =>
  owner.balanceSnapshot.findFirstOrThrow({
    where: { account: { externalAccountId } },
    orderBy: { observedAt: "desc" },
    select: { current: true, observedAt: true },
  });

describe("syncConnection (the Sync now button and the timer)", () => {
  it("fetches new transactions and then the balances, in one step", async () => {
    const person = await seedPerson(owner, "a@example.test");
    const item = await seedConnection(owner, person.householdId);
    api.transactionsSync.mockResolvedValueOnce(syncPage({ added: [txn({ transaction_id: "t1", account_id: CHECKING })] }));

    const result = await syncConnection(deps(), person.householdId, item.id);

    expect(result.status).toBe("SUCCEEDED");
    expect(result.added).toBe(1);
    expect(result.balances).toBe("saved");
    expect(api.accountsGet).toHaveBeenCalledTimes(1);
    const balance = await latestBalance(CHECKING);
    expect(balance.current?.toString()).toBe("42.5");
    expect(balance.observedAt.toISOString()).toBe(clock.toISOString());
  });

  it("leaves the balances alone when the transactions could not be fetched", async () => {
    const person = await seedPerson(owner, "a@example.test");
    const item = await seedConnection(owner, person.householdId);
    api.transactionsSync.mockRejectedValueOnce(sdkError(400, { error_type: "INSTITUTION_ERROR", error_code: "INSTITUTION_DOWN" }));

    const result = await syncConnection(deps(), person.householdId, item.id);

    expect(result.status).toBe("FAILED");
    expect(result.balances).toBe("skipped");
    expect(api.accountsGet).not.toHaveBeenCalled();
  });

  it("still reports the transactions when only the balances failed", async () => {
    const person = await seedPerson(owner, "a@example.test");
    const item = await seedConnection(owner, person.householdId);
    api.accountsGet.mockRejectedValueOnce(sdkError(400, { error_type: "INSTITUTION_ERROR", error_code: "INSTITUTION_NOT_RESPONDING" }));

    const result = await syncConnection(deps(), person.householdId, item.id);

    expect(result.status).toBe("SUCCEEDED");
    expect(result.balances).toBe("failed");
    expect((await latestBalance(CHECKING)).current?.toString()).toBe("100");
  });
});

describe("syncAllConnections (the scheduled run)", () => {
  it("syncs every connected bank, and skips ones needing a sign-in without calling Plaid", async () => {
    const person = await seedPerson(owner, "a@example.test");
    const ok = await seedConnection(owner, person.householdId);
    const signIn = await seedConnection(owner, person.householdId, { status: "LOGIN_REQUIRED", plaidItemId: "item_synthetic_2" });
    await seedConnection(owner, person.householdId, { status: "DISCONNECTED", plaidItemId: "item_synthetic_3", token: null });

    const run = await syncAllConnections(deps(), person.householdId);

    expect(run.results.map((r) => [r.connectionId, r.outcome])).toEqual([
      [ok.id, "synced"],
      [signIn.id, "sign_in_needed"],
    ]);
    expect(api.transactionsSync).toHaveBeenCalledTimes(1);
    expect(api.accountsGet).toHaveBeenCalledTimes(1);
    expect(run.failed).toBe(false);
  });

  it("skips a bank that is already syncing (the button or another run holds its lease)", async () => {
    const person = await seedPerson(owner, "a@example.test");
    const item = await seedConnection(owner, person.householdId);
    await owner.plaidItem.update({
      where: { id: item.id },
      data: { syncLeaseToken: "someone-else", syncLeaseExpiresAt: new Date(clock.getTime() + 60_000) },
    });

    const run = await syncAllConnections(deps(), person.householdId);

    expect(run.results).toEqual([expect.objectContaining({ connectionId: item.id, outcome: "busy" })]);
    expect(api.transactionsSync).not.toHaveBeenCalled();
    expect(run.failed).toBe(false);
  });

  it("keeps going after one bank fails, and reports the run as failed", async () => {
    const person = await seedPerson(owner, "a@example.test");
    const first = await seedConnection(owner, person.householdId);
    const second = await seedConnection(owner, person.householdId, { plaidItemId: "item_synthetic_2" });
    api.transactionsSync.mockRejectedValueOnce(sdkError(400, { error_type: "INSTITUTION_ERROR", error_code: "INSTITUTION_DOWN" }));
    api.accountsGet.mockImplementation(async () => ({ data: accountsGetResponse([], { item_id: "item_synthetic_2" }) }));

    const run = await syncAllConnections(deps(), person.householdId);

    expect(run.results.map((r) => [r.connectionId, r.outcome])).toEqual([
      [first.id, "failed"],
      [second.id, "synced"],
    ]);
    expect(run.failed).toBe(true);
  });

  it("marks a bank as needing a sign-in when Plaid says so mid-run, without failing the run", async () => {
    const person = await seedPerson(owner, "a@example.test");
    const item = await seedConnection(owner, person.householdId);
    api.transactionsSync.mockRejectedValueOnce(sdkError(400, { error_type: "ITEM_ERROR", error_code: "ITEM_LOGIN_REQUIRED" }));

    const run = await syncAllConnections(deps(), person.householdId);

    expect(run.results).toEqual([expect.objectContaining({ connectionId: item.id, outcome: "sign_in_needed" })]);
    expect((await owner.plaidItem.findUniqueOrThrow({ where: { id: item.id } })).status).toBe("LOGIN_REQUIRED");
    expect(run.failed).toBe(false);
  });

  it("does not throttle like the button does: a run right after a manual sync still syncs", async () => {
    const person = await seedPerson(owner, "a@example.test");
    const item = await seedConnection(owner, person.householdId);
    await syncItem(deps(), person.householdId, item.id);

    const run = await syncAllConnections(deps(), person.householdId);

    expect(run.results).toEqual([expect.objectContaining({ outcome: "synced" })]);
  });
});
