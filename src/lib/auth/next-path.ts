/**
 * Where a visitor goes after signing in, and how the proxy routes a visitor.
 * Pure and dependency-free: the proxy imports this and must stay light.
 */

// Browsers drop tabs and newlines from URLs, so "/\t/evil" would become
// "//evil"; any control character is refused rather than reasoned about.
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

/**
 * `value` when it is a path on this site, otherwise "/". Anything a browser
 * could read as another origin (`//host`, `/\host`, `https://host`) is refused,
 * so the sign-in redirect can never be turned into an open redirect.
 */
export function safeNextPath(value: string | null): string {
  if (!value || !value.startsWith("/") || value.startsWith("//")) return "/";
  if (value.includes("\\") || CONTROL_CHARACTERS.test(value)) return "/";
  return value;
}

export type Entry = "pass" | "auto" | "login";

/**
 * A page request with a session cookie passes. Without one, a browser is signed
 * in automatically through the OIDC provider unless it signed out (the manual
 * sign-in cookie), in which case it gets the login page like everyone does
 * when OIDC is off.
 */
export function decideEntry({
  hasSession,
  oidcEnabled,
  manual,
}: {
  hasSession: boolean;
  oidcEnabled: boolean;
  manual: boolean;
}): Entry {
  if (hasSession) return "pass";
  return oidcEnabled && !manual ? "auto" : "login";
}
