/**
 * Constants shared by the app and the `users` command. No "server-only" import:
 * the command runs under plain tsx.
 */

/** Better Auth provider id for Tailscale sign-in (generic OIDC). */
export const OIDC_PROVIDER_ID = "oidc";

/** Better Auth provider id for email and password sign-in. */
export const CREDENTIAL_PROVIDER_ID = "credential";

/** Set on sign-out, so that browser is not signed straight back in; a Tailscale sign-in clears it. */
export const MANUAL_SIGNIN_COOKIE = "hf_manual_signin";

const LOGIN_SHAPE = /^[^\s@]+@[^\s@]+$/;

/** A Tailscale login is compared case-insensitively, so it is stored lower-cased. */
export function normalizeLogin(login: string): string {
  const value = login.trim().toLowerCase();
  if (!LOGIN_SHAPE.test(value)) throw new Error("A Tailscale login looks like name@domain");
  return value;
}
