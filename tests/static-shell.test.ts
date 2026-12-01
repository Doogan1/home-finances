import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The root layout (and everything it renders) and the login page must not read
// the request. If they do, Next prerenders /login only partially, and a login
// form posted before hydration (script blocked or slow) comes back as a bare RSC
// payload: a blank page instead of the form. The dev server hides this; only
// the production image shows it (tests/auth.e2e.spec.ts, JavaScript off).
const ROOT = path.resolve(import.meta.dirname, "..");
const STATIC_SHELL = [
  "src/app/layout.tsx",
  "src/components/main-nav.tsx",
  "src/components/nav-shell.tsx",
  "src/components/signed-in-as.tsx",
  "src/app/login/page.tsx",
  "src/app/login/provider-sign-in.tsx",
];
const REQUEST_READERS = [
  /from\s+["']next\/headers["']/,
  /from\s+["']next\/server["']/,
  /from\s+["']@\/lib\/auth\/household["']/,
  /from\s+["']@\/lib\/auth\/auth["']/,
  /from\s+["']@\/lib\/config["']/,
  /from\s+["']@\/lib\/db["']/,
  /searchParams/,
];

describe("the static shell", () => {
  it.each(STATIC_SHELL)("%s reads nothing from the request", (file) => {
    const source = readFileSync(path.join(ROOT, file), "utf8");
    const found = REQUEST_READERS.filter((pattern) => pattern.test(source)).map(String);
    expect(found).toEqual([]);
  });
});
