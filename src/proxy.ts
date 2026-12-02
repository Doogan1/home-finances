import { NextResponse, type NextRequest } from "next/server";
import { getSessionCookie } from "better-auth/cookies";
import { decideEntry } from "@/lib/auth/next-path";
import { MANUAL_SIGNIN_COOKIE } from "@/lib/auth/provider";

/**
 * Optimistic gate for visitors with no session cookie, answered with a real
 * HTTP redirect before any page code runs: on to automatic sign-in through the
 * OIDC provider, or to the login page.
 *
 * This only checks that a cookie exists, not that it is valid, so it is a
 * router and NOT the security boundary. Every page, action and route handler
 * still verifies the session on the server (`requireHousehold()`).
 *
 * It reads OIDC_ISSUER directly rather than the validated config: the proxy
 * stays free of server-only and auth code. If the rest of the OIDC settings are
 * missing, the sign-in route finds no provider and sends the visitor to /login.
 *
 * API routes are excluded: they answer 401/403 themselves rather than redirect,
 * and /api/auth and /api/sign-in must stay reachable so people can sign in.
 */
export function proxy(request: NextRequest) {
  const entry = decideEntry({
    hasSession: Boolean(getSessionCookie(request)),
    oidcEnabled: Boolean(process.env.OIDC_ISSUER),
    manual: request.cookies.has(MANUAL_SIGNIN_COOKIE),
  });
  if (entry === "pass") return NextResponse.next();

  const target = request.nextUrl.clone();
  target.search = "";
  if (entry === "auto") {
    target.pathname = "/api/sign-in/auto";
    target.searchParams.set("next", `${request.nextUrl.pathname}${request.nextUrl.search}`);
  } else {
    target.pathname = "/login";
  }
  return NextResponse.redirect(target);
}

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico|login).*)"],
};
