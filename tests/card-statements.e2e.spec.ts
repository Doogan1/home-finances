import { expect, test } from "@playwright/test";
import { inAppContainer, signInViaApi } from "./e2e/helpers";

// A card's posted statement replacing the estimate for its payment, in a real
// browser. The seed adds a card with a bank attached and a statement from five
// days ago (due in twenty); the card-payment bill is added here. Everything is made up.

const ZONE = "America/New_York";
const today = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const plusDays = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const shown = (iso: string) => new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));

test("the payment after a statement uses its balance, or its minimum, and Connections says statements are on", async ({ page }) => {
  test.setTimeout(120_000); // a cold dev server compiles each page on its first visit
  const now = today();
  const seeded = inAppContainer("seed-statement", process.env.E2E_EMAIL ?? "", now).trim().split("\n").at(-1) ?? "";
  const { cardId, spendId } = JSON.parse(seeded) as { cardId: string; spendId: string };

  await signInViaApi(page);
  await page.goto("/");
  const headers = { origin: new URL(page.url()).origin };
  expect((await page.request.post("/api/household/time-zone", { headers, data: { timeZone: ZONE } })).ok()).toBe(true);
  // Monthly, first due in ten days (a day of the month every month has).
  let first = plusDays(now, 10);
  if (Number(first.slice(8)) > 28) first = plusDays(now, 10 - (Number(first.slice(8)) - 28));
  const created = await page.request.post("/api/rules", {
    headers,
    data: {
      kind: "BILL",
      name: "E2E Card payment",
      amount: "300",
      paysAccountId: cardId,
      schedule: { recurrence: "MONTHLY", interval: 1, anchorDate: first, dayOfMonth: Number(first.slice(8)) },
      allocations: [{ accountId: spendId, mode: "REMAINDER" }],
    },
  });
  expect(created.status()).toBe(201);
  const { id: ruleId } = (await created.json()) as { id: string };

  await page.goto(`/bills/${ruleId}`);
  const statement = page.getByRole("region", { name: "Card statement" });
  await expect(statement).toContainText(`E2E Test Card's statement of ${shown(plusDays(now, -5))}: balance $412.50, minimum $35.00`);
  await expect(statement).toContainText("uses the statement balance");
  const next = page.getByRole("table", { name: "Next 10" });
  await expect(next.getByRole("row").nth(1)).toContainText("$412.50");
  await expect(next.getByRole("row").nth(1)).toContainText(`(statement of ${shown(plusDays(now, -5))})`);
  // The month after has no statement yet: the amount typed.
  await expect(next.getByRole("row").nth(2)).toContainText("$300.00");

  await statement.getByRole("button", { name: "Pay the minimum instead" }).click();
  await expect(statement).toContainText("uses the minimum payment");
  await expect(next.getByRole("row").nth(1)).toContainText("$35.00");

  // The occurrence itself says where its amount came from.
  await next.getByRole("row").nth(1).getByRole("link").click();
  await expect(page.locator(".lead")).toContainText(`$35.00 (card statement of ${shown(plusDays(now, -5))})`);

  await page.goto("/connections");
  const bank = page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: /E2E Card Bank/ }) });
  await expect(bank).toContainText("Card statements");
  await expect(bank).toContainText("On: the card payment uses the posted statement.");
  await expect(bank.getByRole("button", { name: "Stop statements…" })).toBeVisible();
});
