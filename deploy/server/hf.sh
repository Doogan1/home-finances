#!/bin/sh
# Installed by release.sh as ~/home-finances/hf. Everyday commands for the
# running release:
#
#   ~/home-finances/hf compose ps | logs app | exec db ...   (any docker compose command)
#   ~/home-finances/hf backup                                (encrypted backup now)
#   ~/home-finances/hf restore <dump> [--target <db>] [--replace-live --confirm home_finances]
#   ~/home-finances/hf prune [--apply]                       (apply backup retention)
#   ~/home-finances/hf users list | add | link <email> <login> | ...   (the people; see scripts/users.mts)
#   ~/home-finances/hf preflight                             (the checklist for linking a real bank)
#   ~/home-finances/hf sync [<id> | --all]                   (list banks, or sync one or all now; the timer runs --all)
#   ~/home-finances/hf autodeploy status | pause | resume | retry <commit> | run [--dry-run]
set -eu
HF_HOME="${HF_HOME:-$HOME/home-finances}"
[ -L "$HF_HOME/current" ] || { echo "Nothing is deployed yet." >&2; exit 1; }
cd "$HF_HOME/current"
. ./deploy/server/env.sh "$HF_HOME/current"

command="${1:-}"
[ $# -gt 0 ] && shift
case "$command" in
  compose) exec docker compose "$@" ;;
  backup) exec sh ./deploy/server/backup.sh ;;
  restore) exec node scripts/restore.mjs "$@" ;;
  prune) exec node scripts/prune-backups.mjs "$HF_HOME/backups" "$@" ;;
  preflight)
    # The backups are on this machine, not in the container, so their age is worked out here.
    newest="$(ls -1t "$HF_HOME"/backups/*.dump.age 2>/dev/null | head -n 1 || true)"
    if [ -n "$newest" ]; then
      if modified="$(stat -c %Y "$newest" 2>/dev/null)"; then
        age=$(( ($(date +%s) - modified) / 3600 ))
        [ "$age" -ge 0 ] || age=0
        exec docker compose run --rm preflight npm run preflight -- --backup-age-hours "$age"
      fi
    fi
    exec docker compose run --rm preflight npm run preflight
    ;;
  users) exec docker compose run --rm users npm run users -- "$@" ;;
  sync)
    # Not while a deploy is running: it restarts the database and may migrate it.
    # The lock is only tested, then let go, so a sync never holds up a deploy.
    exec 7> "$HF_HOME/deploy.lock"
    flock -n 7 || { echo "A deploy is running; skipping this sync (the next one is within four hours)."; exit 0; }
    exec 7>&-
    exec docker compose run --rm sync npm run sync -- "$@"
    ;;
  autodeploy)
    sub="${1:-status}"
    [ $# -gt 0 ] && shift
    case "$sub" in
      status)
        timer="$(systemctl --user is-enabled home-finances-autodeploy.timer 2>/dev/null)" || timer="${timer:-not installed}"
        echo "Timer:        $timer"
        if [ -e "$HF_HOME/autodeploy.paused" ]; then echo "Paused:       yes (hf autodeploy resume)"; else echo "Paused:       no"; fi
        echo "Live release: $(basename "$(readlink -f "$HF_HOME/current")")"
        if [ -s "$HF_HOME/autodeploy.last" ]; then echo "Last attempt: $(cat "$HF_HOME/autodeploy.last")"; else echo "Last attempt: none yet"; fi
        if [ -s "$HF_HOME/autodeploy.failed" ]; then
          echo "Skipped until retried (hf autodeploy retry <commit>):"
          sed 's/^/  /' "$HF_HOME/autodeploy.failed"
        fi
        echo "Log:          journalctl --user -u home-finances-autodeploy -n 50"
        ;;
      pause) touch "$HF_HOME/autodeploy.paused"; echo "Automatic deploys paused." ;;
      resume) rm -f "$HF_HOME/autodeploy.paused"; echo "Automatic deploys resumed; the next check is within about five minutes." ;;
      retry)
        sha="${1:?usage: hf autodeploy retry <full commit id>}"
        if [ -f "$HF_HOME/autodeploy.failed" ]; then
          grep -vx "$sha" "$HF_HOME/autodeploy.failed" > "$HF_HOME/autodeploy.failed.new" || true
          mv "$HF_HOME/autodeploy.failed.new" "$HF_HOME/autodeploy.failed"
        fi
        echo "$sha will be tried again at the next check."
        ;;
      run) exec sh "$HF_HOME/autodeploy.sh" "$@" ;;
      *) echo "Usage: hf autodeploy status | pause | resume | retry <commit> | run [--dry-run]" >&2; exit 1 ;;
    esac
    ;;
  *)
    echo "Usage: hf compose <args> | backup | restore <dump> [...] | prune [--apply] | preflight | users <command> | sync [<id> | --all] | autodeploy <...>" >&2
    exit 1
    ;;
esac
