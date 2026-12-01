import "server-only";
import type { Auth } from "./auth";
import { safeNextPath } from "./next-path";
import { shouldUseSecureCookies } from "./origin";
import { MANUAL_SIGNIN_COOKIE, OIDC_PROVIDER_ID } from "./provider";

type Deps = {
  /** null when OIDC is not configured. */
  auth: Auth | null;
  appUrl: string;
};

/**
 * GET /api/sign-in/auto?next=<path>[&retry=1]: starts Better Auth's OIDC
 * redirect flow (it mints the state, nonce and PKCE verifier and keeps them in
 * its own cookie) and sends the browser to the issuer. tsidp recognises the
 * tailnet user and redirects straight back to /api/auth/callback/oidc, which
 * sets the session and lands on `next`.
 *
 * Every outcome is a redirect: the proxy sends people here before any page
 * renders, so there is nothing to show. Failures go to the login page, which
 * never starts a sign-in by itself, so a broken issuer cannot cause a loop.
 *
 * Kept apart from the route file so it can be tested without Next's request
 * context.
 */
export async function startAutoSignIn({ auth, appUrl }: Deps, request: Request): Promise<Response> {
  if (!auth) return redirect(new URL("/login", appUrl).toString());

  const url = new URL(request.url);
  const headers = new Headers();
  // The "Sign in with ..." button on the login page: the person chose to sign
  // in through the issuer again, so stop treating this browser as signed out.
  if (url.searchParams.get("retry") === "1") {
    const secure = shouldUseSecureCookies(appUrl) ? "; Secure" : "";
    headers.append("set-cookie", `${MANUAL_SIGNIN_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure}`);
  }

  try {
    const response = await auth.api.signInSocial({
      body: {
        provider: OIDC_PROVIDER_ID,
        callbackURL: safeNextPath(url.searchParams.get("next")),
        errorCallbackURL: "/login",
        // Sign-up is disabled, so this is never used; set so a misconfiguration
        // could not land a new account anywhere but the login page.
        newUserCallbackURL: "/login",
      },
      headers: request.headers,
      asResponse: true,
    });
    // When discovery fails (issuer down or unreachable) Better Auth has no
    // provider to use and answers 404 "Provider not found".
    if (!response.ok) return unavailable(appUrl, headers);

    const { url: authorizeUrl } = (await response.json()) as { url?: unknown };
    if (typeof authorizeUrl !== "string" || !authorizeUrl) return unavailable(appUrl, headers);

    for (const cookie of response.headers.getSetCookie()) headers.append("set-cookie", cookie);
    return redirect(authorizeUrl, headers);
  } catch {
    // Anything unexpected. The detail is not useful to the visitor and may name
    // internals, so it is not passed on.
    return unavailable(appUrl, headers);
  }
}

function unavailable(appUrl: string, headers: Headers): Response {
  return redirect(new URL("/login?error=unavailable", appUrl).toString(), headers);
}

function redirect(location: string, headers = new Headers()): Response {
  headers.set("location", location);
  // A sign-in redirect carries one-time state; it must never be cached.
  headers.set("cache-control", "no-store");
  return new Response(null, { status: 302, headers });
}
