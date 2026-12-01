import { expect, test, type Page } from "@playwright/test";
import { inAppContainer, signInViaApi } from "./e2e/helpers";

// Spending by category in a real browser. The seed adds two cards, a checking
// account and a private one, with made-up categorized transactions three
// months back (out of the way of other tests' recent ones) and the month before.
//
// That month: groceries 120 (blue) + 80 (green) - 20 returned (blue) + 35 at a
// fuel stop the bank filed as groceries (green); a restaurant 45 (green); a
// superstore 200 (blue); a mortgage payment 1200 (checking). Left out: the
// card payment (both sides), a transfer to savings and a paycheck.
// Total 1,660; the month before, 180.

const ZONE = "America/New_York";
const monthsAgo = (n: number) => {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const index = Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7)) - 1 - n;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
};
const MONTH = monthsAgo(3);

async function noSidewaysScroll(page: Page) {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(scroll).toBeLessThanOrEqual(client);
}

test("spending by category: totals, drilling into a category per account, one card, and re-categorizing", async ({ page }, testInfo) => {
  test.setTimeout(150_000); // a cold dev server compiles each page on its first visit
  inAppContainer("seed-spending", process.env.E2E_EMAIL ?? "", MONTH);
  await signInViaApi(page);
  await page.goto("/");
  const headers = { origin: new URL(page.url()).origin };
  expect((await page.request.post("/api/household/time-zone", { headers, data: { timeZone: ZONE } })).ok()).toBe(true);

  // The page is in the navigation.
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Spending" })).toHaveCount(1);

  await page.goto(`/spending?month=${MONTH}`);
  const totals = page.getByRole("region", { name: "Totals" });
  await expect(totals).toContainText("$1,660.00");
  await expect(totals).toContainText("$180.00");
  await expect(totals).toContainText("$20.00");
  await expect(page.getByRole("navigation", { name: "Accounts" })).toContainText("E2E Private Checking ••••7878 · balance only");

  const categories = page.getByRole("list", { name: "Categories" });
  await expect(categories.getByRole("listitem").first()).toContainText("Loan payments");
  await expect(categories.getByRole("listitem").first()).toContainText("$1,200.00");
  const food = categories.getByRole("listitem").filter({ hasText: "Food and drink" });
  await expect(food).toContainText("$260.00");
  // Split by card, in words as well as in the bar.
  await expect(food).toContainText("E2E Green Card ••••3434 $160.00");
  await expect(food).toContainText("E2E Blue Card ••••1212 $100.00");
  await expect(page.getByRole("figure", { name: "Spending by category" })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("spending-desktop-light.png"), fullPage: true });

  // Drill in: Food and drink's categories, then per account.
  await food.getByRole("link", { name: "Food and drink" }).click();
  await expect(page.getByRole("heading", { name: "Food and drink", exact: true })).toBeVisible();
  const details = page.getByRole("list", { name: "Categories" });
  await expect(details.getByRole("listitem").first()).toContainText("Groceries");
  await expect(details.getByRole("listitem").first()).toContainText("$215.00");
  await expect(details.getByRole("listitem").nth(1)).toContainText("Restaurants");
  const byAccount = page.getByRole("table", { name: "Food and drink by account" });
  await expect(byAccount.getByRole("row", { name: /E2E Green Card/ })).toContainText("$160.00");
  await expect(byAccount.getByRole("row", { name: /E2E Blue Card/ })).toContainText("$100.00");

  await details.getByRole("link", { name: "Groceries" }).click();
  const groceriesByAccount = page.getByRole("table", { name: "Groceries by account" });
  await expect(groceriesByAccount.getByRole("row", { name: /E2E Green Card/ })).toContainText("$115.00");
  await expect(groceriesByAccount.getByRole("row", { name: /E2E Blue Card/ })).toContainText("$100.00");
  const transactions = page.getByRole("table", { name: "Transactions" });
  await expect(transactions.getByRole("row")).toHaveCount(5); // header + 4
  await expect(transactions).toContainText("$20.00 back");

  // The fuel stop is not groceries: move it, and every visit there.
  await transactions.getByRole("link", { name: "E2E Fuel Stop" }).click();
  const section = page.getByRole("region", { name: "Category" });
  await expect(section).toContainText("Food and drink · Groceries (from the bank)");
  await section.getByLabel("Category").selectOption({ label: "Gas (fuel)" });
  await section.getByLabel("Always use this for E2E Fuel Stop").check();
  await section.getByRole("button", { name: "Save category" }).click();
  await expect(section).toContainText("Transportation · Gas (fuel) (your choice)");
  await expect(section).toContainText("Plaid's category: Groceries.");

  await page.goto(`/spending?month=${MONTH}&category=FOOD_AND_DRINK&detail=FOOD_AND_DRINK_GROCERIES`);
  await expect(page.getByRole("table", { name: "Groceries by account" }).getByRole("row", { name: /E2E Green Card/ })).toContainText("$80.00");
  await page.goto(`/spending?month=${MONTH}`);
  await expect(page.getByRole("list", { name: "Categories" }).getByRole("listitem").filter({ hasText: "Transportation" })).toContainText("$35.00");
  await expect(page.getByRole("region", { name: "Totals" })).toContainText("$1,660.00"); // moved, not lost

  // One card on its own.
  await page.getByRole("navigation", { name: "Accounts" }).getByRole("link", { name: /E2E Blue Card/ }).click();
  await expect(page.getByRole("region", { name: "Totals" })).toContainText("Spent on E2E Blue Card ••••1212");
  await expect(page.getByRole("region", { name: "Totals" })).toContainText("$300.00"); // 120 - 20 + 200; its payment credit is not a refund
  await expect(page.getByRole("list", { name: "Categories" }).getByRole("listitem").filter({ hasText: "Food and drink" })).toContainText("$100.00");

  // Back to Plaid's category for the payee.
  await page.goto(`/spending?month=${MONTH}&category=TRANSPORTATION&detail=TRANSPORTATION_GAS`);
  await page.getByRole("table", { name: "Transactions" }).getByRole("link", { name: "E2E Fuel Stop" }).click();
  await page.getByRole("region", { name: "Category" }).getByLabel("Always use this for E2E Fuel Stop").check();
  await page.getByRole("button", { name: "Use Plaid's category" }).click();
  await expect(page.getByRole("region", { name: "Category" })).toContainText("Food and drink · Groceries (from the bank)");

  // A phone, light and dark: nothing scrolls sideways.
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(`/spending?month=${MONTH}&category=FOOD_AND_DRINK`);
  await expect(page.getByRole("list", { name: "Categories" })).toBeVisible();
  await noSidewaysScroll(page);
  await page.screenshot({ path: testInfo.outputPath("spending-phone-light.png"), fullPage: true });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto(`/spending?month=${MONTH}`);
  await noSidewaysScroll(page);
  const background = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(background).not.toBe("rgb(246, 244, 238)"); // the light page colour
  await page.screenshot({ path: testInfo.outputPath("spending-phone-dark.png"), fullPage: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({ path: testInfo.outputPath("spending-desktop-dark.png"), fullPage: true });
});
