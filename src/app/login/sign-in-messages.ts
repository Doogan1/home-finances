/**
 * What the login page says when sign-in through the OIDC issuer comes back as
 * /login?error=<code>. The codes come from Better Auth's callback (and our own
 * `unavailable` from /api/sign-in/auto); they are internal, so people see one
 * of three plain messages instead. Pure, so it can be tested without a page.
 */

// Every way Better Auth says "this login is not linked to anyone here": sign-up
// is disabled, so an unknown login is refused as a sign-up, and implicit
// linking by email is off, so a known email is refused as "not linked". The
// spaced form is how Better Auth phrases it internally before the redirect.
const NOT_LINKED = new Set(["signup_disabled", "account_not_linked", "account not linked", "unable_to_link_account"]);

export function signInMessage(error: string | null, providerName: string): string | null {
  if (!error) return null;
  if (NOT_LINKED.has(error)) {
    return `Your ${providerName} account isn't set up for Home Finances. Ask the person who runs it to link it.`;
  }
  if (error === "unavailable") return `${providerName} sign-in isn't available right now. Use your password.`;
  return `${providerName} sign-in didn't work. Try again or use your password.`;
}
