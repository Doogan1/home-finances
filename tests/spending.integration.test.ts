import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { createAuth, type Auth } from "@/lib/auth/auth";
import { createHouseholdWithOwner } from "../scripts/lib/users.mjs";
import { createTestClient, truncateAll } from "./helpers/test-db";

// The Spending page's reads and the category route, against a throwaway
// database. Routes are called as plain functions with real sessions, as in
// rules-routes.integration.test.ts. Every name and figure is made up.

const BASE_URL = "http://localhost:3000";
const PASSWORD = "correct horse battery staple";

const state = vi.hoisted(() => ({
  auth: undefined as unknown as Auth,
  db: undefined as unknown as PrismaClient,
  headers: new Headers(),
}));

vi.mock("next/headers", () => ({ headers: async () => state.headers }));
vi.mock("@/lib/config", () => ({ getServerConfig: () => ({ appUrl: BASE_URL, plaidEnv: "sandbox" }) }));
vi.mock("@/lib/db", () => ({ getDb: () => state.db }));
vi.mock("@/lib/auth/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/auth")>()),
  getAuth: () => state.auth,
}));

const { POST: setCategoryRoute } = await import("@/app/api/transactions/[id]/category/route");
const { loadSpending } = await import("@/features/spending/queries");
const { loadTransactionCategory } = await import("@/features/spending/service");

const { ownerUrl, appUrl } = inject("testDatabase");
let owner: PrismaClient;
let serial = 0;

beforeAll(() => {
  owner = createTestClient(ownerUrl);
  state.db = createTestClient(appUrl);
});
afterAll(async () => {
  await owner.$disconnect();
  await state.db.$disconnect();
});
beforeEach(async () => {
  await truncateAll(owner);
  state.auth = createAuth({ db: state.db, secret: "spending-secret-".padEnd(48, "a"), baseURL: BASE_URL });
  state.headers = new Headers();
});

async function signIn(email: string) {
  const { householdId } = await createHouseholdWithOwner(owner, { householdName: email, name: "Owner", email, password: PASSWORD });
  const response = await state.auth.handler(
    new Request(`${BASE_URL}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE_URL },
      body: JSON.stringify({ email, password: PASSWORD }),
    }),
  );
  state.headers = new Headers({ cookie: response.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ") });
  return householdId;
}

function post(body: unknown, origin: string | null = BASE_URL): Request {
  return new Request(`${BASE_URL}/api/x`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(origin ? { origin } : {}) },
    body: JSON.stringify(body),
  });
}
const params = (id: string) => ({ params: Promise.resolve({ id }) });

async function bank(householdId: string, environment: "SANDBOX" | "PRODUCTION" = "SANDBOX") {
  const item = await owner.plaidItem.create({
    data: { householdId, environment, plaidItemId: `item-${++serial}`, status: "ACTIVE" },
  });
  const card = async (name: string, transactionsPrivate = false) =>
    (
      await owner.account.create({
        data: {
          householdId,
          plaidItemId: item.id,
          externalAccountId: `ext-${++serial}`,
          name,
          type: "credit",
          subtype: "credit card",
          currency: "USD",
          transactionsPrivate,
        },
      })
    ).id;
  return { itemId: item.id, card };
}

async function spend(
  itemId: string,
  accountId: string,
  date: string,
  amount: string,
  detailed: string | null,
  extra: { merchantName?: string; removed?: boolean } = {},
) {
  const row = await owner.transaction.create({
    data: {
      accountId,
      plaidItemId: itemId,
      providerTransactionId: `tx-${++serial}`,
      amount,
      currency: "USD",
      date: new Date(`${date}T00:00:00Z`),
      description: (extra.merchantName ?? "MADE UP STORE").toUpperCase(),
      merchantName: extra.merchantName ?? "Made Up Store",
      categoryPrimary: detailed ? detailed.split("_").slice(0, -1).join("_") : null,
      categoryDetailed: detailed,
      removedAt: extra.removed ? new Date() : null,
    },
  });
  return row.id;
}

const NOV = { month: "2026-11", accountId: null, category: null, detail: null };
const TODAY = "2026-12-01";

describe("loadSpending", () => {
  it("counts only this household's live transactions in the active environment, and lists private accounts apart", async () => {
    const householdId = await signIn("owner@example.test");
    const { itemId, card } = await bank(householdId);
    const cardA = await card("Card A");
    await card("Private checking", true);
    await spend(itemId, cardA, "2026-11-03", "42.50", "FOOD_AND_DRINK_GROCERIES");
    await spend(itemId, cardA, "2026-11-04", "99.00", "FOOD_AND_DRINK_GROCERIES", { removed: true });

    const sandboxOff = await bank(householdId, "PRODUCTION");
    await spend(sandboxOff.itemId, await sandboxOff.card("Live card"), "2026-11-05", "500.00", "TRAVEL_FLIGHTS");

    const elsewhere = await createHouseholdWithOwner(owner, { householdName: "other", name: "Other", email: "other@example.test", password: PASSWORD });
    const theirs = await bank(elsewhere.householdId);
    await spend(theirs.itemId, await theirs.card("Their card"), "2026-11-05", "700.00", "TRAVEL_FLIGHTS");

    const result = await loadSpending(state.db, householdId, "SANDBOX", NOV, TODAY);
    expect(result.report.total).toBe(4250n);
    expect(result.accounts.map((a) => a.name)).toEqual(["Card A"]);
    expect(result.privateAccounts.map((a) => a.name)).toEqual(["Private checking"]);

    // Another household's account in the address shows this household's whole spending instead.
    const theirAccount = (await owner.account.findFirstOrThrow({ where: { name: "Their card" } })).id;
    const scoped = await loadSpending(state.db, householdId, "SANDBOX", { ...NOV, accountId: theirAccount }, TODAY);
    expect(scoped.query.accountId).toBeNull();
    expect(scoped.report.total).toBe(4250n);
  });
});

describe("re-categorizing", () => {
  async function seeded() {
    const householdId = await signIn("owner@example.test");
    const { itemId, card } = await bank(householdId);
    const cardA = await card("Card A");
    const first = await spend(itemId, cardA, "2026-11-03", "30.00", "FOOD_AND_DRINK_GROCERIES", { merchantName: "Fuel Stop 12" });
    const second = await spend(itemId, cardA, "2026-11-20", "25.00", "FOOD_AND_DRINK_GROCERIES", { merchantName: "Fuel Stop 98" });
    const other = await spend(itemId, cardA, "2026-11-21", "10.00", "FOOD_AND_DRINK_GROCERIES", { merchantName: "Corner Market" });
    return { householdId, first, second, other };
  }
  const groceries = async (householdId: string) =>
    (await loadSpending(state.db, householdId, "SANDBOX", NOV, TODAY)).report.groups.find((g) => g.key === "FOOD_AND_DRINK")?.total ?? 0n;

  it("moves one transaction, then every transaction from its payee, and back", async () => {
    const { householdId, first, second } = await seeded();
    expect(await groceries(householdId)).toBe(6500n);

    const one = await setCategoryRoute(post({ detailed: "TRANSPORTATION_GAS", rememberPayee: false }), params(first));
    expect(one.status).toBe(200);
    expect(await groceries(householdId)).toBe(3500n);
    expect(await loadTransactionCategory(state.db, householdId, first, { environment: "SANDBOX" })).toMatchObject({
      category: { primary: "TRANSPORTATION", detailed: "TRANSPORTATION_GAS", source: "override" },
      plaidDetailed: "FOOD_AND_DRINK_GROCERIES",
      payeeRule: null,
    });

    // The second one is from the same payee (store numbers are not part of the payee).
    expect((await setCategoryRoute(post({ detailed: "TRANSPORTATION_GAS", rememberPayee: true }), params(second))).status).toBe(200);
    expect(await groceries(householdId)).toBe(1000n);
    expect(await owner.categoryRule.findMany({ select: { payeeKey: true, detailed: true } })).toEqual([
      { payeeKey: "fuel stop", detailed: "TRANSPORTATION_GAS" },
    ]);

    // Back to Plaid's for the payee: the rule and that transaction's own choice go; the first keeps its own.
    expect((await setCategoryRoute(post({ detailed: null, rememberPayee: true }), params(second))).status).toBe(200);
    expect(await owner.categoryRule.count()).toBe(0);
    expect(await groceries(householdId)).toBe(3500n);
  });

  it("refuses an unknown category, another household's transaction, and a request from another site", async () => {
    const { first } = await seeded();
    expect((await setCategoryRoute(post({ detailed: "MADE_UP_CODE", rememberPayee: false }), params(first))).status).toBe(400);
    expect((await setCategoryRoute(post({ detailed: "lowercase", rememberPayee: false }), params(first))).status).toBe(400);

    const theirs = await createHouseholdWithOwner(owner, { householdName: "other", name: "Other", email: "other@example.test", password: PASSWORD });
    const their = await bank(theirs.householdId);
    const theirTransaction = await spend(their.itemId, await their.card("Their card"), "2026-11-05", "7.00", "TRAVEL_FLIGHTS");
    expect((await setCategoryRoute(post({ detailed: "TRANSPORTATION_GAS", rememberPayee: true }), params(theirTransaction))).status).toBe(404);
    expect(await owner.categoryRule.count()).toBe(0);

    expect((await setCategoryRoute(post({ detailed: "TRANSPORTATION_GAS", rememberPayee: false }, "https://evil.example"), params(first))).status).toBe(403);
    expect((await owner.transaction.findUniqueOrThrow({ where: { id: first } })).categoryOverride).toBeNull();
  });
});
