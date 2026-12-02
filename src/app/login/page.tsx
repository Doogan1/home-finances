import type { Metadata } from "next";
import { LoginForm } from "./login-form";
import { ProviderSignIn } from "./provider-sign-in";

export const metadata: Metadata = { title: "Sign in · Home Finances" };

// Fully static and prerendered: nothing here reads the request. That matters for
// a form submitted before hydration (script blocked or slow): the browser POSTs
// to /login, and only a fully static page answers that with the whole HTML
// page; a partially prerendered one answers with a bare RSC payload and the
// visitor sees a blank page. The one request-dependent part (the ?error= the
// issuer's callback sends back, and whether OIDC is on) is filled in by
// ProviderSignIn in the browser after mount.
export default function LoginPage() {
  return (
    <main className="sign-in">
      <h1>Sign in</h1>
      <p className="muted">Home Finances is private to one household. Accounts are created by the household owner.</p>
      <ProviderSignIn />
      <LoginForm />
    </main>
  );
}
