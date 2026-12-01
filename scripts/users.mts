import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";
import { promptHidden, promptLine } from "./lib/prompt.mjs";
import {
  UserSetupError,
  addMember,
  createHouseholdWithOwner,
  findSoleHousehold,
  householdCount,
  linkLogin,
  listPeople,
  renameUser,
  setPassword,
  unlinkLogin,
} from "./lib/users.mjs";

/**
 * Manages the people in the household. Registration through the web app is
 * closed; this command is how accounts come to exist and how each person's
 * sign-in is set up.
 *
 *   npm run users -- init
 *   npm run users -- add [--no-password]
 *   npm run users -- list
 *   npm run users -- rename <email> [--name <name>] [--email <new>]
 *   npm run users -- link <email> <tailscale-login>
 *   npm run users -- unlink <email>
 *   npm run users -- set-password <email>
 *
 * Passwords are typed at a hidden prompt and never accepted as an argument or
 * environment variable. There is no default password.
 */

const USAGE = `Usage:
  users init                                   create the household and its owner
  users add [--no-password]                    add a member
  users list                                   show everyone and how they sign in
  users rename <email> [--name <name>] [--email <new>]
  users link <email> <tailscale-login>         sign this person in through Tailscale
  users unlink <email>                         stop Tailscale sign-in (needs a password set)
  users set-password <email>                   set or replace a password
Passwords are never accepted as arguments.`;

// Anything that looks like it is carrying a password is refused outright, so a
// secret never lands in shell history or the process list by habit.
const PASSWORD_OPTION = /^--?(pass(word|wd)?|pw|pwd)(=|$)/i;

function usageError(): never {
  throw new UserSetupError(USAGE);
}

function parseOptions(args: string[], allowed: string[]): { positional: string[]; flags: Map<string, string | true> } {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const name = arg.slice(2);
    if (!allowed.includes(name)) usageError();
    if (name === "no-password") {
      flags.set(name, true);
      continue;
    }
    const value = args[++i];
    if (value === undefined || value.startsWith("--")) usageError();
    flags.set(name, value);
  }
  return { positional, flags };
}

async function promptNewPassword(): Promise<string> {
  const password = await promptHidden("Password (12+ characters, hidden): ");
  const confirmation = await promptHidden("Repeat password: ");
  if (password !== confirmation) throw new UserSetupError("The passwords did not match");
  return password;
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command) usageError();
  if (rest.some((arg) => PASSWORD_OPTION.test(arg))) {
    throw new UserSetupError("Passwords are never accepted as arguments; the command asks for one at a hidden prompt");
  }

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new UserSetupError("DATABASE_URL is not set");
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl, max: 1 }) });
  try {
    switch (command) {
      case "init": {
        if (rest.length > 0) usageError();
        if ((await householdCount(db)) > 0) {
          throw new UserSetupError("A household already exists. To add another person to it, run `add`");
        }
        console.log("Creating the household and its first member (the owner).");
        const householdName = await promptLine("Household name: ");
        const name = await promptLine("Your name: ");
        const email = await promptLine("Email (used to sign in): ");
        const password = await promptNewPassword();
        await createHouseholdWithOwner(db, { householdName, name, email, password });
        console.log(`\nCreated household "${householdName}" with owner ${email.toLowerCase()}.`);
        return;
      }
      case "add": {
        const { positional, flags } = parseOptions(rest, ["no-password"]);
        if (positional.length > 0) usageError();
        const household = await findSoleHousehold(db);
        console.log(`Adding a member to household "${household.name}".`);
        const name = await promptLine("Name: ");
        const email = await promptLine("Email: ");
        const password = flags.has("no-password") ? null : await promptNewPassword();
        await addMember(db, { householdId: household.id, name, email, password });
        console.log(`\nAdded ${email.toLowerCase()} as a member.`);
        return;
      }
      case "list": {
        if (rest.length > 0) usageError();
        const household = await findSoleHousehold(db);
        const people = await listPeople(db, household.id);
        const rows = people.map((p) => [
          p.name,
          p.email,
          p.role.toLowerCase(),
          [p.hasPassword ? "password" : null, p.login ? `tailscale ${p.login}` : null].filter(Boolean).join(", ") ||
            "none",
        ]);
        const table = [["Name", "Email", "Role", "Sign-in"], ...rows];
        const widths = table[0].map((_, col) => Math.max(...table.map((row) => row[col].length)));
        for (const row of table) console.log(row.map((cell, col) => cell.padEnd(widths[col])).join("  ").trimEnd());
        return;
      }
      case "rename": {
        const { positional, flags } = parseOptions(rest, ["name", "email"]);
        if (positional.length !== 1) usageError();
        const name = flags.get("name");
        const newEmail = flags.get("email");
        await renameUser(db, {
          email: positional[0],
          name: typeof name === "string" ? name : undefined,
          newEmail: typeof newEmail === "string" ? newEmail : undefined,
        });
        console.log("Updated.");
        return;
      }
      case "link": {
        if (rest.length !== 2) usageError();
        const { sessionsRevoked } = await linkLogin(db, { email: rest[0], login: rest[1] });
        console.log(`Linked ${rest[0].toLowerCase()} to the Tailscale login ${rest[1].trim().toLowerCase()}.`);
        if (sessionsRevoked > 0) console.log(`Ended ${sessionsRevoked} signed-in session(s) from the previous login.`);
        return;
      }
      case "unlink": {
        if (rest.length !== 1) usageError();
        const { sessionsRevoked } = await unlinkLogin(db, { email: rest[0] });
        console.log(`Unlinked ${rest[0].toLowerCase()}. Ended ${sessionsRevoked} signed-in session(s).`);
        return;
      }
      case "set-password": {
        if (rest.length !== 1) usageError();
        const password = await promptNewPassword();
        await setPassword(db, { email: rest[0], password });
        console.log(`\nPassword set for ${rest[0].toLowerCase()}.`);
        return;
      }
      default:
        usageError();
    }
  } finally {
    await db.$disconnect();
  }
}

main().catch((error: unknown) => {
  // Setup errors are written to be shown; anything else gets a generic line so
  // no unexpected internals (connection strings, SQL) are printed.
  if (error instanceof UserSetupError) {
    console.error(error.message.startsWith("Usage:") ? error.message : `Error: ${error.message}`);
  } else if (error instanceof Error && error.message === "Cancelled") console.error("Cancelled.");
  else if (error instanceof Error && error.message.startsWith("This command needs")) console.error(error.message);
  else console.error("Error: could not complete the request. Check that the database is running and migrated.");
  process.exitCode = 1;
});
