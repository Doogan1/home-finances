import { expect, test } from "@playwright/test";
import { signInViaApi } from "./e2e/helpers";

// Runs after connections.e2e.spec.ts in the same throwaway household (workers: 1,
// files in name order). The forecast starts from the real today, so every date
// here is worked out from it, in the household's time zone.

const ZONE = "America/New_York";
const today = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const plusDays = (iso: string, days: number) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const shown = (iso: string) =>
  new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));

test("Home shows each account's forecast, what needs attention and the next 7 days", async ({ page }) => {
  await signInViaApi(page);
  await page.goto("/");
  const headers = { origin: new URL(page.url()).origin };
  const post = (url: string, data: unknown) => page.request.post(url, { headers, data });

  expect((await post("/api/household/time-zone", { timeZone: ZONE })).ok()).toBe(true);
  const create = async (data: Record<string, unknown>) => {
    const response = await post("/api/accounts", data);
    expect(response.status()).toBe(201);
    return ((await response.json()) as { id: string }).id;
  };
  const spend = await create({ name: "E2E Home Spend", kind: "checking", cushion: "1,500" });
  const savings = await create({ name: "E2E Home Savings", kind: "savings" });
  const card = await create({ name: "E2E Home Card", kind: "credit_card" });

  const now = today();
  const balances = await post("/api/balances", {
    asOfDate: now,
    entries: [
      { accountId: spend, balance: "2,000" },
      { accountId: savings, balance: "500" },
    ],
  });
  expect(balances.ok()).toBe(true);

  const rule = async (data: Record<string, unknown>) => expect((await post("/api/rules", data)).status()).toBe(201);
  // Every week from two days from now: $1,000, 70% to Spend and the rest to Savings.
  await rule({
    kind: "INCOME",
    name: "E2E Home Paycheck",
    amount: "1,000",
    schedule: { recurrence: "WEEKLY", interval: 1, anchorDate: plusDays(now, 2) },
    allocations: [
      { accountId: spend, mode: "PERCENT", value: "70" },
      { accountId: savings, mode: "REMAINDER" },
    ],
  });
  // Five days from now Spend drops to $2,000 + $700 - $2,500 = $200, below its $1,500 cushion.
  await rule({
    kind: "BILL",
    name: "E2E Home Big bill",
    amount: "2,500",
    schedule: { recurrence: "ONCE", anchorDate: plusDays(now, 5) },
    allocations: [{ accountId: spend, mode: "REMAINDER" }],
  });
  // Paid from a card, so no cash moves and it is not in the next 7 days.
  await rule({
    kind: "BILL",
    name: "E2E Home Card bill",
    amount: "50",
    schedule: { recurrence: "ONCE", anchorDate: plusDays(now, 3) },
    allocations: [{ accountId: card, mode: "REMAINDER" }],
  });

  await page.goto(`/?account=${spend}`);
  const forecast = page.getByRole("region", { name: "Forecast" });
  await expect(forecast.getByRole("img", { name: /^E2E Home Spend: end-of-day balance/ })).toBeVisible();
  await expect(forecast.locator("figcaption")).toContainText(`Lowest $200.00 on ${shown(plusDays(now, 5))}`);
  await expect(forecast.locator("figcaption")).toContainText("cushion $1,500.00");

  // The chart has a dollar scale, and a day can be read with the keyboard or by pointing.
  await expect(forecast.locator(".chart-axis")).toContainText("$2k");
  const day = forecast.getByRole("slider", { name: "Day" });
  await day.focus();
  await page.keyboard.press("ArrowRight");
  await expect(day).toHaveAttribute("aria-valuetext", `${shown(now)}: $2,000.00`);
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowRight");
  const readout = forecast.locator(".chart-readout");
  await expect(readout).toContainText(`${shown(plusDays(now, 5))} $200.00`);
  await expect(readout).toContainText("E2E Home Big bill -$2,500.00");
  await day.click({ position: { x: 3, y: 20 } });
  await expect(readout).toContainText(`${shown(now)} $2,000.00`);

  const attention = page.getByRole("region", { name: "Needs attention" });
  await expect(attention).toContainText(`E2E Home Spend goes below its cushion on ${shown(plusDays(now, 5))}`);
  // The big bill is paid by hand, so it is listed until it is paid; "I paid it" takes it off (a paid bill still counts ahead).
  const big = attention.getByRole("listitem").filter({ hasText: "Pay soon: E2E Home Big bill" });
  await expect(big).toContainText(`$2,500.00 from E2E Home Spend, due ${shown(plusDays(now, 5))}`);
  await big.getByRole("button", { name: "I paid it" }).click();
  await expect(big).toHaveCount(0);
  await expect(forecast.locator("figcaption")).toContainText(`Lowest $200.00 on ${shown(plusDays(now, 5))}`);
  // A seeded bank waits for a new sign-in: Home says so and links to fix it.
  const signIn = attention.getByRole("listitem").filter({ hasText: "E2E Needs Sign-in Bank needs you to sign in again" });
  await expect(signIn.getByRole("link", { name: "Reconnect" })).toHaveAttribute("href", "/connections");

  const next = page.getByRole("table", { name: "Next 7 days" });
  const paycheck = next.getByRole("row", { name: /E2E Home Paycheck/ });
  await expect(paycheck).toContainText(shown(plusDays(now, 2)));
  await expect(paycheck).toContainText("E2E Home Spend +$700.00 · E2E Home Savings +$300.00");
  await expect(paycheck).toContainText("+$1,000.00");
  await expect(next.getByRole("row", { name: /E2E Home Big bill/ })).toContainText("-$2,500.00");
  await expect(next.getByRole("row", { name: /E2E Home Card bill/ })).toHaveCount(0);

  await forecast.getByRole("navigation", { name: "Accounts in the forecast" }).getByRole("link", { name: "E2E Home Savings" }).click();
  await expect(page).toHaveURL(new RegExp(`account=${savings}$`));
  await expect(forecast.getByRole("img", { name: /^E2E Home Savings: end-of-day balance/ })).toBeVisible();
  await expect(forecast.locator("figcaption")).toContainText(`Lowest $500.00 on ${shown(now)}`);

  // Further ahead: the chart opens on three months and reaches a year; the figures above keep their 90 days.
  await page.goto(`/?account=${spend}`);
  const caption = forecast.locator("figcaption");
  const ranges = forecast.getByRole("group", { name: "How far ahead" });
  const zoom = forecast.getByRole("group", { name: "Zoom and move" });
  await expect(ranges.getByRole("button", { name: "3 months" })).toHaveAttribute("aria-pressed", "true");
  await expect(caption).toContainText(`${shown(now)} to ${shown(plusDays(now, 89))}`);
  await ranges.getByRole("button", { name: "1 year" }).click();
  await expect(caption).toContainText(`${shown(now)} to ${shown(plusDays(now, 364))}`);
  await expect(caption).toContainText(`Lowest $200.00 on ${shown(plusDays(now, 5))}`);
  await expect(zoom.getByRole("button", { name: "Zoom out" })).toBeDisabled();
  await expect(zoom.getByRole("button", { name: "Later" })).toBeDisabled();

  // Zoom in about the middle (a year becomes 243 days), then move, by button and by keyboard.
  await zoom.getByRole("button", { name: "Zoom in" }).click();
  await expect(caption).toContainText(`${shown(plusDays(now, 61))} to ${shown(plusDays(now, 303))}`);
  await expect(ranges.getByRole("button", { name: "1 year" })).toHaveAttribute("aria-pressed", "false");
  await zoom.getByRole("button", { name: "Later" }).click();
  await expect(caption).toContainText(`${shown(plusDays(now, 122))} to ${shown(plusDays(now, 364))}`);
  await day.focus();
  await page.keyboard.press("Home");
  await expect(day).toHaveAttribute("aria-valuetext", `${shown(now)}: $2,000.00`);
  await expect(caption).toContainText(`${shown(now)} to ${shown(plusDays(now, 242))}`);
  await page.keyboard.press("-");
  await expect(caption).toContainText(`${shown(now)} to ${shown(plusDays(now, 364))}`);
  // Ctrl+scroll zooms too, and plain scrolling is left to the page.
  await day.hover();
  await page.mouse.wheel(0, -200);
  await expect(caption).toContainText(`${shown(now)} to ${shown(plusDays(now, 364))}`);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -100);
  await page.keyboard.up("Control");
  await expect(caption).not.toContainText(`to ${shown(plusDays(now, 364))}`);
  await ranges.getByRole("button", { name: "6 months" }).click();
  await expect(caption).toContainText(`${shown(now)} to ${shown(plusDays(now, 181))}`);

  // Two fingers pinch to zoom: spreading from a fifth of the width to three fifths shows a third as many days, about the middle.
  const touch = await page.context().newCDPSession(page);
  await touch.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  const box = await day.boundingBox();
  if (!box) throw new Error("the chart has no box");
  const fingers = (left: number, right: number) => [left, right].map((at, id) => ({ x: box.x + box.width * at, y: box.y + box.height / 2, id }));
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: fingers(0.4, 0.6) });
  await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: fingers(0.2, 0.8) });
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect(caption).toContainText(`${shown(plusDays(now, 61))} to ${shown(plusDays(now, 121))}`);
  await touch.send("Emulation.setTouchEmulationEnabled", { enabled: false });
  await touch.detach();

  // Every account on one chart, with a total and a legend that hides and shows lines.
  await forecast.getByRole("navigation", { name: "Accounts in the forecast" }).getByRole("link", { name: "All accounts" }).click();
  await expect(page).toHaveURL(/account=all$/);
  await expect(forecast.getByRole("img", { name: /^All accounts: end-of-day balance/ })).toBeVisible();
  await expect(forecast).toContainText("All accounts, end of today");
  const legend = forecast.getByRole("list", { name: "Lines" });
  const savingsLine = legend.getByRole("button", { name: "E2E Home Savings" });
  await expect(savingsLine).toHaveAttribute("aria-pressed", "true");
  await expect(legend.getByRole("button", { name: "Total" })).toHaveAttribute("aria-pressed", "true");
  await expect(forecast.locator("path.chart-total")).toHaveCount(1);
  await day.focus();
  await page.keyboard.press("ArrowRight");
  await expect(day).toHaveAttribute("aria-valuetext", new RegExp(`^${shown(now)}: `));
  await expect(day).toHaveAttribute("aria-valuetext", /E2E Home Spend \$2,000\.00.*E2E Home Savings \$500\.00.*Total \$[\d,]+\.\d\d$/);
  await savingsLine.click();
  await expect(savingsLine).toHaveAttribute("aria-pressed", "false");
  await expect(day).not.toHaveAttribute("aria-valuetext", /E2E Home Savings/);
  await expect(day).toHaveAttribute("aria-valuetext", /E2E Home Spend \$2,000\.00/);
  await savingsLine.click();
  await expect(day).toHaveAttribute("aria-valuetext", /E2E Home Savings \$500\.00/);
});

test("a manual bill is listed on Home until it is marked autopay on Bills & income", async ({ page }) => {
  await signInViaApi(page);
  await page.goto("/");
  const headers = { origin: new URL(page.url()).origin };
  const post = (url: string, data: unknown) => page.request.post(url, { headers, data });
  expect((await post("/api/household/time-zone", { timeZone: ZONE })).ok()).toBe(true);
  const created = await post("/api/accounts", { name: "E2E Pay Spend", kind: "checking" });
  expect(created.status()).toBe(201);
  const spend = ((await created.json()) as { id: string }).id;
  const now = today();
  expect((await post("/api/balances", { asOfDate: now, entries: [{ accountId: spend, balance: "900" }] })).ok()).toBe(true);
  const water = await post("/api/rules", {
    kind: "BILL",
    name: "E2E Pay Water",
    amount: "40",
    schedule: { recurrence: "ONCE", anchorDate: plusDays(now, 10) },
    allocations: [{ accountId: spend, mode: "REMAINDER" }],
  });
  expect(water.status()).toBe(201);

  await page.goto("/");
  const attention = page.getByRole("region", { name: "Needs attention" });
  await expect(attention).toContainText(`Pay soon: E2E Pay Water, $40.00 from E2E Pay Spend, due ${shown(plusDays(now, 10))}`);

  await page.goto("/bills");
  const toggle = page.getByRole("button", { name: "E2E Pay Water is paid by autopay" });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(toggle).toHaveText("Manual");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(toggle).toHaveText("Autopay");

  await page.goto("/");
  await expect(page.getByRole("region", { name: "Needs attention" })).not.toContainText("E2E Pay Water");
});
