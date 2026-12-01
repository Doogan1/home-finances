import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MANUAL_SIGNIN_COOKIE } from "@/lib/auth/provider";
import { proxy } from "@/proxy";

// The proxy only routes a visitor with no session cookie; requireHousehold()
// on the server remains the security boundary.

const SESSION = "better-auth.session_token=abc.def";

function visit(path: string, cookie = ""): Response {
  return proxy(new NextRequest(`http://localhost:3000${path}`, { headers: cookie ? { cookie } : {} }));
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("proxy", () => {
  it("lets a request with a session cookie through", () => {
    vi.stubEnv("OIDC_ISSUER", "https://idp.example.test");

    const response = visit("/bills", SESSION);

    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it("starts automatic sign-in, keeping the page and its query", () => {
    vi.stubEnv("OIDC_ISSUER", "https://idp.example.test");

    const response = visit("/bills?month=2026-12");

    expect(response.status).toBe(307);
    const location = new URL(response.headers.get("location")!);
    expect(location.origin).toBe("http://localhost:3000");
    expect(location.pathname).toBe("/api/sign-in/auto");
    expect([...location.searchParams]).toEqual([["next", "/bills?month=2026-12"]]);
  });

  it("sends a browser that signed out to the login page instead", () => {
    vi.stubEnv("OIDC_ISSUER", "https://idp.example.test");

    const response = visit("/bills", `${MANUAL_SIGNIN_COOKIE}=1`);

    expect(new URL(response.headers.get("location")!).toString()).toBe("http://localhost:3000/login");
  });

  it("sends everyone to the login page when OIDC is not configured", () => {
    vi.stubEnv("OIDC_ISSUER", "");

    const response = visit("/bills?month=2026-12");

    expect(new URL(response.headers.get("location")!).toString()).toBe("http://localhost:3000/login");
  });
});
