import { connection } from "next/server";
import { getAuth } from "@/lib/auth/auth";
import { startAutoSignIn } from "@/lib/auth/auto-sign-in";
import { getServerConfig } from "@/lib/config";

// Where the proxy sends a page request with no session when OIDC is on (see
// src/lib/auth/auto-sign-in.ts). A GET with no side effect beyond starting a
// sign-in, so no Origin check: a link from elsewhere can at most sign the
// browser's own tailnet user in, and cannot undo signing out (see `retry`).
export async function GET(request: Request): Promise<Response> {
  // Always evaluated per request (see the health route for why this is needed
  // under Cache Components).
  await connection();

  const config = getServerConfig();
  return startAutoSignIn({ auth: config.oidc ? getAuth() : null, appUrl: config.appUrl }, request);
}
