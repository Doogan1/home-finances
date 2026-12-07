# Running Home Finances on the homelab server

The app runs on the homelab server (Fedora Server, Docker) and is reachable only
over Tailscale, at `https://<server>.<your-tailnet>.ts.net`. Nothing is exposed to
the internet. Changes reach `main` only through green pull requests
([pull-request-workflow.md](pull-request-workflow.md)). The server then deploys
each new green `main` by itself, once you turn that on (see "How changes reach the
server"), or you deploy from your PC with one command. Either way the server builds
and runs it.

```
GitHub ◀──server asks: main's head, CI green? then downloads it── (timer, every 5 min)
PC ──git archive over ssh──▶ ~/home-finances/releases/<id>   (on the server; manual)
                              └─ release.sh: build ─ back up ─ migrate ─ start ─ check
Phone/PC ──Tailscale HTTPS──▶ tailscale serve ──▶ 127.0.0.1:3000 (app) ──▶ db
```

On the server, everything lives in `~/home-finances/`:

| Path | What |
|---|---|
| `prod.env` | all secrets (mode 600), a link into the encrypted vault (`/srv/hf-secure`, step 3b). **Keep a copy in your password manager.** |
| `releases/<id>/` | one folder per deployed commit (the 3 newest are kept) |
| `current`, `previous` | links to the running and the previous release |
| `backups/*.dump.age` | encrypted nightly backups, also a link into the vault |
| `age-recipient.txt` | the public half of the backup key |
| `hf` | everyday helper (see below) |

## First-time setup

Steps marked **(you)** need your password or an admin page; nobody else runs them.

### 1. SSH

On the PC, add to `C:\Users\Drake\.ssh\config`:

```
Host homelab
  HostName 192.168.1.102
  User dolejniczak
  IdentityFile ~/.ssh/homelab
  IdentitiesOnly yes
```

`ssh homelab` should now log in with no password prompt.

**(you)** Turn off password logins on the server. In sshd's drop-in folder the
**first** file to set a value wins, so name yours to sort first:

```sh
sudo sshd -T | grep -i passwordauthentication      # what is in force now
echo 'PasswordAuthentication no' | sudo tee /etc/ssh/sshd_config.d/00-no-passwords.conf
echo 'KbdInteractiveAuthentication no' | sudo tee -a /etc/ssh/sshd_config.d/00-no-passwords.conf
sudo sshd -t && sudo systemctl reload sshd
sudo sshd -T | grep -iE 'passwordauthentication|kbdinteractive'   # both "no"
```

Keep your current session open, and check `ssh homelab` works from a new
window before closing it. From the PC,
`ssh -o PubkeyAuthentication=no homelab` must now be refused without asking for a
password.

### 2. Packages and lingering (you)

```sh
sudo dnf install -y nodejs age
sudo loginctl enable-linger dolejniczak     # lets the nightly backup timer run while you are logged out
```

### 3. Tailscale (you)

On the server:

```sh
sudo dnf config-manager addrepo --from-repofile=https://pkgs.tailscale.com/stable/fedora/tailscale.repo
sudo dnf install -y tailscale
sudo systemctl enable --now tailscaled
sudo tailscale up
sudo tailscale set --operator=dolejniczak   # so `tailscale serve` works without sudo
```

In the Tailscale admin console (DNS page), turn on **MagicDNS** and **HTTPS
Certificates**. Install Tailscale on the PC and on each phone that should reach the
app, and sign in to the same tailnet. Note the server's name, shown as
`<server>.<your-tailnet>.ts.net`.

### 3b. The encrypted vault (you)

The server's disk is not encrypted, so the database files, `prod.env` and the
backups live in a 20 GB LUKS2 container file, `/srv/hf-vault.img`, mounted at
`/srv/hf-secure`. The TPM unlocks it at boot, but only on this machine and only
while Secure Boot is intact (PCR 7). A drive that is taken out or thrown away
reads as noise. A stolen *whole computer* still boots and unlocks: this protects
the disk, not the box. `compose.prod.yaml` mounts `/srv/hf-secure/pgdata` and
never creates it, so if the vault is not unlocked the database refuses to start
rather than writing to the plain disk. Home Assistant and the rest of the server
are not affected.

On the server (`ssh -t homelab`), one command at a time:

```sh
sudo fallocate -l 20G /srv/hf-vault.img && sudo chmod 600 /srv/hf-vault.img
sudo cryptsetup luksFormat --type luks2 /srv/hf-vault.img
```

`luksFormat` asks you to type `YES`, then a passphrase twice. That passphrase is
the **recovery key**: it opens the vault if the TPM ever refuses (a firmware
update, Secure Boot turned off, the disk moved to another machine). Save it in the
same place as `prod.env`. Then let the TPM unlock it, and unlock it at boot:

```sh
LOOP=$(sudo losetup --show -f /srv/hf-vault.img)
sudo systemd-cryptenroll --tpm2-device=auto --tpm2-pcrs=7 "$LOOP"
sudo losetup -d "$LOOP"
echo 'hfvault /srv/hf-vault.img none tpm2-device=auto,nofail' | sudo tee -a /etc/crypttab
echo '/dev/mapper/hfvault /srv/hf-secure xfs defaults,nofail,x-systemd.before=docker.service 0 0' | sudo tee -a /etc/fstab
sudo systemctl daemon-reload
sudo systemctl start systemd-cryptsetup@hfvault.service
sudo mkfs.xfs /dev/mapper/hfvault
sudo mkdir -p /srv/hf-secure && sudo mount /srv/hf-secure && sudo restorecon -R /srv/hf-secure
sudo chown "$USER": /srv/hf-secure && chmod 700 /srv/hf-secure
mkdir /srv/hf-secure/pgdata
```

`systemd-cryptenroll` asks for the passphrase you just chose. On a new server, go
on to step 4 and, before the first deploy, link `prod.env` and `backups` into the
vault: `ln -s /srv/hf-secure/prod.env ~/home-finances/prod.env` and
`mkdir /srv/hf-secure/backups && ln -s /srv/hf-secure/backups ~/home-finances/backups`
(setup-env then writes through the link).

**Moving an existing install into the vault (once).** From the PC, after the
commands above. A backup first, then the database stops while its files are
copied, then `prod.env` and the backups move and are linked back:

```powershell
ssh homelab "home-finances/hf backup"
ssh homelab "home-finances/hf compose stop app db"
ssh homelab "docker run --rm -v home-finances_db-data:/from:ro -v /srv/hf-secure/pgdata:/to:Z postgres:17 sh -c 'cp -a /from/. /to/ && chown 999:999 /to && chmod 700 /to'"
ssh homelab "cd home-finances && mv prod.env /srv/hf-secure/ && ln -s /srv/hf-secure/prod.env prod.env && mv backups /srv/hf-secure/ && ln -s /srv/hf-secure/backups backups"
npm run deploy
```

The deploy brings the database up from the vault, backs it up and checks it. When
the app works, reboot once (`ssh -t homelab sudo systemctl reboot`) and check it
comes back on its own. Only then remove the old, unencrypted copy:
`ssh homelab "docker volume rm home-finances_db-data"`, then
`ssh -t homelab sudo fstrim -v /`.

### 4. The backup key (PC)

```powershell
winget install --id FiloSottile.age
New-Item -ItemType Directory -Force "$env:USERPROFILE\.config\home-finances" | Out-Null
age-keygen -o "$env:USERPROFILE\.config\home-finances\backup-identity.txt"
```

It prints `Public key: age1…`. **Store the identity file's contents in your password
manager:** without it no backup can be opened. Then put the public key on the
server:

```powershell
ssh homelab "mkdir -p home-finances && echo age1...your-public-key... > home-finances/age-recipient.txt"
```

### 5. First deploy

```powershell
npm run deploy
```

The first run uploads the release and stops, because there is no `prod.env` yet.
It prints the command to create it. Run it with your server's Tailscale name:

```powershell
ssh homelab "node home-finances/releases/<id>/scripts/setup-env.mjs --out home-finances/prod.env --app-url https://<server>.<your-tailnet>.ts.net"
```

Copy `prod.env` into your password manager (`ssh homelab cat home-finances/prod.env`).
Then run `npm run deploy` again. It builds, migrates an empty database and starts the app.

### 6. Put HTTPS in front

```powershell
ssh homelab "tailscale serve --bg 3000"
ssh homelab "tailscale serve status"
```

`https://<server>.<your-tailnet>.ts.net` now reaches the app from any device on
your tailnet. The setting survives reboots.

### 7. Move the real data from the PC (once)

The household's data is in the PC's database. Move it, then use only the server
from then on:

If you connected any bank (even Sandbox) on the PC, disconnect it in the app first:
its saved token is encrypted with the PC's key and cannot be read on the server.
Reconnect on the server afterwards.

```powershell
npm run backup
scp backups\<the file it printed> homelab:home-finances/incoming.dump
ssh homelab "home-finances/hf compose stop app && home-finances/hf restore ~/home-finances/incoming.dump --replace-live --confirm home_finances && home-finances/hf compose up -d --wait app; rm -f ~/home-finances/incoming.dump"
```

The restore prints the name of the empty database it replaced
(`home_finances_replaced_…`); drop it with
``ssh homelab "home-finances/hf compose exec db sh -c 'dropdb -U `$POSTGRES_USER home_finances_replaced_…'"``.
Sign in with your usual email and password (sessions are not copied). Delete the
local dump from `backups\` when you are satisfied.

From now on, enter data **only** on the server. The PC's database is a stale copy
for development.

## Everyday

| Do | Command (PC) |
|---|---|
| See what automatic deploys are doing | `ssh homelab home-finances/hf autodeploy status` |
| Hold automatic deploys / let them run again | `ssh homelab home-finances/hf autodeploy pause` / `... resume` |
| Deploy what is on main by hand | `npm run deploy` (refuses unless main is clean, pushed and CI is green) |
| Deploy before CI finishes | `npm run deploy -- --skip-ci` |
| Go back one release | `npm run deploy -- --rollback` |
| Copy backups to this PC | `npm run backup:pull` |
| See the app's logs | `ssh homelab home-finances/hf compose logs --tail 100 app` |
| Back up right now | `ssh homelab home-finances/hf backup` |
| Run the pre-flight checklist | `ssh homelab home-finances/hf preflight` |
| Sync every bank now / see each bank's last sync | `ssh homelab home-finances/hf sync --all` / `ssh homelab home-finances/hf sync` |
| See what the automatic bank sync did | `ssh homelab journalctl --user -u home-finances-sync -n 50` |

### Automatic bank sync

A systemd user timer (`home-finances-sync.timer`) runs `hf sync --all` about every
four hours (00:00, 04:00, … plus up to 15 minutes, and once on boot if a run was
missed). For each connected bank it fetches new transactions, then balances, then
card statements where they are turned on, and matches new payments to bills. It
uses only Plaid calls covered by the subscription (`/transactions/sync`,
`/accounts/get`, `/liabilities/get`), never the per-call live balance or refresh
products. Plaid itself re-checks each bank a few times a day, so syncing more often
would mostly find nothing new.

- `release.sh` installs it and turns it on. Turn it off with
  `systemctl --user disable --now home-finances-sync.timer`; the next deploy turns
  it back on.
- A bank that needs a new sign-in is skipped (no Plaid call) and shows on Home
  under *Needs attention*. So does a bank that has not synced for over a day,
  whether because it keeps failing or because the timer is not running.
- *Sync now* on Transactions does the same for one bank, right away. A per-bank
  lease means the button and the timer never sync the same bank at once; whichever
  comes second skips it (the timer) or says a sync is running (the button).
- A run that finds a deploy in progress skips itself. The unit shows as failed only
  when a bank's sync actually failed.

A deploy takes a backup first, runs migrations, starts the new app and waits for
its health check. If the new app does not come up, the previous one is restarted.

**Rollback undoes the app, not the database.** Migrations are written to be
additive, so the previous app normally runs fine on the newer schema. If a
release ever needs its database change undone, restore the backup taken just
before it (below). Rollback starts the previous release's own compose file, so if a
release ever changes the `db` service (for example the PostgreSQL version), do not
roll back past it. Likewise, once an account is attached to a bank account, do not
roll back to a release older than the one that added attaching: an older app treats
attached accounts as bank-only (a refresh renames them, their bills become
uneditable, and *Delete saved history* deletes them along with their typed
balances). Restore the pre-deploy backup instead.

If the connection drops or a deploy is interrupted, run `npm run deploy` again (it
is safe to repeat). If the app is down meanwhile,
`ssh homelab home-finances/hf compose up -d --wait app` starts the release
`current` names. If a deploy reports an error after "Starting the new app"
succeeded, the release is live and rerunning `npm run deploy` finishes the cleanup.

## How changes reach the server

`main` changes only through pull requests whose CI (`ci-ok`) is green; see
[pull-request-workflow.md](pull-request-workflow.md). Once automatic deploys are on,
**merging a PR deploys it**, usually within 15 minutes: CI runs once more on `main`,
then the server's next check picks it up.

### How it works, and why this way

A systemd user timer on the server (`home-finances-autodeploy.timer`) runs
`~/home-finances/autodeploy.sh` every five minutes. It:

1. does nothing if `~/home-finances/autodeploy.paused` exists;
2. asks GitHub's public API which commit `main` is, and stops if that is already live
   or failed before;
3. requires that commit's CI run (on `main`, from the push) to have succeeded;
4. downloads exactly that commit's archive from GitHub over HTTPS and checks it is
   that commit;
5. runs its `release.sh`, the same one `npm run deploy` runs: build, back up,
   migrate, start, health check, and the previous release restarted on failure.

The server only ever **pulls**. GitHub holds no ssh key, no Tailscale key and no
secret, and nothing new can reach the server. A compromised GitHub Action,
dependency or fork PR sees only CI's throwaway values. The trust that remains is
the GitHub account that can merge into `main`, and the ruleset makes even that go
through green CI. The calls use no token: about 24 of GitHub's 60 anonymous calls
an hour.

Manual deploys and the timer share a lock (`~/home-finances/deploy.lock`), so they
never run at the same time.

### Turn it on (you, once)

The release that adds this installs the timer but does not start it.

1. Deploy that release by hand from the PC: `npm run deploy`.
2. On the server, see what the timer would do, then turn it on:
   ```
   ~/home-finances/hf autodeploy run --dry-run
   systemctl --user enable --now home-finances-autodeploy.timer
   systemctl --user list-timers home-finances-autodeploy.timer
   ```
   The dry run should say that the live release is already `main`'s head, or that
   it would deploy the newest green commit.
3. After the next merged PR: `~/home-finances/hf autodeploy status` should show it
   as `deployed`.

To turn it off for good: `systemctl --user disable --now home-finances-autodeploy.timer`.

### Day to day

| Do | Command (on the server; from the PC prefix `ssh homelab`) |
|---|---|
| Status: timer, paused, live, last attempt, failed commits | `home-finances/hf autodeploy status` |
| Its log | `journalctl --user -u home-finances-autodeploy -n 50` |
| Hold releases (before a risky merge, while away) | `home-finances/hf autodeploy pause` |
| Let them run again | `home-finances/hf autodeploy resume` |
| Try a failed commit again (for example after unlocking the vault) | `home-finances/hf autodeploy retry <full commit id>` |
| Check now instead of waiting | `home-finances/hf autodeploy run` |

**When a release fails** (migration error, health check, a locked vault), the previous
release keeps running and that commit is skipped from then on. Fix it with a new PR;
the next green commit on `main` deploys normally. Use `retry` only if the failure was
the server's (vault locked, disk full).

**Rolling back** with `npm run deploy -- --rollback` also **pauses** automatic deploys,
because otherwise the timer would put back the release you just left. Merge a fix,
then `hf autodeploy resume`.

## Backups

- Every night at about 03:30 the server writes an encrypted, verified backup to
  `~/home-finances/backups/`. It keeps the last 48 hours, one per day for 7 days
  and one per week for 4 weeks.
- `npm run backup:pull` copies new ones into `backups\homelab\` on the PC. It warns
  (exit code 2) if the newest is over 36 hours old. To run it daily (you), in
  PowerShell:
  `schtasks /Create /SC DAILY /ST 12:00 /TN "Home Finances backup pull" /TR "cmd /c cd /d C:\Users\Drake\home-finances && npm run backup:pull"`
  The task's "Last Run Result" in Task Scheduler shows 0x2 when the newest backup is
  over 36 hours old and 0x1 when the pull failed. Check it weekly, or run
  `npm run backup:pull` by hand.
- The backups do not include `TOKEN_ENCRYPTION_KEY`; that is in `prod.env`, which
  you keep in your password manager.
- The backup refuses to run if `age` is not installed, so it never writes an unencrypted dump.
- If a backup fails, it removes its plaintext dump, so none is left behind.

### Test a restore (do this once now, then every few months)

```powershell
age -d -i "$env:USERPROFILE\.config\home-finances\backup-identity.txt" -o restore-test.dump backups\homelab\<newest>.dump.age
scp restore-test.dump homelab:home-finances/restore-test.dump; Remove-Item restore-test.dump
ssh homelab "home-finances/hf restore ~/home-finances/restore-test.dump; rm -f ~/home-finances/restore-test.dump"
```

(`hf` runs from the release folder, so give `hf restore` a full path, as here.)

It restores into a separate database and compares it with the live one; the live
database is not touched. Drop the copy with the command it prints.

### Replace the live database from a backup

```powershell
age -d -i "$env:USERPROFILE\.config\home-finances\backup-identity.txt" -o restore-live.dump backups\homelab\<the backup>.dump.age
scp restore-live.dump homelab:home-finances/restore-live.dump; Remove-Item restore-live.dump
ssh homelab "home-finances/hf compose stop app && home-finances/hf restore ~/home-finances/restore-live.dump --replace-live --confirm home_finances && home-finances/hf compose up -d --wait app; rm -f ~/home-finances/restore-live.dump"
```

The database you had stays as `home_finances_replaced_…` until you drop it.

## Going live with a real bank

Plaid production access is a deliberate, one-time switch. Do it in this order.

**Ruling (2026-11-23): this server's database is the real-data database.** The
general advice in [local-development.md](local-development.md#going-live-real-banks-a-deliberate-opt-in)
to keep real data in a separate database is met here by removing the server's one
Sandbox connection before switching (step 2); the pre-flight then finds no Sandbox
data. The server also keeps its own `TOKEN_ENCRYPTION_KEY`: it was made on the
server, and the only token it ever protected was a Sandbox one, already erased.

1. **Deploy** the release that has attach (`npm run deploy`).
2. **Remove the Sandbox connection** while the server is still on Sandbox (Sandbox
   connections are hidden once it is on production): Connections → the
   disconnected Sandbox bank → *Delete saved history…* → type `DELETE`. It needs
   no Plaid credentials. Leftover Sandbox link attempts hold no token and are kept
   for the record.
3. **In the Plaid Dashboard (you):** production access is enabled for
   Transactions, your bank shows as available on the OAuth institutions page, and
   `https://<server>.<your-tailnet>.ts.net/plaid/oauth` is added to the allowed
   redirect URIs.
4. **Edit `prod.env` on the server (you)**, for example `ssh -t homelab nano home-finances/prod.env`.
   Never paste these values anywhere else:

   ```text
   PLAID_ENV=production
   PLAID_LIVE_OPT_IN=yes
   PLAID_CLIENT_ID=<production client id>
   PLAID_SECRET=<production secret>
   PLAID_REDIRECT_URI=https://<server>.<your-tailnet>.ts.net/plaid/oauth
   ```

   Update the copy in your password manager.
5. **Restart the app** so it reads them: `ssh homelab home-finances/hf compose up -d --wait app`
   (Compose recreates the container when its settings changed). The app refuses to
   start if `PLAID_ENV=production` is set without `PLAID_LIVE_OPT_IN=yes`.
6. **Back up and run the checklist:** `ssh homelab home-finances/hf backup`, then
   `ssh homelab home-finances/hf preflight`. It must report 0 failing. Go through
   the "check" items yourself.
7. **Link the bank** (Connections → *Connect a bank*), choosing every account you
   want the first time. Then, for each account it brought in, *Use for…* the
   hand-entered account it is, and *Attach*. *Sync now* on Transactions fetches the
   transactions and balances (after that, the automatic sync keeps them current).
   From here on, do not roll back to a release older than the one that added
   attaching (see "Rollback undoes the app, not the database"); restore the
   pre-deploy backup instead.
8. **Back up again:** `ssh homelab home-finances/hf backup`.

## Tailscale sign-in (tsidp)

Optional. It makes the app open already signed in as each person on the tailnet.
The password keeps working throughout, so you can do this at your own pace and
undo it by blanking the `OIDC_*` lines in `prod.env`. Background and behaviour:
[auth.md](auth.md#signing-in-with-tailscale-oidc). `tsidp` is an experimental
community project: its own README calls it a work in progress, and it needs
`TAILSCALE_USE_WIP_CODE=1`. The image tag is pinned for that reason.

```
browser ──▶ app ──redirect──▶ https://idp.<your-tailnet>.ts.net (tsidp) ──redirect back──▶ app, signed in
```

tsidp is its own small compose project in `~/tsidp/`, shared by every app on the
server. It is not part of a Home Finances release, and deploying or rolling back
the app does not touch it. People who should be signed in automatically need
network access to the `idp` node (port 443) and to the server on the port in your
`APP_URL` (8444 on this server). The server itself must also reach the `idp` node
on port 443: the app calls it for discovery and the token exchange.

### 0. Deploy this release first

From the PC, `npm run deploy` the release that contains per-person sign-in
before touching any `OIDC_*` setting. This is safe: with the `OIDC_*` lines empty
or absent the app stays password-only.

### 1. Tailscale admin console (you)

1. **Tag and auth key.** In Access controls, add the tag to `tagOwners`, for
   example `"tag:idp": ["autogroup:admin"]`. Under Settings → Keys, generate an
   auth key: **one-time use, pre-approved, tagged `tag:idp`**, short expiry.
   Keep it for step 2 only. Passed on the command line as in step 2, it lands in
   shell history and in the container's configuration until the container is
   recreated; being one-time and short-lived is what makes that acceptable, and it
   is simpler than an env file, so that is what this runbook does.
2. **Grants.** Everyone who should sign in needs access to the idp node and the
   app, and admins need tsidp's admin page. Adjust the
   sources to your own people. Add these entries to your existing `grants` array
   (create the array if there is none) and do not change `acls`:

   ```json
     { "src": ["autogroup:member"], "dst": ["tag:idp"], "ip": ["443"] },
     { "src": ["autogroup:member"], "dst": ["<server>"], "ip": ["<port of APP_URL, 8444 here>"] },
     {
       "src": ["autogroup:admin"], "dst": ["tag:idp"],
       "app": { "tailscale.com/cap/tsidp": [{ "allow_admin_ui": true }] }
     }
   ```

   `<server>` is your server (its name or a tag). Leave out the second entry if
   your policy already lets those people reach the app. The server must reach
   `tag:idp` on 443 too. Here the server node is owned by a user (untagged), so the
   members entry covers it; if your server is tagged, also add
   `{ "src": ["tag:<server-tag>"], "dst": ["tag:idp"], "ip": ["443"] }`. The capability is what
   opens tsidp's admin page; without it only the sign-in endpoints work.
3. MagicDNS and HTTPS Certificates are already on (setup step 3).

### 2. Start tsidp (you, on the server)

```powershell
ssh homelab "mkdir -p tsidp"
scp deploy/tsidp/compose.yaml homelab:tsidp/compose.yaml
ssh -t homelab "cd tsidp && TS_AUTHKEY=<the key from step 1> docker compose up -d && docker compose logs --tail 30 tsidp"
```

`deploy/tsidp/compose.yaml` pins `ghcr.io/tailscale/tsidp` to a release tag. Check
https://github.com/tailscale/tsidp/releases before you start it; if there is a
newer release, confirm the tag exists
(`docker manifest inspect ghcr.io/tailscale/tsidp:<tag>`) and change the file on
purpose. The auth key is used only on the first start. The node's identity is
kept in the `tsidp-data` volume, so later restarts (`docker compose up -d`) need
no key and keep the same name.

The node appears in the machines list as `idp`. Its address is
`https://idp.<your-tailnet>.ts.net`; that is the `OIDC_ISSUER`. Open it in a
browser on your PC to see tsidp's own page.

### 3. Register the app as a client (you)

Open `https://idp.<your-tailnet>.ts.net` as an admin, choose **Create Client**,
and give it:

- a name, such as `Home Finances`;
- the redirect URI `https://<server>.<your-tailnet>.ts.net:8444/api/auth/callback/oidc`
  (the `APP_URL` in `prod.env`, with its port, plus `/api/auth/callback/oidc`).

tsidp shows the **client ID and secret once**. Put both in your password manager
right away.

### 4. Edit `prod.env` (you)

```sh
ssh -t homelab nano home-finances/prod.env
```

```text
OIDC_ISSUER=https://idp.<your-tailnet>.ts.net
OIDC_CLIENT_ID=<client id>
OIDC_CLIENT_SECRET=<client secret>
OIDC_PROVIDER_NAME=Tailscale
```

Update the copy in your password manager. The app refuses to start if the issuer
is set without the id and secret, or if the issuer is not `https://`.

The app container must be able to resolve `idp.<your-tailnet>.ts.net`. Check it
once the release that has this feature is deployed. `ssh homelab`, then run:

```sh
~/home-finances/hf compose exec app node -e "fetch('https://idp.<your-tailnet>.ts.net/.well-known/openid-configuration').then(r=>console.log(r.status))"
```

`200` means all is well. If it fails with a name-resolution error, the container's
default DNS does not know MagicDNS names. Add to the `app` service in
`compose.prod.yaml`, commit and deploy:

```yaml
    dns: [100.100.100.100]   # Tailscale's resolver, answers *.ts.net
```

and run the check again. (It is deliberately not in the file until a check shows
it is needed.)

### 5. Link people, then restart the app

```powershell
ssh -t homelab home-finances/hf users list
ssh -t homelab home-finances/hf users link you@example.com <your-tailscale-login>
ssh -t homelab home-finances/hf users add --no-password
ssh -t homelab home-finances/hf users link partner@example.com <their-tailscale-login>
ssh homelab home-finances/hf compose up -d --wait app
```

`users link` only writes rows, so linking before the restart changes nothing for
anyone until the app picks up the `OIDC_*` lines. `users add` asks for the name and email at prompts; `--no-password` is for
someone who will sign in only through Tailscale. If the existing shared sign-in
should become yours, `users rename <current-email> --name "<your name>"` (and
`--email <new>`) changes it in place; household data does not move. Give each
Tailscale login **exactly as the admin console's Users page shows it** (the app
lower-cases it when comparing). A GitHub login is linked as `name@github`, as the
console shows it, even though tsidp sends it with its own address appended. Keep a password on at least your own sign-in:
`users unlink` refuses to leave someone with no way in.

### 6. Check it

1. On your PC, open your `APP_URL` (`https://<server>.<your-tailnet>.ts.net:8444` here) in a private
   window: you should land on the app signed in as yourself, with "Signed in as
   …" at the top.
2. Sign out. You should get the login page with **Sign in with Tailscale**; use it
   and you are back in.
3. Have each person open the app on their own device: each lands signed in as
   themselves. The People page lists everyone.
4. A password sign-in on the login page still works.
5. Someone on the tailnet who is not linked sees "Your Tailscale account isn't set
   up for Home Finances." and nothing is created for them.

### Troubleshooting

| Symptom | Cause and fix |
|---|---|
| "Tailscale sign-in isn't available right now." | The app could not read the provider's settings or reach it. Run the `fetch` check from step 4. Name does not resolve: add the `dns:` line. Connection refused or timeout: `ssh homelab "cd tsidp && docker compose ps && docker compose logs --tail 50 tsidp"`, and make sure the `idp` node is online. |
| "Your Tailscale account isn't set up…" | That login is not linked. `hf users list`, then `hf users link <email> <login>`. |
| "Tailscale sign-in didn't work." | Most often a redirect URI that does not match the one registered in tsidp exactly (scheme, host, port, path), or a wrong client secret. Fix it in tsidp's admin page or `prod.env`, then restart the app. |
| Tailscale sign-in says "didn't work" only on some addresses. | The app was opened on a host other than `APP_URL`, so the sign-in state cookie was set on the wrong host. Use the `APP_URL` address. |
| The first sign-in after the app starts hangs, password sign-in included. | **Known limitation.** The sign-in library has no timeout when it reads the provider's settings. If the issuer accepts a connection but never answers, the first auth request after the app starts can stall. Restarting tsidp (`cd ~/tsidp && docker compose restart`) or the app (`hf compose up -d --force-recreate app`) clears it. To take the provider out of the picture, blank the `OIDC_*` lines and restart the app. |
| The browser keeps showing the login page instead of signing in. | It has the `hf_manual_signin` cookie from a sign-out. Use **Sign in with Tailscale** once; that clears it. |
| tsidp came back as a new node with no clients. | Its `tsidp-data` volume was removed. Start it again with a new auth key (step 2) and register the client again, then update `prod.env`. |

### Turning it off

Blank the four `OIDC_*` lines in `prod.env`, then
`ssh homelab home-finances/hf compose up -d --wait app`. The app is password-only
again; links stay in the database. Optionally stop tsidp too:
`ssh homelab "cd tsidp && docker compose down"` (keeps its volume).

### Other apps on the server

The same tsidp serves any app that speaks OIDC; none of this is specific to
Home Finances.

- **OIDC apps** (Vikunja natively; Home Assistant through a community
  integration): register each as another client in tsidp's admin page, with that
  app's own redirect URI. They get the same "already signed in" result.
- **Header-auth apps** (Grafana and similar): put each behind its own Tailscale
  sidecar so that only Tailscale Serve can reach it, then trust
  `Tailscale-User-Login`. Do not trust those headers on anything that other local
  processes can reach: Home Assistant and matter-server run with host networking
  and can reach loopback ports.
- **Who may reach** an app is the Tailscale grants. **What they may do** stays in
  each app.

## Not done yet

- **Content-Security-Policy** is still not set. That is acceptable while only your
  tailnet can reach the app; add and test one before any internet exposure.
- The server user is in the `docker` group, which is equivalent to root on that
  machine. Treat SSH access to it accordingly.
