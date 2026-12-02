import { expect, test } from "@playwright/test";
import { signInViaApi } from "./e2e/helpers";

// The read-only People page and "Signed in as" in the navigation, against the
// throwaway e2e household (one owner with a password, no Tailscale login).

test("the People page lists the signed-in owner with a password and no login", async ({ page }) => {
  await signInViaApi(page);
  await page.goto("/people");

  await expect(page.getByRole("heading", { level: 1, name: "People" })).toBeVisible();
  const person = page.locator("li.card", { hasText: "E2E Tester" });
  await expect(person.getByRole("heading")).toHaveText("E2E Tester Owner");
  await expect(person.getByText(process.env.E2E_EMAIL!)).toBeVisible();
  await expect(person.locator(".chip")).toHaveText(["Password"]);
  await expect(page.getByText(/use the users command on the server/)).toBeVisible();

  // Password hashes are Argon2id; none may reach the browser, in the markup or
  // the streamed component payload.
  expect(await page.content()).not.toContain("$argon2");
});

test("the navigation links to People and says who is signed in", async ({ page }) => {
  await signInViaApi(page);
  await page.goto("/accounts");
  const nav = page.getByRole("navigation", { name: "Main" });

  await expect(nav.getByText("Signed in as E2E Tester")).toBeVisible();
  await nav.getByRole("link", { name: "People" }).click();
  await expect(page).toHaveURL(/\/people$/);
  await expect(nav.getByRole("link", { name: "People" })).toHaveAttribute("aria-current", "page");
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("More shows who is signed in above Sign out", async ({ page }) => {
    await signInViaApi(page);
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "Main" });

    await expect(nav.getByText("Signed in as E2E Tester")).toBeHidden();
    await nav.getByRole("button", { name: "More" }).click();
    await expect(nav.getByText("Signed in as E2E Tester")).toBeVisible();
    await expect(nav.getByRole("button", { name: "Sign out" })).toBeVisible();
  });
});
