import { expect, test } from "@playwright/test";
import { inAppContainer, signInViaApi } from "./e2e/helpers";

// Matching bank transactions to a bill, in a real browser. The seed adds one of
// the person's own accounts with a bank attached and four payments to a lawn
// service; the bill itself is added here. Everything is made up.

const ZONE = "America/New_York";
const today = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const plusDays = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const shown = (iso: string) => new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));

test("a payment is confirmed once, the rest match themselves, and a match can be undone and redone", async ({ page }) => {
  test.setTimeout(120_000); // a cold dev server compiles each page on its first visit
  const now = today();
  const seeded = inAppContainer("seed-payments", process.env.E2E_EMAIL ?? "", now).trim().split("\n").at(-1) ?? "";
  const { accountId } = JSON.parse(seeded) as { accountId: string };

  await signInViaApi(page);
  await page.goto("/");
  const headers = { origin: new URL(page.url()).origin };
  expect((await page.request.post("/api/household/time-zone", { headers, data: { timeZone: ZONE } })).ok()).toBe(true);
  // Weekly from three weeks ago: due 21, 14 and 7 days ago, today, and on.
  const created = await page.request.post("/api/rules", {
    headers,
    data: {
      kind: "BILL",
      name: "E2E Lawn care",
      amount: "60",
      schedule: { recurrence: "WEEKLY", interval: 1, anchorDate: plusDays(now, -21) },
      allocations: [{ accountId, mode: "REMAINDER" }],
    },
  });
  expect(created.status()).toBe(201);
  const { id: ruleId } = (await created.json()) as { id: string };

  // Nothing is linked until the person says so: four questions, newest first.
  await page.goto("/transactions");
  const questions = page.getByRole("list", { name: "Payments to confirm" });
  await expect(questions.getByRole("listitem")).toHaveCount(4);
  const newest = questions.getByRole("listitem").first();
  await expect(newest).toContainText(`Is this E2E Lawn care, due ${shown(plusDays(now, -7))}?`);
  await expect(newest).toContainText(`E2E Greenthumb Lawn, $58.00 out of E2E Bills Checking on ${shown(plusDays(now, -7))}`);
  await expect(questions.getByRole("listitem").last()).toContainText("from before its first date");

  // Home asks too.
  await page.goto(`/?account=${accountId}`);
  const attention = page.getByRole("region", { name: "Needs attention" });
  await expect(attention).toContainText("Is this E2E Lawn care");

  // One Yes teaches the payee; the other three then link themselves.
  await attention.getByRole("listitem").filter({ hasText: shown(plusDays(now, -7)) }).getByRole("button", { name: "Yes" }).click();
  await expect(attention).not.toContainText("Is this E2E Lawn care");
  await page.goto("/transactions");
  await expect(page.getByRole("list", { name: "Payments to confirm" })).toHaveCount(0);
  const rows = page.locator("table tr", { hasText: "E2E Greenthumb Lawn" });
  await expect(rows).toHaveCount(4);
  await expect(rows.getByRole("link", { name: "E2E Lawn care" })).toHaveCount(4);
  await expect(rows.getByText("Auto", { exact: true })).toHaveCount(3);

  // The date reads as paid, with the real amount, and cannot be edited over the match.
  await page.goto(`/occurrences/${ruleId}/${plusDays(now, -14)}`);
  await expect(page.getByText(/Paid/).first()).toBeVisible();
  await expect(page.locator(".lead")).toContainText("$62.50 (confirmed)");
  const payments = page.getByRole("region", { name: "Payments" });
  await expect(payments).toContainText(`E2E Greenthumb Lawn, $62.50 on ${shown(plusDays(now, -13))}`);
  await expect(page.getByRole("button", { name: "Save" })).toHaveCount(0);

  // Undo from there: the date goes back to an estimate, and the form returns.
  await payments.getByRole("button", { name: "Undo match" }).click();
  await expect(page.locator(".lead")).toContainText("$60.00 (estimate)");
  await expect(page.getByRole("region", { name: "Payments" })).toHaveCount(0);

  // An undone match is not put back by itself or asked about again; the person rematches it by hand.
  await page.goto("/transactions");
  await expect(page.getByRole("list", { name: "Payments to confirm" })).toHaveCount(0);
  await page.locator("table tr", { hasText: shown(plusDays(now, -13)) }).getByRole("link", { name: "E2E Greenthumb Lawn" }).click();
  await expect(page.getByRole("heading", { name: "E2E Greenthumb Lawn" })).toBeVisible();
  await expect(page.locator(".lead")).toContainText("$62.50 out");
  await expect(page.getByLabel("Which due date")).toHaveValue(plusDays(now, -14));
  await page.getByRole("button", { name: "Match" }).click();
  const match = page.getByRole("region", { name: "Match" });
  await expect(match).toContainText(`Paid E2E Lawn care, due ${shown(plusDays(now, -14))}. Matched by hand.`);

  // The bill's own page shows its past, and what the payments say about its amount.
  await page.goto(`/bills/${ruleId}`);
  const past = page.getByRole("table", { name: "Past" });
  await expect(past.getByRole("row", { name: new RegExp(`^${shown(plusDays(now, -14))}`) })).toContainText("+$2.50 against $60.00");
  await expect(past.getByRole("row", { name: new RegExp(`^${shown(now)}`) })).toContainText("No payment matched (planned $60.00)");
  await expect(past.getByRole("row", { name: /^No due date/ })).toContainText("From before its first date");
  const estimate = page.getByRole("region", { name: "Estimate" });
  await expect(estimate).toContainText("Its payments are typically $63.25, the middle of its last 4 payments ($58.00 to $66.00)");

  // Home says a fixed bill's payments differ; letting it vary makes the forecast follow them.
  await page.goto(`/?account=${accountId}`);
  await expect(attention).toContainText("E2E Lawn care is planned at $60.00, but its last 4 payments were typically $63.25");
  await page.goto(`/bills/${ruleId}`);
  await expect(estimate.getByRole("figure")).toHaveCount(0); // a fixed amount has no spread chart
  await estimate.getByRole("button", { name: "Let the amount vary" }).click();
  await expect(estimate).toContainText("Coming dates use $63.25");

  // A varying bill shows how its payments spread: the same four totals the estimate reads.
  const spread = estimate.getByRole("figure", { name: "Its payments over the past year" });
  await expect(spread.getByRole("img")).toHaveAttribute(
    "aria-label",
    "Histogram of 4 payments from $58.00 to $66.00; the estimate, $63.25, is marked.",
  );
  const stats = spread.getByRole("definition");
  await expect(stats).toHaveText(["4", "$63.25", "$62.63", "±$2.94", "$58.00", "$66.00"]);
  await expect(spread.locator(".spread-axis")).toHaveText("$58$67");
  await expect(spread.locator("rect.spread-recent")).toHaveCount(4); // $1 bins: 58, 62, 64 and 66
  await expect(spread.locator("rect.spread-older")).toHaveCount(0);
  await expect(spread.locator("figcaption")).toContainText("Last 4, which the estimate uses");
  await expect(spread.locator("figcaption")).toContainText("Estimate $63.25");
  // Desktop: the figures sit beside the histogram. Phone, in dark: underneath it, two to a row, in the dark accent.
  const chartBox = await spread.locator(".spread-chart").boundingBox();
  const statsBox = await spread.locator(".spread-stats").boundingBox();
  expect(statsBox!.x).toBeGreaterThan(chartBox!.x + chartBox!.width - 1);
  const desktop = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  const phoneChart = await spread.locator(".spread-chart").boundingBox();
  const phoneStats = await spread.locator(".spread-stats").boundingBox();
  expect(phoneStats!.y).toBeGreaterThan(phoneChart!.y + phoneChart!.height - 1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const fill = await spread.locator("rect.spread-recent").first().evaluate((el) => getComputedStyle(el).fill);
  const accent = await page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.color = "var(--accent)";
    document.body.append(probe);
    const colour = getComputedStyle(probe).color;
    probe.remove();
    return colour;
  });
  expect(fill).toBe(accent);
  expect(accent).not.toBe("rgb(31, 107, 79)"); // the light accent
  await page.emulateMedia({ colorScheme: null });
  await page.setViewportSize(desktop);
  await expect(page.getByRole("table", { name: "Next 10" }).getByRole("row").nth(2)).toContainText("$63.25");
  await page.goto(`/?account=${accountId}`);
  await expect(attention).not.toContainText("is planned at");
  await expect(page.getByRole("table", { name: "Next 7 days" }).getByRole("row", { name: /E2E Lawn care/ }).first()).toContainText("-$63.25");
  await page.goto("/bills");
  await expect(page.getByRole("row", { name: /E2E Lawn care/ })).toContainText("about $63.25");

  // The past. The chart begins 30 days back with what the bank's transactions say the balance was.
  await page.goto(`/?account=${accountId}`);
  const forecast = page.getByRole("region", { name: "Forecast" });
  await expect(forecast.locator("figcaption")).toContainText("grey is what happened");
  const day = forecast.getByRole("slider", { name: "Day" });
  await day.focus();
  await page.keyboard.press("Home");
  await expect(day).toHaveAttribute("aria-valuetext", `${shown(plusDays(now, -30))}: $3,186.50`);
  for (let i = 0; i < 17; i++) await page.keyboard.press("ArrowRight");
  await expect(forecast.locator(".chart-readout")).toContainText(`${shown(plusDays(now, -13))} $3,058.00 · actual · E2E Lawn care -$62.50`);

  // The Register shows the real transactions above the latest balance, on request.
  await page.goto(`/register?account=${accountId}`);
  await expect(page.locator("tr.past-row")).toHaveCount(0);
  await page.getByRole("link", { name: "Show the past 30 days" }).click();
  await expect(page.locator("tr.past-row")).toHaveCount(3);
  const paid = page.locator("tr.past-row", { hasText: shown(plusDays(now, -13)) });
  await expect(paid).toContainText("E2E Greenthumb Lawn");
  await expect(paid.getByRole("link", { name: "E2E Lawn care" })).toBeVisible();
  await expect(paid).toContainText("-$62.50");
  await expect(paid).toContainText("$3,058.00");
  await page.getByRole("link", { name: "Show earlier (90 days)" }).click();
  await expect(page.locator("tr.past-row")).toHaveCount(4);
  await expect(page.locator("tr.past-row").first()).toContainText("$3,186.50");
  await page.getByRole("link", { name: "Hide the past" }).click();
  await expect(page.locator("tr.past-row")).toHaveCount(0);

  // The Calendar goes back too: the payment sits on the day the bank shows it, with that day's balance.
  await page.goto(`/calendar?account=${accountId}&month=${plusDays(now, -13).slice(0, 7)}`);
  const cell = page.locator(`td[data-date="${plusDays(now, -13)}"]`);
  await expect(cell).toContainText("E2E Lawn care");
  await expect(cell).toContainText("-$62.50");
  await expect(cell).toContainText("$3,058.00");
});

test("the payment routes refuse anonymous callers and unknown transactions", async ({ page, request }) => {
  const id = "00000000-0000-4000-8000-000000000000";
  for (const path of ["match", "decline", "unmatch"]) {
    const anonymous = await request.post(`/api/transactions/${id}/${path}`, { data: {} });
    expect(anonymous.status(), path).toBeGreaterThanOrEqual(401);
    expect(anonymous.status(), path).toBeLessThan(404);
  }
  await signInViaApi(page);
  await page.goto("/transactions");
  const headers = { origin: new URL(page.url()).origin };
  expect((await page.request.post(`/api/transactions/${id}/unmatch`, { headers, data: {} })).status()).toBe(409);
  expect((await page.request.post(`/api/transactions/${id}/match`, { headers, data: { ruleId: id, scheduledOn: null } })).status()).toBe(404);
  expect((await page.request.post(`/api/transactions/${id}/match`, { headers, data: { ruleId: id, householdId: id } })).status()).toBe(400);
});
