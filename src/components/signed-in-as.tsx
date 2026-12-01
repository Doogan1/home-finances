"use client";

import { authClient } from "@/lib/auth/client";

/**
 * "Signed in as {name}" for the More panel, so people sharing a device can see
 * whose session it is. Filled in by the browser from Better Auth's session
 * endpoint (/api/auth/get-session, never cached), not on the server: the root
 * layout must not read the request, or every page, the login page included,
 * stops being fully prerendered (and a login form posted before hydration then
 * comes back as a bare RSC payload). Shows nothing while loading or when
 * signed out. Display only; pages still authorize on the server.
 */
export function SignedInAs() {
  const { data } = authClient.useSession();
  const name = data?.user.name;
  if (!name) return null;
  return <p className="nav-signed-in muted">Signed in as {name}</p>;
}
