import { defineConfig, devices } from "@playwright/test";

/**
 * Browser tests run from the host against the app that `docker compose up`
 * publishes on http://localhost:3000. They create a labelled throwaway user in
 * the development database (via the app container) and delete it afterwards.
 * Run them with `npm run test:e2e` while the stack is up.
 */
export default defineConfig({
  testDir: "tests",
  testMatch: "**/*.e2e.spec.ts",
  globalSetup: "./tests/e2e/global-setup.ts",
  // One shared user and one shared sign-in throttle: run in order, one at a time.
  fullyParallel: false,
  workers: 1,
  // On GitHub, the dev server compiles each page on its first visit, which can outlast
  // a test's wait on a slow runner. One rerun there; Playwright still reports it as flaky.
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000",
    // Only for testing the HTTPS setup with a throwaway self-signed certificate.
    ignoreHTTPSErrors: process.env.E2E_IGNORE_HTTPS_ERRORS === "1",
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
