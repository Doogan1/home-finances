## What and why

<!-- One or two sentences: what changes for the person using the app, and why. -->

## How it was tested

<!-- Which tests were added or changed, and anything checked by hand (and where). -->

## Database migrations

<!-- Pick one and delete the others. -->
- None
- Additive only (new tables, columns or indexes; the previous release still runs on the new schema)
- Destructive or not reversible (drops, renames or rewrites data). **Say why, and pause auto-deploy before merging**: `ssh homelab home-finances/hf autodeploy pause`

## Sensitive areas

<!-- Tick what this touches, or delete the list. -->
- [ ] Deploy scripts, the server, or this workflow (`deploy/`, `scripts/deploy.mjs`, `.github/`)
- [ ] Sign-in, sessions or users
- [ ] Secrets, encryption keys or stored tokens
- [ ] Plaid or bank data

## Before merging

- [ ] No real data, real names, account numbers or secrets in the diff, test fixtures or screenshots.
- [ ] `ci-ok` is green.
- [ ] I know that once automatic deploys are on, merging puts this on the homelab within about 15 minutes (CI on main, then the server's next 5-minute check).
