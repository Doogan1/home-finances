/**
 * Kept so `npm run auth:bootstrap` keeps working. It is the `users` command:
 *
 *   auth:bootstrap              = users init
 *   auth:bootstrap --add-member = users add
 *
 * Passwords are typed at a hidden prompt, never accepted as arguments.
 */
const extra = process.argv.slice(2);
const adding = extra.length === 1 && extra[0] === "--add-member";
if (extra.length > 0 && !adding) {
  console.error("Usage: auth:bootstrap [--add-member]. Passwords are never accepted as arguments");
  process.exitCode = 1;
} else {
  process.argv = [process.argv[0], process.argv[1], adding ? "add" : "init"];
  await import("./users.mjs");
}
