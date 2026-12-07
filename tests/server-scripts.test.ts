import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const SCRIPTS = ["env.sh", "hf.sh", "backup.sh", "release.sh", "autodeploy.sh"].map((f) => `deploy/server/${f}`);

describe("server shell scripts", () => {
  it.each(SCRIPTS)("%s is valid POSIX sh with LF line endings", (file) => {
    const text = readFileSync(file, "utf8");
    expect(text).not.toContain("\r");
    execFileSync("sh", ["-n", file]); // throws on a syntax error
  });

  it.each(SCRIPTS.filter((f) => !f.endsWith("env.sh")))("%s stops on the first error", (file) => {
    const text = readFileSync(file, "utf8");
    expect(text.startsWith("#!/bin/sh\n")).toBe(true);
    expect(text).toMatch(/^set -eu$/m);
  });

  it("keeps line endings LF on checkout and in git archive", () => {
    const attributes = readFileSync(".gitattributes", "utf8");
    expect(attributes).toMatch(/^\*\.sh text eol=lf$/m);
    expect(attributes).toMatch(/^deploy\/server\/systemd\/\* text eol=lf$/m);
  });

  it("the timer runs the backup nightly and catches up after downtime", () => {
    const timer = readFileSync("deploy/server/systemd/home-finances-backup.timer", "utf8");
    expect(timer).toMatch(/^OnCalendar=\*-\*-\* 03:30:00$/m);
    expect(timer).toMatch(/^Persistent=true$/m);
    const service = readFileSync("deploy/server/systemd/home-finances-backup.service", "utf8");
    expect(service).toMatch(/^ExecStart=%h\/home-finances\/hf backup$/m);
  });

  it("backup.sh never leaves a plaintext dump behind", () => {
    const text = readFileSync("deploy/server/backup.sh", "utf8");
    expect(text).toContain("command -v age");
    expect(text).toMatch(/^trap 'rm -f "\$work"\/\*\.dump .*' EXIT$/m);
  });

  it("backup.sh takes the lock before it installs its cleanup trap", () => {
    const text = readFileSync("deploy/server/backup.sh", "utf8");
    expect(text).toContain("flock -n 9");
    expect(text.indexOf("flock -n 9")).toBeLessThan(text.indexOf("trap '"));
  });

  it("hf preflight works out the newest encrypted backup's age on the server and passes it in", () => {
    const hf = readFileSync("deploy/server/hf.sh", "utf8");
    expect(hf).toContain('"$HF_HOME"/backups/*.dump.age');
    expect(hf).toContain('docker compose run --rm preflight npm run preflight -- --backup-age-hours "$age"');
  });

  it("hf users runs the users command in the one-off container and lists it in the usage", () => {
    const hf = readFileSync("deploy/server/hf.sh", "utf8");
    expect(hf).toContain('exec docker compose run --rm users npm run users -- "$@"');
    expect(hf).toMatch(/Usage:.* \| users <command>/);
  });

  it("the autodeploy timer checks every five minutes and runs the installed script", () => {
    const timer = readFileSync("deploy/server/systemd/home-finances-autodeploy.timer", "utf8");
    expect(timer).toMatch(/^OnBootSec=5min$/m);
    expect(timer).toMatch(/^OnUnitActiveSec=5min$/m);
    expect(timer).toMatch(/^WantedBy=timers\.target$/m);
    const service = readFileSync("deploy/server/systemd/home-finances-autodeploy.service", "utf8");
    expect(service).toMatch(/^Type=oneshot$/m);
    expect(service).toMatch(/^ExecStart=%h\/home-finances\/autodeploy\.sh$/m);
  });

  it("release.sh installs the autodeploy timer but nothing in deploy/ ever turns it on", () => {
    const release = readFileSync("deploy/server/release.sh", "utf8");
    expect(release).toContain('install -m 700 ./deploy/server/autodeploy.sh "$HF_HOME/autodeploy.sh"');
    expect(release).toContain("home-finances-autodeploy.service ./deploy/server/systemd/home-finances-autodeploy.timer");
    for (const file of SCRIPTS) {
      const text = readFileSync(file, "utf8");
      // `is-enabled` (hf autodeploy status) only reads the state.
      expect(text, file).not.toMatch(/\benable\b[^\n]*home-finances-autodeploy/);
    }
  });

  it("the sync timer syncs every bank every four hours and catches up after downtime", () => {
    const timer = readFileSync("deploy/server/systemd/home-finances-sync.timer", "utf8");
    expect(timer).toMatch(/^OnCalendar=\*-\*-\* 00\/4:00:00$/m);
    expect(timer).toMatch(/^Persistent=true$/m);
    expect(timer).toMatch(/^RandomizedDelaySec=/m);
    expect(timer).toMatch(/^WantedBy=timers\.target$/m);
    const service = readFileSync("deploy/server/systemd/home-finances-sync.service", "utf8");
    expect(service).toMatch(/^Type=oneshot$/m);
    expect(service).toMatch(/^ExecStart=%h\/home-finances\/hf sync --all$/m);
    expect(service).toMatch(/^TimeoutStartSec=/m);
  });

  it("release.sh installs and turns on the sync timer, like the backup timer", () => {
    const release = readFileSync("deploy/server/release.sh", "utf8");
    expect(release).toContain("home-finances-sync.service ./deploy/server/systemd/home-finances-sync.timer");
    expect(release).toMatch(/systemctl --user enable --now [^\n]*home-finances-sync\.timer/);
  });

  it("hf sync runs the sync command in the one-off container, and not while a deploy is running", () => {
    const hf = readFileSync("deploy/server/hf.sh", "utf8");
    expect(hf).toContain('exec docker compose run --rm sync npm run sync -- "$@"');
    expect(hf).toMatch(/Usage:.* \| sync \[<id> \| --all\]/);
    const sync = hf.slice(hf.indexOf("  sync)"), hf.indexOf('exec docker compose run --rm sync'));
    // Only checks the deploy lock (a deploy restarts the database); never holds it, so a deploy is not held up.
    expect(sync).toContain('exec 7> "$HF_HOME/deploy.lock"');
    expect(sync).toContain("flock -n 7");
    expect(sync).toContain("exec 7>&-");
  });

  it("release.sh takes the deploy lock before it changes anything, unless the caller holds it", () => {
    const release = readFileSync("deploy/server/release.sh", "utf8");
    expect(release).toContain('if [ "${HF_DEPLOY_LOCK_HELD:-}" != 1 ]; then');
    expect(release).toContain('exec 7> "$HF_HOME/deploy.lock"');
    expect(release.indexOf("flock -n 7")).toBeGreaterThan(0);
    expect(release.indexOf("flock -n 7")).toBeLessThan(release.indexOf('if [ "${1:-}" = "--rollback" ]'));
    expect(release.indexOf("flock -n 7")).toBeLessThan(release.indexOf("Building the images"));
  });

  it("a rollback pauses automatic deploys, so the timer does not redeploy what was rolled back", () => {
    const release = readFileSync("deploy/server/release.sh", "utf8");
    const rollback = release.slice(release.indexOf('if [ "${1:-}" = "--rollback" ]'), release.indexOf('id="${1:?'));
    expect(rollback).toContain('touch "$HF_HOME/autodeploy.paused"');
  });

  it("hf autodeploy can show, pause, resume, retry and run", () => {
    const hf = readFileSync("deploy/server/hf.sh", "utf8");
    for (const sub of ["status)", "pause)", "resume)", "retry)", "run)"]) expect(hf).toContain(sub);
    expect(hf).toContain('exec sh "$HF_HOME/autodeploy.sh" "$@"');
  });

  it("env.sh names the production project, file and env file", () => {
    const env = readFileSync("deploy/server/env.sh", "utf8");
    expect(env).toContain("export COMPOSE_PROJECT_NAME=home-finances");
    expect(env).toContain("export COMPOSE_FILE=compose.prod.yaml");
    expect(env).toContain('export COMPOSE_ENV_FILES="$HF_HOME/prod.env"');
    expect(env).toContain("export HF_MIGRATE_SERVICE=migrate");
    // compose.prod.yaml mounts the database from here and refuses without it.
    expect(env).toContain('HF_VAULT="${HF_VAULT:-/srv/hf-secure}"');
    expect(env).toContain("export HF_VAULT");
  });
});
