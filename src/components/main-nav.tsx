import { Suspense } from "react";
import { NavShell, NavWithPath } from "./nav-shell";
import { SignedInAs } from "./signed-in-as";

/**
 * The bottom bar on phones and the sidebar on wide screens: one list, laid out
 * by CSS. The shell is a Client Component and knows nothing about the
 * session; who is signed in is a Server Component handed to it as a slot,
 * streamed in behind its own boundary. Reading the path suspends on routes with
 * dynamic parameters, so the same links show unmarked until then.
 */
export function MainNav() {
  const signedInAs = (
    <Suspense fallback={null}>
      <SignedInAs />
    </Suspense>
  );
  return (
    <Suspense fallback={<NavShell pathname={null} signedInAs={signedInAs} />}>
      <NavWithPath signedInAs={signedInAs} />
    </Suspense>
  );
}
