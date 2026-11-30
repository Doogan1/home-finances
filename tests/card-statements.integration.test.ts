import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { loadForecastInput } from "@/features/forecast/queries";
import { occurrenceAt } from "@/features/forecast/occurrences";
import { createReconnectAttempt } from "@/features/plaid/lifecycle";
import { exchangeLinkAttempt } from "@/features/plaid/link";
import { refreshStatements, stopStatements } from "@/features/plaid/statements";
import { PlaidFlowError } from "@/features/plaid/types";
import { createRuleInput, updateRuleInput } from "@/features/rules/input";
import { createRule, updateRule } from "@/features/rules/service";
import {
  ACCESS_TOKEN,
  PUBLIC_TOKEN,
  account,
  accountsGetResponse,
  creditCard,
  creditLiability,
  createFakePlaidApi,
  liabilitiesResponse,
  networkError,
  sdkError,
} from "./helpers/fake-plaid";
import { makeDeps, seedAttached, seedConnection, seedPerson } from "./helpers/plaid-fixtures";
import { createTestClient, truncateAll } from "./helpers/test-db";

// Card statements from Plaid Liabilities: turning them on through update mode,
// fetching and saving them, and the forecast using them. Plaid is a fake SDK;
// every figure is made up.

const { ownerUrl, appUrl } = inject("testDatabase");
const TODAY = "2026-11-14";

let owner: PrismaClient;
let app: PrismaClient;
let api: ReturnType<typeof createFakePlaidApi>;
let person: Awaited<ReturnType<typeof seedPerson>>;
let itemId: string;
let cardId: string;
let spendId: string;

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
  person = await seedPerson(owner, "a@example.test");
  itemId = (await seedConnection(owner, person.householdId, { status: "ACTIVE" })).id;
  cardId = (await seedAttached(owner, person.householdId, itemId, { name: "Test Card", externalAccountId: "acct_card", type: "credit", subtype: "credit card" })).id;
  spendId = (await owner.account.create({ data: { householdId: person.householdId, name: "Test Spend", type: "depository", subtype: "checking", currency: "USD" } })).id;
});

const deps = () => makeDeps(app, api, { now: () => new Date("2026-11-14T12:00:00Z") });
const want = () => owner.plaidItem.update({ where: { id: itemId }, data: { statementsWanted: true } });
const item = () => owner.plaidItem.findUniqueOrThrow({ where: { id: itemId } });

async function cardPaymentRule() {
  const { id } = await createRule(
    app,
    person.householdId,
    createRuleInput.parse({
      kind: "BILL",
      name: "Test Card payment",
      amount: "300",
      paysAccountId: cardId,
      schedule: { recurrence: "MONTHLY", interval: 1, anchorDate: "2026-11-20", dayOfMonth: 20 },
      allocations: [{ accountId: spendId, mode: "REMAINDER" }],
    }),
  );
  return id;
}

describe("turning card statements on", () => {
  it("asks the bank to allow Liabilities in update mode, never as a new link", async () => {
    const start = await createReconnectAttempt(deps(), person.householdId, person.sessionId, itemId, { requestStatements: true });

    const request = api.linkTokenCreate.mock.calls[0][0] as Record<string, unknown>;
    expect(request).toMatchObject({ access_token: ACCESS_TOKEN, additional_consented_products: ["liabilities"] });
    expect(request).not.toHaveProperty("products");
    expect(await owner.linkAttempt.findUniqueOrThrow({ where: { id: start.attemptId } })).toMatchObject({ kind: "RECONNECT", requestStatements: true });
    expect((await item()).statementsWanted).toBe(false);
  });

  it("refuses a connection with no credit card", async () => {
    await owner.account.update({ where: { id: cardId }, data: { type: "depository" } });
    await expect(createReconnectAttempt(deps(), person.householdId, person.sessionId, itemId, { requestStatements: true })).rejects.toMatchObject({
      code: "no_card",
    });
    expect(api.linkTokenCreate).not.toHaveBeenCalled();
  });

  it("turns statements on when Link finishes, exchanges nothing, and fetches them at once", async () => {
    api.accountsGet.mockResolvedValue({ data: accountsGetResponse([account({ account_id: "item_synthetic_1_checking" }), creditCard()]) });
    const start = await createReconnectAttempt(deps(), person.householdId, person.sessionId, itemId, { requestStatements: true });

    await exchangeLinkAttempt(deps(), person.householdId, person.sessionId, start.attemptId, PUBLIC_TOKEN);

    expect(api.itemPublicTokenExchange).not.toHaveBeenCalled();
    expect(api.liabilitiesGet).toHaveBeenCalledTimes(1);
    expect(await item()).toMatchObject({ statementsWanted: true, statementsErrorCode: null });
    expect(await owner.cardStatement.count({ where: { accountId: cardId } })).toBe(1);
  });

  it("a plain reconnect does not turn them on", async () => {
    const start = await createReconnectAttempt(deps(), person.householdId, person.sessionId, itemId);
    await exchangeLinkAttempt(deps(), person.householdId, person.sessionId, start.attemptId, PUBLIC_TOKEN);

    expect((await item()).statementsWanted).toBe(false);
    expect(api.liabilitiesGet).not.toHaveBeenCalled();
  });
});

describe("refreshStatements", () => {
  it("never calls Plaid for a connection that has not opted in", async () => {
    expect(await refreshStatements(deps(), person.householdId, itemId)).toEqual({ status: "skipped" });
    expect(api.liabilitiesGet).not.toHaveBeenCalled();
  });

  it("saves each attached card's statement once per statement date, and records when it checked", async () => {
    await want();
    api.liabilitiesGet.mockResolvedValue({
      data: liabilitiesResponse([creditLiability(), creditLiability({ account_id: "acct_not_attached" })]),
    });

    expect(await refreshStatements(deps(), person.householdId, itemId)).toEqual({ status: "saved", count: 1 });
    await refreshStatements(deps(), person.householdId, itemId);

    const rows = await owner.cardStatement.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ accountId: cardId, currency: "USD" });
    expect(rows[0].balance.toFixed(2)).toBe("412.50");
    expect(rows[0].minimum?.toFixed(2)).toBe("35.00");
    expect(rows[0].statementDate.toISOString().slice(0, 10)).toBe("2026-11-10");
    expect(rows[0].dueDate?.toISOString().slice(0, 10)).toBe("2026-12-05");
    expect((await item()).statementsCheckedAt).toEqual(new Date("2026-11-14T12:00:00Z"));
  });

  it("keeps earlier statements when a new one posts, and skips a card with no statement yet", async () => {
    await want();
    api.liabilitiesGet.mockResolvedValueOnce({ data: liabilitiesResponse() });
    api.liabilitiesGet.mockResolvedValueOnce({ data: liabilitiesResponse([creditLiability({ last_statement_issue_date: "2026-12-10", last_statement_balance: 500 })]) });
    api.liabilitiesGet.mockResolvedValueOnce({ data: liabilitiesResponse([creditLiability({ last_statement_issue_date: null, last_statement_balance: null })]) });

    for (let i = 0; i < 3; i++) await refreshStatements(deps(), person.householdId, itemId);

    expect(await owner.cardStatement.count()).toBe(2);
  });

  it.each([
    ["ADDITIONAL_CONSENT_REQUIRED", "consent_required", true],
    ["ACCESS_NOT_GRANTED", "consent_required", true],
    ["NO_LIABILITY_ACCOUNTS", "not_supported", false],
    ["PRODUCTS_NOT_SUPPORTED", "not_supported", false],
  ])("records %s as %s", async (providerCode, errorCode, stillWanted) => {
    await want();
    api.liabilitiesGet.mockRejectedValueOnce(sdkError(400, { error_type: "ITEM_ERROR", error_code: providerCode }));

    expect(await refreshStatements(deps(), person.householdId, itemId)).toEqual({ status: "failed", errorCode });
    expect(await item()).toMatchObject({ statementsErrorCode: errorCode, statementsWanted: stillWanted, status: "ACTIVE" });
  });

  it("marks the connection for sign-in when the bank wants it, and tries again later after an outage", async () => {
    await want();
    api.liabilitiesGet.mockRejectedValueOnce(networkError("ETIMEDOUT"));
    expect(await refreshStatements(deps(), person.householdId, itemId)).toEqual({ status: "failed", errorCode: "timeout" });
    expect(await item()).toMatchObject({ statementsWanted: true, status: "ACTIVE" });

    api.liabilitiesGet.mockRejectedValueOnce(sdkError(400, { error_type: "ITEM_ERROR", error_code: "ITEM_LOGIN_REQUIRED" }));
    await refreshStatements(deps(), person.householdId, itemId);
    expect((await item()).status).toBe("LOGIN_REQUIRED");
  });

  it("stopping keeps the saved statements and stops the calls", async () => {
    await want();
    await refreshStatements(deps(), person.householdId, itemId);
    await stopStatements(deps(), person.householdId, itemId);

    expect(await refreshStatements(deps(), person.householdId, itemId)).toEqual({ status: "skipped" });
    expect(api.liabilitiesGet).toHaveBeenCalledTimes(1);
    expect(await owner.cardStatement.count()).toBe(1);
  });

  it("another household's connection is not found", async () => {
    const other = await seedPerson(owner, "b@example.test");
    await expect(stopStatements(deps(), other.householdId, itemId)).rejects.toBeInstanceOf(PlaidFlowError);
    expect(await refreshStatements(deps(), other.householdId, itemId)).toEqual({ status: "skipped" });
  });
});

describe("the forecast with a statement", () => {
  it("pays the statement balance on the first date after it, then the minimum when the bill says so", async () => {
    const ruleId = await cardPaymentRule();
    await want();
    await refreshStatements(deps(), person.householdId, itemId);

    let input = await loadForecastInput(app, person.householdId, { environment: "SANDBOX", timeZone: "America/New_York", today: TODAY });
    let rule = input.rules.find((r) => r.id === ruleId)!;
    expect(occurrenceAt(rule, input.overrides, "2026-11-20")).toMatchObject({ amount: 41250n, estimate: false, statementDate: "2026-11-10" });
    expect(occurrenceAt(rule, input.overrides, "2026-12-20")).toMatchObject({ amount: 30000n, estimate: true });

    await updateRule(app, person.householdId, ruleId, updateRuleInput.parse({ statementAmount: "MINIMUM" }));
    input = await loadForecastInput(app, person.householdId, { environment: "SANDBOX", timeZone: "America/New_York", today: TODAY });
    rule = input.rules.find((r) => r.id === ruleId)!;
    expect(occurrenceAt(rule, input.overrides, "2026-11-20")?.amount).toBe(3500n);
  });

  it("ignores statements from the other Plaid environment", async () => {
    const ruleId = await cardPaymentRule();
    await want();
    await refreshStatements(deps(), person.householdId, itemId);

    const input = await loadForecastInput(app, person.householdId, { environment: "PRODUCTION", timeZone: "America/New_York", today: TODAY });
    expect(input.rules.find((r) => r.id === ruleId)).not.toHaveProperty("statements");
  });
});
