# How changes reach main

Every change reaches `main` through a pull request on GitHub
(`Doogan1/home-finances`) whose CI is green. Nobody pushes to `main` directly,
admins included. Once automatic deploys are on, the homelab runs each new green
`main` by itself (see [homelab-deployment.md](homelab-deployment.md), "How changes
reach the server"). So **merging a PR is deploying it**.

```
branch ──push──▶ PR ──CI: checks, e2e, image ──▶ ci-ok green ──squash merge──▶ main
                                                                             │
                     homelab timer (every 5 min): main's push CI green? ─────┘──▶ release.sh
```

## For each change (sessions and people alike)

1. Work on a branch (`claude/<name>` for Claude sessions), commit as usual.
2. Push it and open a PR. The template asks about migrations and sensitive areas.
   ```
   git push -u origin HEAD
   gh pr create --base main --fill
   ```
3. Wait for the `ci-ok` check: `gh pr checks --watch`. It is green only when all of
   `checks` (lint, typecheck, unit, build, integration), `e2e` (Playwright against
   the dev stack) and `image` (the production image check, `npm run verify:image`)
   passed.
4. If GitHub says the branch is behind `main`, update it and let CI run again:
   `gh pr update-branch`.
5. **Merge only when the person asks.** Squash is the only allowed method:
   `gh pr merge --squash --delete-branch`.
6. If the PR has a destructive migration, pause automatic deploys before merging
   (`ssh homelab home-finances/hf autodeploy pause`) and deploy by hand when ready.

CI uses only throwaway values (the repository is public). Never add repository
secrets to it, and never switch it to `pull_request_target`.

## GitHub settings (the person does these once)

Do them **after** the PR that adds this file is merged, so `ci-ok` has run on `main`.

### 1. Merge options

Settings → General → Pull Requests:

- Untick **Allow merge commits** and **Allow rebase merging**. Leave **Allow squash
  merging** ticked, with the default message set to **Pull request title**.
- Tick **Always suggest updating pull request branches**.
- Tick **Automatically delete head branches**.

### 2. Actions

Settings → Actions → General:

- **Fork pull request workflows from outside collaborators:** *Require approval for
  all external contributors*.
- **Workflow permissions:** *Read repository contents and packages permissions*, and
  leave *Allow GitHub Actions to create and approve pull requests* unticked.

### 3. The ruleset on main

The rules are in [`.github/rulesets/main.json`](../.github/rulesets/main.json):

- a pull request is required (0 approvals, because GitHub does not let you approve
  your own PR), and squash is the only merge method;
- `ci-ok` from GitHub Actions must pass, on a branch that is up to date with `main`;
- no force pushes, no deleting `main`, linear history;
- **nobody can bypass it**, admins included.

Create it from a terminal signed in to `gh` as the repository owner:

```
gh api -X POST repos/Doogan1/home-finances/rulesets --input .github/rulesets/main.json
```

Or by hand: Settings → Rules → Rulesets → New branch ruleset, name `main`,
enforcement *Active*, bypass list empty, target *Include default branch*. Tick
*Restrict deletions*, *Require linear history*, *Require a pull request before
merging* (0 approvals, allowed merge methods: Squash), *Require status checks to
pass* (tick *Require branches to be up to date*, add `ci-ok` with source *GitHub
Actions*) and *Block force pushes*.

### 4. Check it worked

```
gh api repos/Doogan1/home-finances/rules/branches/main --jq '.[].type'
```

It should list `deletion`, `non_fast_forward`, `required_linear_history`,
`pull_request` and `required_status_checks`. Then `git push origin HEAD:main` from
any branch must be refused.

To change the rules later, edit the JSON in a PR and, after merging, apply it with
`gh api -X PUT repos/Doogan1/home-finances/rulesets/<id> --input .github/rulesets/main.json`
(the id is in `gh api repos/Doogan1/home-finances/rulesets`).

## First rollout, in order

1. Merge the PR that adds this workflow (the last change that may still land the old way).
2. Apply the GitHub settings above.
3. On the PC, `git checkout main && git pull`, then deploy that release by hand once with `npm run deploy`, which installs the
   automatic-deploy files on the server.
4. Turn automatic deploys on (homelab-deployment.md, "How changes reach the server").
5. The next merged PR should go live by itself; check with `ssh homelab home-finances/hf autodeploy status`.
