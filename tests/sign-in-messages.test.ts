import { describe, expect, it } from "vitest";
import { signInMessage } from "@/app/login/sign-in-messages";

// What the login page says after a sign-in through the OIDC issuer comes back
// with ?error=<code>. Better Auth's codes are internal; people see plain words.

const NOT_SET_UP = "Your Tailscale account isn't set up for Home Finances. Ask the person who runs it to link it.";

describe("signInMessage", () => {
  it.each(["signup_disabled", "account_not_linked", "account not linked", "unable_to_link_account"])(
    "says the account is not set up for %s",
    (code) => {
      expect(signInMessage(code, "Tailscale")).toBe(NOT_SET_UP);
    },
  );

  it("says sign-in is unavailable when the issuer could not be reached", () => {
    expect(signInMessage("unavailable", "Tailscale")).toBe(
      "Tailscale sign-in isn't available right now. Use your password.",
    );
  });

  it.each(["state_mismatch", "unable_to_get_user_info", "something new"])("gives a generic failure for %s", (code) => {
    expect(signInMessage(code, "Tailscale")).toBe("Tailscale sign-in didn't work. Try again or use your password.");
  });

  it.each([null, ""])("says nothing for %j", (code) => {
    expect(signInMessage(code, "Tailscale")).toBeNull();
  });

  it("names the configured provider", () => {
    expect(signInMessage("signup_disabled", "Work SSO")).toBe(
      "Your Work SSO account isn't set up for Home Finances. Ask the person who runs it to link it.",
    );
    expect(signInMessage("unavailable", "Work SSO")).toBe("Work SSO sign-in isn't available right now. Use your password.");
    expect(signInMessage("x", "Work SSO")).toBe("Work SSO sign-in didn't work. Try again or use your password.");
  });
});
