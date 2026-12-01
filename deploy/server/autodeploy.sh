#!/bin/sh
# Runs ON the server, from home-finances-autodeploy.timer every few minutes.
# release.sh installs it as ~/home-finances/autodeploy.sh but never turns the
# timer on: the person does that by hand (docs/homelab-deployment.md, "How
# changes reach the server").
#
#   autodeploy.sh            deploy the newest commit on main whose CI passed, if it is not live yet
#   autodeploy.sh --dry-run  say what it would do; change nothing
#
# It only ever pulls. It asks GitHub's public API (no token) for main's head and
# for that exact commit's CI result, downloads that commit's archive, and runs
# the release's own release.sh, which backs up, migrates, starts and checks it.
# GitHub holds no key to this machine.
#
# Files in ~/home-finances:
#   autodeploy.paused  if present, do nothing (`hf autodeploy pause`; a rollback creates it)
#   autodeploy.failed  commits whose release failed; skipped until `hf autodeploy retry <sha>`
#   autodeploy.last    "<UTC time> <commit> <deployed|failed|bad-archive>"
set -eu
HF_HOME="${HF_HOME:-$HOME/home-finances}"
HF_REPO="${HF_REPO:-Doogan1/home-finances}"
HF_GITHUB_API="${HF_GITHUB_API:-https://api.github.com}"
HF_CODELOAD="${HF_CODELOAD:-https://codeload.github.com}"

dry_run=0
case "${1:-}" in
  "") ;;
  --dry-run) dry_run=1 ;;
  *) echo "usage: autodeploy.sh [--dry-run]" >&2; exit 2 ;;
esac

now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
log() { printf '%s autodeploy: %s\n' "$(now)" "$*"; }
record() { printf '%s %s %s\n' "$(now)" "$2" "$1" > "$HF_HOME/autodeploy.last"; }
fetch() { curl -fsS --max-time 60 --retry 2 -H "User-Agent: home-finances-autodeploy" "$@"; }

mkdir -p "$HF_HOME/releases"
exec 8> "$HF_HOME/autodeploy.lock"
flock -n 8 || { log "another run is still going"; exit 0; }

if [ -e "$HF_HOME/autodeploy.paused" ]; then
  log "paused ($HF_HOME/autodeploy.paused exists; hf autodeploy resume to resume)"
  exit 0
fi

# 1. Which commit is main?
sha="$(fetch -H "Accept: application/vnd.github.sha" "$HF_GITHUB_API/repos/$HF_REPO/commits/main")" || {
  log "could not ask GitHub which commit main is; trying again next time"
  exit 0
}
case "$sha" in
  *[!0-9a-f]* | "") log "GitHub's answer for main is not a commit id; not deploying"; exit 1 ;;
esac
[ "${#sha}" -eq 40 ] || { log "GitHub's answer for main is not a full commit id; not deploying"; exit 1; }
id="$(printf '%s' "$sha" | cut -c1-12)"

live=""
[ -L "$HF_HOME/current" ] && live="$(basename "$(readlink -f "$HF_HOME/current")")"
if [ "$id" = "$live" ]; then
  log "$id is live; nothing to do"
  exit 0
fi
if [ -f "$HF_HOME/autodeploy.failed" ] && grep -qx "$sha" "$HF_HOME/autodeploy.failed"; then
  log "$id failed to deploy before; skipping it (hf autodeploy retry $sha to try again)"
  exit 0
fi

# 2. Did CI pass for exactly that commit, as pushed to main? The newest run
# decides, so a re-run that is still going means wait.
runs="$(fetch -H "Accept: application/vnd.github+json" \
  "$HF_GITHUB_API/repos/$HF_REPO/actions/workflows/ci.yml/runs?head_sha=$sha&branch=main&event=push&per_page=20")" || {
  log "could not ask GitHub for the CI result of $id; trying again next time"
  exit 0
}
ci="$(printf '%s' "$runs" | jq -r --arg sha "$sha" '
  [.workflow_runs[] | select(.head_sha == $sha)] | sort_by(.created_at) | last
  | if . == null then "none" elif .status != "completed" then "pending" else (.conclusion // "unknown") end')" || {
  log "GitHub's CI answer for $id could not be read; trying again next time"
  exit 0
}
case "$ci" in
  success) ;;
  none | pending) log "CI for $id has not finished; trying again next time"; exit 0 ;;
  *) log "CI for $id finished as \"$ci\"; not deploying it"; exit 0 ;;
esac

if [ "$dry_run" = 1 ]; then
  log "would deploy $id (live now: ${live:-nothing})"
  exit 0
fi

# 3. One deploy at a time: release.sh takes the same lock for a manual `npm run deploy`.
exec 7> "$HF_HOME/deploy.lock"
flock -n 7 || { log "another deploy is running; trying again next time"; exit 0; }

# 4. That exact commit's files, the same ones `git archive` would send.
release="$HF_HOME/releases/$id"
if [ ! -d "$release" ]; then
  archive="$HF_HOME/releases/$id.tar.gz"
  partial="$release.partial"
  rm -rf "$archive" "$partial"
  if ! fetch -o "$archive" "$HF_CODELOAD/$HF_REPO/tar.gz/$sha"; then
    rm -f "$archive"
    log "could not download $id; trying again next time"
    exit 0
  fi
  top="$(tar -tzf "$archive" | head -n 1)" || top=""
  case "$top" in
    *-"$sha"/) ;;
    *)
      rm -f "$archive"
      record bad-archive "$sha"
      log "the download for $id is not that commit's archive (it starts with \"$top\"); not deploying"
      exit 1
      ;;
  esac
  mkdir "$partial"
  if ! tar -xzf "$archive" -C "$partial" --strip-components=1; then
    rm -rf "$archive" "$partial"
    record bad-archive "$sha"
    log "could not unpack $id; not deploying"
    exit 1
  fi
  rm -f "$archive"
  mv "$partial" "$release"
fi

# 5. The release's own release.sh does the rest, and restarts the previous release if this one fails.
log "deploying $id (live now: ${live:-nothing})"
if HF_DEPLOY_LOCK_HELD=1 sh "$release/deploy/server/release.sh" "$id"; then
  record deployed "$sha"
  log "$id is live"
else
  echo "$sha" >> "$HF_HOME/autodeploy.failed"
  record failed "$sha"
  log "the release of $id failed; it will be skipped until: hf autodeploy retry $sha"
  exit 1
fi
