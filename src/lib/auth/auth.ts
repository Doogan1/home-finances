import "server-only";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import type { PrismaClient } from "@/generated/prisma/client";
import { getServerConfig, type ServerConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, hashPassword, verifyPassword } from "./password";
import { shouldUseSecureCookies } from "./origin";
import { MANUAL_SIGNIN_COOKIE, OIDC_PROVIDER_ID, normalizeLogin } from "./provider";

const SESSION_LIFETIME_SECONDS = 60 * 60 * 24 * 7; // 7 days
const SESSION_REFRESH_SECONDS = 60 * 60 * 24; // extend at most once a day

// Sign-in attempts allowed per window. Together with the shared bucket below
// this caps password guessing at a handful of tries a minute.
const SIGN_IN_WINDOW_SECONDS = 60;
const SIGN_IN_MAX_ATTEMPTS = 5;

type AuthDeps = { db: PrismaClient; secret: string; baseURL: string; oidc?: ServerConfig["oidc"] };

/**
 * The key an OIDC sign-in is matched on: the ID token's `email` claim (the
 * Tailscale login), lower-cased as `users link` stores it. A missing or
 * malformed login gives "", which Better Auth rejects, so sign-in fails closed.
 *
 * tsidp makes GitHub and passkey logins look like addresses by appending its
 * own host: `user@github` arrives as `user@github.idp.<tailnet>.ts.net`. Only
 * that exact suffix, naming this issuer, is removed, giving back the login the
 * admin console shows.
 */
function loginSubject(email: unknown, issuerHost: string): string {
  try {
    const login = normalizeLogin(typeof email === "string" ? email : "");
    const match = /^([^@]+@(?:github|passkey))\.(.+)$/.exec(login);
    return match && match[2] === issuerHost ? match[1] : login;
  } catch {
    return "";
  }
}

/** Endpoints that would otherwise accept an ID token straight from the browser. */
const ID_TOKEN_ENDPOINTS = new Set(["/sign-in/social", "/link-social"]);

/**
 * The only way in through a provider is the redirect flow, where Better Auth
 * mints the nonce. A posted ID token carries a nonce the caller chose, so a
 * leaked token could be replayed for a session; refuse such bodies outright.
 */
const rejectPostedIdTokens = createAuthMiddleware(async (ctx) => {
  if (!ID_TOKEN_ENDPOINTS.has(ctx.path)) return;
  const body: unknown = ctx.body;
  if (body && typeof body === "object" && "idToken" in body) {
    throw new APIError("BAD_REQUEST", { message: "Invalid request" });
  }
});

const MANUAL_SIGNIN_MAX_AGE_SECONDS = 60 * 60 * 24 * 30; // 30 days

/**
 * Keeps automatic sign-in from undoing a sign-out. Signing out marks the
 * browser, and the proxy then sends it to the login page instead of the
 * issuer; a successful sign-in through the issuer (the login page's button)
 * removes the mark; a callback that made no session leaves it alone.
 *
 * After hooks also run when the endpoint threw. Better Auth's callback always
 * ends in a 302 APIError (success or not), so `newSession` is what tells them
 * apart. Any other error leaves the mark alone; a cross-site sign-out never
 * gets here (the router refuses it before hooks run).
 */
function manualSignInMarker(secure: boolean) {
  return createAuthMiddleware(async (ctx) => {
    const returned = ctx.context.returned;
    if (returned instanceof APIError && returned.statusCode !== 302) return;

    if (ctx.path === "/sign-out") {
      ctx.setCookie(MANUAL_SIGNIN_COOKIE, "1", {
        httpOnly: true,
        sameSite: "lax",
        secure,
        path: "/",
        maxAge: MANUAL_SIGNIN_MAX_AGE_SECONDS,
      });
    } else if (ctx.path === "/callback/:id" && ctx.context.newSession) {
      ctx.setCookie(MANUAL_SIGNIN_COOKIE, "", { httpOnly: true, sameSite: "lax", secure, path: "/", maxAge: 0 });
    }
  });
}

/**
 * Sign-in through an OIDC issuer such as Tailscale's tsidp. Register the
 * callback `${APP_URL}/api/auth/callback/oidc` with the issuer.
 */
function oidcPlugin(oidc: NonNullable<ServerConfig["oidc"]>) {
  const issuerHost = new URL(oidc.issuer).hostname.toLowerCase();
  return genericOAuth({
    config: [
      {
        providerId: OIDC_PROVIDER_ID,
        name: oidc.providerName,
        discoveryUrl: `${oidc.issuer}/.well-known/openid-configuration`,
        clientId: oidc.clientId,
        clientSecret: oidc.clientSecret,
        scopes: ["openid", "email", "profile"],
        pkce: true,
        // Never fall back to trusting an unverified token if discovery is
        // incomplete: identity comes from ID-token claims.
        requireIdTokenVerification: true,
        // Only people linked with `users link` may sign in.
        disableSignUp: true,
        // The link is the login name, not the numeric `sub`: it is what the owner
        // sees in the Tailscale admin console and types into `users link`.
        accountSubject: ({ profile }) => loginSubject(profile.email, issuerHost),
      },
    ],
  });
}

/**
 * The one place authentication is configured. See docs/auth.md for why Better
 * Auth was chosen and what each setting is for.
 */
export function createAuth({ db, secret, baseURL, oidc }: AuthDeps) {
  const secure = shouldUseSecureCookies(baseURL);

  return betterAuth({
    appName: "Home Finances",
    baseURL,
    secret,
    database: prismaAdapter(db, { provider: "postgresql" }),

    // Cross-origin requests to /api/auth/* are rejected unless they come from
    // the app's own origin (this is the CSRF defence for the auth routes).
    trustedOrigins: [new URL(baseURL).origin],

    emailAndPassword: {
      enabled: true,
      // Closed registration: nobody can create an account over HTTP. Users are
      // created only by the bootstrap CLI (scripts/bootstrap-user.mts).
      disableSignUp: true,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      maxPasswordLength: MAX_PASSWORD_LENGTH,
      password: { hash: hashPassword, verify: verifyPassword },
    },

    account: {
      // Our bank "Account" model owns that name; the credential table is
      // AuthAccount.
      modelName: "authAccount",
      // Provider access and refresh tokens are stored encrypted with the auth
      // secret.
      encryptOAuthTokens: true,
      // Links are made only by the owner, with `users link`. `enabled: false`
      // stops a signed-in person linking their own login through
      // /link-social; `disableImplicitLinking` stops a provider login
      // attaching itself to someone who merely has the same email.
      // Already-linked logins still sign in.
      accountLinking: { enabled: false, disableImplicitLinking: true },
    },

    session: {
      expiresIn: SESSION_LIFETIME_SECONDS,
      updateAge: SESSION_REFRESH_SECONDS,
    },

    advanced: {
      // Spelled out on purpose: Better Auth skips its origin check by default
      // when NODE_ENV is "test", so relying on the default would let a
      // misconfigured environment silently turn CSRF protection off.
      disableCSRFCheck: false,
      disableOriginCheck: false,
      useSecureCookies: secure,
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax", secure },
      // Primary keys in our schema are UUID columns.
      database: { generateId: "uuid" },
      // Do not trust X-Forwarded-For: anyone who can reach the app directly
      // could rotate it to dodge throttling. With no trusted client address all
      // sign-in attempts share one counter, which is the right model for a
      // single-household app. Revisit when a trusted reverse proxy is added.
      ipAddress: { ipAddressHeaders: [] },
    },

    rateLimit: {
      enabled: true,
      // In the database so counters survive restarts and are shared by
      // instances; see the RateLimit model.
      storage: "database",
      window: 60,
      max: 100,
      customRules: {
        "/sign-in/email": { window: SIGN_IN_WINDOW_SECONDS, max: SIGN_IN_MAX_ATTEMPTS },
      },
    },

    // The sign-out marker only matters when automatic sign-in exists; without
    // OIDC, sign-out behaves exactly as stock Better Auth.
    hooks: { before: rejectPostedIdTokens, ...(oidc ? { after: manualSignInMarker(secure) } : {}) },

    // nextCookies must be last: lets sign-in/out set cookies when called from
    // Server Actions.
    plugins: [...(oidc ? [oidcPlugin(oidc)] : []), nextCookies()],
  });
}

export type Auth = ReturnType<typeof createAuth>;

// Kept on globalThis for the same reason as the Prisma client (see db.ts):
// dev-mode hot reloads re-evaluate modules but must not rebuild the instance.
const globalForAuth = globalThis as unknown as { homeFinancesAuth?: Auth };

/** The process-wide auth instance, built lazily from validated config. */
export function getAuth(): Auth {
  if (!globalForAuth.homeFinancesAuth) {
    const config = getServerConfig();
    globalForAuth.homeFinancesAuth = createAuth({
      db: getDb(),
      secret: config.authSecret,
      baseURL: config.appUrl,
      oidc: config.oidc,
    });
  }
  return globalForAuth.homeFinancesAuth;
}
