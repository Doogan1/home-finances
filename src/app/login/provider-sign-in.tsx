"use client";

import { useEffect, useState } from "react";
import { signInMessage } from "./sign-in-messages";

// Same default as the config, for the one case it does not cover: an error
// code in the URL on a server without OIDC (an old link, or a typed URL).
const DEFAULT_PROVIDER_NAME = "Tailscale";

type Options = { providerName: string | null };

/**
 * The OIDC part of the login page: the message for a failed provider sign-in
 * (/login?error=<code>) and the "Sign in with …" link. Rendered only in the
 * browser, after mount, so the page itself stays fully static (see page.tsx).
 * Renders nothing before then, and nothing at all without JavaScript, where the
 * password form is the way in.
 */
export function ProviderSignIn() {
  const [state, setState] = useState<{ error: string | null; providerName: string | null } | null>(null);

  useEffect(() => {
    const error = new URLSearchParams(window.location.search).get("error");
    let cancelled = false;
    fetch("/api/sign-in/options", { cache: "no-store" })
      .then((response) => (response.ok ? (response.json() as Promise<Options>) : { providerName: null }))
      .catch((): Options => ({ providerName: null }))
      .then(({ providerName }) => {
        if (!cancelled) setState({ error, providerName });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!state) return null;
  const message = signInMessage(state.error, state.providerName ?? DEFAULT_PROVIDER_NAME);

  return (
    <>
      {message && (
        <p role="alert" className="notice notice-error">
          {message}
        </p>
      )}
      {state.providerName && (
        // A plain link, not a fetch or client navigation: the browser then marks
        // the request Sec-Fetch-Site: same-origin, which is what lets the sign-in
        // route clear the signed-out marker for this browser.
        <p className="sign-in-provider">
          <a className="button button-primary" href="/api/sign-in/auto?retry=1">
            Sign in with {state.providerName}
          </a>
        </p>
      )}
    </>
  );
}
