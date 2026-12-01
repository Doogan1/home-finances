import type { Metadata } from "next";
import { Suspense } from "react";
import { getServerConfig } from "@/lib/config";
import { LoginForm } from "./login-form";
import { signInMessage } from "./sign-in-messages";

export const metadata: Metadata = { title: "Sign in · Home Finances" };

type SearchParams = Promise<{ error?: string | string[] }>;

// Same default as the config, for the one case it does not cover: an error
// code in the URL on a server without OIDC (an old link, or a typed URL).
const DEFAULT_PROVIDER_NAME = "Tailscale";

// The heading, note and form are static and prerendered. Only the provider
// part reads the request (the ?error= the issuer's callback sends back), so it
// streams in behind its own boundary.
export default function LoginPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <main className="sign-in">
      <h1>Sign in</h1>
      <p className="muted">Home Finances is private to one household. Accounts are created by the household owner.</p>
      <Suspense fallback={null}>
        <ProviderSignIn searchParams={searchParams} />
      </Suspense>
      <LoginForm />
    </main>
  );
}

async function ProviderSignIn({ searchParams }: { searchParams: SearchParams }) {
  const { error } = await searchParams;
  const oidc = getServerConfig().oidc;
  const message = signInMessage(typeof error === "string" ? error : null, oidc?.providerName ?? DEFAULT_PROVIDER_NAME);

  return (
    <>
      {message && (
        <p role="alert" className="notice notice-error">
          {message}
        </p>
      )}
      {oidc && (
        // A plain link, not a fetch or client navigation: the browser then marks
        // the request Sec-Fetch-Site: same-origin, which is what lets the sign-in
        // route clear the signed-out marker for this browser.
        <p className="sign-in-provider">
          <a className="button button-primary" href="/api/sign-in/auto?retry=1">
            Sign in with {oidc.providerName}
          </a>
        </p>
      )}
    </>
  );
}
