# Authentication and authorization (Task 3)

Home Finances is a closed, single-household app. Nobody can register through
the website: accounts are created on the command line by whoever runs the
stack. This document records what was chosen, why, and how to operate it.

## Choice: Better Auth

**Better Auth 1.7.15** handles sessions, cookies, sign-in and sign-out.
Passwords are hashed with **Argon2id** through `@node-rs/argon2` 2.2.2.

Why a library: the Next.js authentication guide (in
`node_modules/next/dist/docs/01-app/02-guides/authentication.md`) recommends one
over a hand-built solution, and the implementation plan asks for library-managed
sessions rather than hand-rolled cookies. Better Auth was picked from the
Next.js-compatible list because it:

- declares support for Next 16 and Prisma 7 (peer dependencies),
- keeps sessions in our PostgreSQL, so logout and revocation really delete the
  session on the server,
- has first-party origin (CSRF) checking and database-backed rate limiting,
- lets us supply our own password hashing, which is how Argon2id is used.

Alternatives considered: `iron-session`/`jose` only seal cookies, so session
storage, revocation, throttling and CSRF would all be hand-built; Auth.js is
oriented toward OAuth providers; Clerk is a hosted service, which conflicts with
the local-first goal.

### Trade-offs to know about

- Better Auth stores the **raw session token** in `Session.token`. The browser
  cookie holds the token **signed with `AUTH_SECRET`**, so a database read alone
  cannot forge a cookie, but a leak of both the database and `AUTH_SECRET` would
  allow session hijacking. Treat database dumps and `.env` as sensitive.
- It owns the `User`, `Session`, `AuthAccount`, `Verification` and `RateLimit`
  tables. We renamed its "account" table `AuthAccount` because `Account` already
  means a bank account here. `Verification` is required by its startup schema
  check but unused (no email verification or password reset).
- Its origin check is **off by default when `NODE_ENV=test`**. `createAuth` sets
  `disableCSRFCheck: false` and `disableOriginCheck: false` explicitly so that
  cannot happen by accident, and an integration test fails if it does.
- Its origin check applies to requests that carry cookies and to sign-in. A
  cross-origin sign-out without a cookie is a harmless no-op.

## How a request is authorized

```text
browser ──cookie──▶ proxy.ts ──▶ page / route handler ──▶ requireHousehold()
                    (cookie present?)                      (verify signature, find session row,
                                                            check expiry, find household membership)
```

- `src/proxy.ts` only checks that a session cookie exists, to redirect anonymous
  visitors with a real HTTP 307. **It is not the security boundary.**
- Every page, action and route handler must call `requireHousehold()` (or
  `requireHouseholdOrRedirect()` in pages) itself. The household id used in
  queries comes from that result, **never** from the browser.
- Custom mutation routes (Plaid link, exchange, sync, ...) start with
  `authorizeMutation(request)`, which checks `Origin` first (403) and then the
  session (401), before any database or provider work.
- Data helpers take the household id as a parameter and put it in the query, for
  example `findHouseholdPlaidItem(db, householdId, itemId)`. Another household's
  record is indistinguishable from a nonexistent one.

## Accounts: the bootstrap command

Run in a real terminal (the password is typed at a hidden prompt; it is never an
argument, environment variable or file):

```bash
docker compose exec app npm run users -- init     # (auth:bootstrap still works)
```

It creates the household and its first member (the owner). It refuses to run if
a household already exists. To add another person to the same household:

```bash
docker compose exec app npm run users -- add
```

Passwords must be 12–128 characters. There is no default password and no
self-service reset; to change one, run `users set-password <email>` (see
"Linking people" below).

## Cookies and sessions

| Setting | Value |
| --- | --- |
| Cookie flags | `HttpOnly`, `SameSite=Lax`, `Path=/` |
| `Secure` | On whenever `APP_URL` is `https://`. Plain `http://` is accepted **only** for `localhost`/`127.0.0.1`; any other `http` URL makes the app refuse to start auth rather than send cookies in clear text. |
| Lifetime | 7 days, extended at most once per day while in use |
| Logout | Deletes the session row; a copied cookie stops working immediately |
| Revoking everything | Delete rows from `Session` |

**Loopback development exception:** over `http://localhost:3000` the cookie is
not `Secure`. Browsers treat localhost as a secure context, so this is the only
place the flag is relaxed.

## Throttling

Failed and successful sign-ins to `/api/auth/sign-in/email` are limited to **5
per minute**, counted in the `RateLimit` table (so counters survive restarts).
The app does not trust `X-Forwarded-For`, so all attempts share a single
counter. For a one-household app that is the safe choice (an attacker cannot
dodge it by inventing addresses), with the cost that someone hammering the login
page can lock the owner out for up to a minute. When a trusted reverse proxy is
added (see the future-deployment notes in Task 7), configure
`advanced.ipAddress` with that proxy's address header.

## Signing in with Tailscale (OIDC)

Optional. With it, a person on your tailnet opens the app already signed in as
themselves; the password stays as the way in for anyone not on Tailscale and as
the fallback if the identity provider is down. With the `OIDC_*` settings unset,
which is the default for development and any other deployment, nothing here
applies and the app is password-only.

### How it works

- The provider is Tailscale's `tsidp`, an OpenID Connect (OIDC) server that runs
  on your tailnet and tells the app which Tailscale user a browser belongs to. The
  app is generic about it: any OIDC provider that issues an ID token with an
  `email` claim works. Settings (all four unset means off):

  | Variable | Meaning |
  | --- | --- |
  | `OIDC_ISSUER` | The provider's address, `https://`, no trailing slash. Plain `http://` only for `localhost`. |
  | `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | From registering the app as a client in the provider. Required once the issuer is set; the app refuses to start without them. |
  | `OIDC_PROVIDER_NAME` | The label in "Sign in with …". Defaults to "Tailscale". |

  The redirect URI to register is `${APP_URL}/api/auth/callback/oidc`.
- **Automatic sign-in.** A page request with no session cookie is sent to
  `/api/sign-in/auto`, which sends the browser to the provider; it recognizes the
  tailnet user and sends the browser straight back, signed in, to the page
  that was asked for. A normal Better Auth session (7 days, same cookie) results,
  so every guard described above works unchanged.
- **Links decide who gets in.** A Tailscale login reaches the app only if an
  owner linked it to a person on the command line. Being on the tailnet grants
  nothing. Sign-in never creates a person, an email that merely matches never
  links, the self-linking route (`/link-social`) is disabled, and ID tokens
  posted to the app directly are refused. The link key is the **lower-cased
  Tailscale login** (the token's `email` claim), which is what the Users page of
  the Tailscale admin console shows. tsidp sends GitHub and passkey logins with
  its own host appended (`name@github` arrives as `name@github.idp.<tailnet>.ts.net`);
  the app removes exactly that suffix, and only when it names the configured
  issuer, so those people are linked as `name@github` too. If someone's Tailscale login changes,
  relink it.
- **The database decides the person and the role.** The provider only says who the
  visitor is.

### Linking people: the `users` command

```bash
docker compose exec app npm run users -- <subcommand>      # development
~/home-finances/hf users <subcommand>                      # the server
```

Run it in a real terminal; passwords are typed at a hidden prompt, never given as
arguments.

| Subcommand | Does |
| --- | --- |
| `init` | Create the household and its owner (what `auth:bootstrap` did; that name still works). |
| `add [--no-password]` | Add a member. `--no-password` is for someone who signs in only through Tailscale. |
| `list` | People, roles, how each can sign in, linked login. Shows no secrets. |
| `rename <email> [--name <name>] [--email <new>]` | Change a person's name and/or email. |
| `link <email> <tailscale-login>` | Link a Tailscale login to a person. Refuses a login already linked to someone else. Relinking to a different login signs that person out everywhere. |
| `unlink <email>` | Remove the link and sign that person out everywhere. Refuses if they have no password or no link. |
| `set-password <email>` | Set or replace a password. |

Passwords are 12–128 characters. A person always keeps at least one way to sign
in, which is why `unlink` refuses when there is no password.

### Signing out, and when it does not sign you in

Signing out deletes the session and sets a cookie, `hf_manual_signin`, for 30
days. While it is there that browser goes to the login page instead of being
signed in again, which is what makes signing out (and signing in as someone else)
possible. The login page then shows **Sign in with Tailscale**; using it clears
the cookie. The provider has no sign-out of its own, so it is not touched.

### Messages on the login page

| Message | Meaning and what to do |
| --- | --- |
| "Your Tailscale account isn't set up for Home Finances." | The login is not linked. Run `users list`, then `users link <email> <login>` with the login exactly as the admin console shows it. |
| "Tailscale sign-in isn't available right now." | The provider could not be reached or its settings could not be read. The password form still works. See "Troubleshooting" in [homelab-deployment.md](homelab-deployment.md#tailscale-sign-in-tsidp). |
| "Tailscale sign-in didn't work." | Anything else: a wrong client secret, a redirect URI that was not registered, an expired attempt. The app's logs say which; secrets are never logged. |

The failure always lands on the login page and never starts another redirect, so
a broken provider cannot cause a redirect loop.

### Why not Tailscale Serve identity headers

`tailscale serve` can add `Tailscale-User-Login` headers, but they can be trusted
only if nothing except Serve can reach the app. Other containers and host-network
services on the server can reach `127.0.0.1:3000` and could forge them. OIDC ID
tokens are signed, so a local process cannot fake one, and the app keeps its
address (which Plaid's OAuth redirect depends on). The password path is the
backstop if tsidp, which is experimental, breaks.

## Tests

| Command | What it covers |
| --- | --- |
| `docker compose exec app npm test` | Argon2id hashing and policy, origin/cookie-security rules |
| `docker compose exec app npm run test:integration` | Real database: closed registration, bootstrap, sign-in, cookie flags, generic failures, throttling, forged/expired/revoked sessions, logout, cross-origin mutation, cross-household isolation, request guards |
| `npm run test:e2e` (on the host, stack running) | Real browser: anonymous redirect, sign-in/out, cookie replay after logout, throttling |

The browser tests run from the host against `http://localhost:3000`. They create
a labelled throwaway user (`e2e.<hex>@example.test`, household
`E2E test household ...`) in the development database through
`scripts/e2e-user.mts`, and delete it afterwards. They also clear the sign-in
counters at the start and end. First-time setup: `npx playwright install chromium`.
