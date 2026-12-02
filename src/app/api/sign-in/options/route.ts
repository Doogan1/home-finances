import { connection } from "next/server";
import { getServerConfig } from "@/lib/config";

// What the static login page needs to know at request time: whether sign-in
// through an OIDC provider is on, and the provider's display name. Public by
// design (it is what the login page shows anyone); never the issuer, client id
// or secret.
export async function GET(): Promise<Response> {
  // Always evaluated per request (see the health route for why this is needed
  // under Cache Components).
  await connection();

  const providerName = getServerConfig().oidc?.providerName ?? null;
  return Response.json({ providerName }, { headers: { "Cache-Control": "no-store" } });
}
