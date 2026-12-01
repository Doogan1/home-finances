import { Suspense } from "react";
import { NavShell, NavWithPath } from "./nav-shell";
import { SignedInAs } from "./signed-in-as";

/**
 * The bottom bar on phones and the sidebar on wide screens: one list, laid out
 * by CSS. Nothing here reads the request, so the root layout stays static; who
 * is signed in is filled in by the browser (SignedInAs). Reading the path
 * suspends on routes with dynamic parameters, so the same links show unmarked
 * until then.
 */
export function MainNav() {
  const signedInAs = <SignedInAs />;
  return (
    <Suspense fallback={<NavShell pathname={null} signedInAs={signedInAs} />}>
      <NavWithPath signedInAs={signedInAs} />
    </Suspense>
  );
}
