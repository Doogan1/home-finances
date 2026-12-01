import { requireHousehold, UnauthorizedError } from "@/lib/auth/household";
import { getDb } from "@/lib/db";

/**
 * "Signed in as {name}" for the More panel, so people sharing a device can see
 * whose session it is. A Server Component rendered by the root layout, so it
 * also runs for the login page and anonymous visitors: there it shows nothing
 * rather than redirecting. Only the name is loaded.
 */
export async function SignedInAs() {
  let userId: string;
  try {
    ({ userId } = await requireHousehold());
  } catch (error) {
    if (error instanceof UnauthorizedError) return null;
    throw error;
  }
  const user = await getDb().user.findUnique({ where: { id: userId }, select: { name: true } });
  if (!user) return null;
  return <p className="nav-signed-in muted">Signed in as {user.name}</p>;
}
