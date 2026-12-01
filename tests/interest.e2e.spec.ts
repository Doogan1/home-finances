import { expect, test } from "@playwright/test";
import { signInViaApi } from "./e2e/helpers";

// Runs in the same throwaway household as the other browser tests (workers: 1,
// files in name order). The forecast starts from the real today, so dates are
// worked out from it. Every figure is made up.

const ZONE = "America/New_York";
const today = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const plusDays = (iso: string, days: number) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

test("an income can earn interest at a rate, and the forecast works it out from the balance", async ({ page }) => {
  await signInViaApi(page);
  await page.goto("/");
  const headers = { origin: new URL(page.url()).origin };
  const post = (url: string, data: unknown) => page.request.post(url, { headers, data });
  expect((await post("/api/household/time-zone", { timeZone: ZONE })).ok()).toBe(true);

  const created = await post("/api/accounts", { name: "E2E Interest Savings", kind: "savings" });
  expect(created.status()).toBe(201);
  const savings = ((await created.json()) as { id: string }).id;
  const now = today();
  expect((await post("/api/balances", { asOfDate: now, entries: [{ accountId: savings, balance: "40,000" }] })).ok()).toBe(true);

  // Monthly, five days from now; the typed $1.00 is only the fallback.
  const first = plusDays(now, 5);
  const rule = await post("/api/rules", {
    kind: "INCOME",
    name: "E2E Savings interest",
    amount: "1",
    schedule: { recurrence: "MONTHLY", interval: 1, anchorDate: first, dayOfMonth: Number(first.slice(8, 10)) },
    allocations: [{ accountId: savings, mode: "REMAINDER" }],
  });
  expect(rule.status()).toBe(201);
  const ruleId = ((await rule.json()) as { id: string }).id;

  await page.goto(`/bills/${ruleId}`);
  await page.getByRole("button", { name: "Earns interest at a rate" }).click();
  await page.getByLabel(/Interest rate %/).fill("2.5");
  await expect(page.getByText("≈ 2.53% APY")).toBeVisible();
  await page.getByRole("button", { name: "Use this rate" }).click();

  const panel = page.getByRole("region", { name: "Interest rate" });
  await expect(panel).toContainText("2.5% · 2.53% APY");
  await expect(panel).toContainText("No interest credits matched yet.");
  await expect(page.getByRole("region", { name: "Estimate" })).toContainText("Rate");

  // The coming credits are worked out from the $40,000 balance, not the $1.00 typed.
  const next = page.getByRole("table", { name: "Next 10" });
  await expect(next.getByRole("row").nth(2)).not.toContainText("$1.00");

  await page.goto(`/register?account=${savings}`);
  const row = page.getByRole("table", { name: "E2E Interest Savings register" }).getByRole("row", { name: /E2E Savings interest/ }).first();
  await expect(row).toBeVisible();
  await expect(row).not.toContainText("$1.00");
  await expect(row.locator("[title^='Estimate: interest at 2.5%']")).toBeVisible();

  // A split income can't earn interest at a rate.
  const split = await post("/api/rules", {
    kind: "INCOME",
    name: "E2E Split income",
    amount: "10",
    schedule: { recurrence: "ONCE", anchorDate: first },
    allocations: [
      { accountId: savings, mode: "PERCENT", value: "50" },
      { accountId: (await (await post("/api/accounts", { name: "E2E Interest Spend", kind: "checking" })).json()).id, mode: "REMAINDER" },
    ],
  });
  const splitId = ((await split.json()) as { id: string }).id;
  const refused = await post(`/api/rules/${splitId}/update`, { estimateMode: "RATE", ratePercent: "2" });
  expect(refused.status()).toBe(400);
  expect(((await refused.json()) as { message: string }).message).toBe("Interest goes to one account: the one whose balance earns it.");
});
