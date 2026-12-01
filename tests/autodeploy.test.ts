import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// Runs deploy/server/autodeploy.sh for real, against a fake `curl` that serves
// fixture files instead of GitHub, and a fixture archive whose release.sh only
// records that it ran. Needs Linux with sh, jq, flock and tar (CI's runner has
// them); skipped elsewhere.
const has = (cmd: string) => spawnSync("sh", ["-c", `command -v ${cmd}`]).status === 0;
const runnable = process.platform !== "win32" && ["jq", "flock", "tar"].every(has);

const SCRIPT = path.resolve("deploy/server/autodeploy.sh");
const SHA = "0123456789abcdef0123456789abcdef01234567";
const ID = SHA.slice(0, 12);

const FAKE_CURL = `#!/bin/sh
out=""; url=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    -H|--max-time|--retry) shift 2 ;;
    http*) url="$1"; shift ;;
    *) shift ;;
  esac
done
echo "$url" >> "$FAKE_DIR/requests.log"
case "$url" in
  */commits/main) f=head ;;
  */actions/workflows/ci.yml/runs*) f=runs.json ;;
  */tar.gz/*) f=archive.tar.gz ;;
  *) exit 22 ;;
esac
[ -f "$FAKE_DIR/$f" ] || exit 22
if [ -n "$out" ]; then cp "$FAKE_DIR/$f" "$out"; else cat "$FAKE_DIR/$f"; fi
`;

const FAKE_RELEASE = `#!/bin/sh
set -eu
echo "$1 \${HF_DEPLOY_LOCK_HELD:-}" >> "$HF_HOME/release-calls"
exit "\${FAKE_RELEASE_EXIT:-0}"
`;

let root: string;
let home: string;
let fake: string;

function runs(...list: Array<{ status: string; conclusion: string | null; created_at: string; head_sha?: string }>) {
  writeFileSync(
    path.join(fake, "runs.json"),
    JSON.stringify({ workflow_runs: list.map((r) => ({ head_sha: SHA, ...r })) }),
  );
}

/** Builds the fixture archive; `top` is the folder name GitHub would use. */
function archive(top = `home-finances-${SHA}`) {
  const dir = path.join(fake, "build", top, "deploy", "server");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "release.sh"), FAKE_RELEASE);
  execFileSync("tar", ["-czf", path.join(fake, "archive.tar.gz"), "-C", path.join(fake, "build"), top]);
}

function run(args: string[] = [], env: Record<string, string> = {}) {
  return spawnSync("sh", [SCRIPT, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${path.join(fake, "bin")}:${process.env.PATH}`,
      HF_HOME: home,
      FAKE_DIR: fake,
      HF_GITHUB_API: "https://api.example.test",
      HF_CODELOAD: "https://codeload.example.test",
      ...env,
    },
  });
}

const requests = () => (existsSync(path.join(fake, "requests.log")) ? readFileSync(path.join(fake, "requests.log"), "utf8") : "");
const releaseCalls = () =>
  existsSync(path.join(home, "release-calls")) ? readFileSync(path.join(home, "release-calls"), "utf8") : "";
const last = () => readFileSync(path.join(home, "autodeploy.last"), "utf8");

describe.skipIf(!runnable)("autodeploy.sh", () => {
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "hf-autodeploy-"));
    home = path.join(root, "home");
    fake = path.join(root, "fake");
    mkdirSync(path.join(home, "releases"), { recursive: true });
    mkdirSync(path.join(fake, "bin"), { recursive: true });
    writeFileSync(path.join(fake, "bin", "curl"), FAKE_CURL, { mode: 0o755 });
    writeFileSync(path.join(fake, "head"), SHA);
    runs({ status: "completed", conclusion: "success", created_at: "2026-12-01T10:00:00Z" });
    archive();
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("deploys main's head once its CI push run succeeded, holding the deploy lock", () => {
    const result = run();
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(releaseCalls()).toBe(`${ID} 1\n`);
    expect(existsSync(path.join(home, "releases", ID, "deploy", "server", "release.sh"))).toBe(true);
    expect(existsSync(path.join(home, "releases", `${ID}.partial`))).toBe(false);
    expect(existsSync(path.join(home, "releases", `${ID}.tar.gz`))).toBe(false);
    expect(last()).toMatch(new RegExp(` ${SHA} deployed\\n$`));
    expect(requests()).toContain(`https://api.example.test/repos/Doogan1/home-finances/actions/workflows/ci.yml/runs?head_sha=${SHA}&branch=main&event=push`);
    expect(requests()).toContain(`https://codeload.example.test/Doogan1/home-finances/tar.gz/${SHA}`);
  });

  it("does nothing when main's head is already live", () => {
    mkdirSync(path.join(home, "releases", ID));
    symlinkSync(path.join(home, "releases", ID), path.join(home, "current"));
    expect(run().status).toBe(0);
    expect(requests()).not.toContain("tar.gz");
    expect(requests()).not.toContain("/runs");
    expect(releaseCalls()).toBe("");
  });

  it.each([
    ["still running", [{ status: "in_progress", conclusion: null, created_at: "2026-12-01T10:00:00Z" }]],
    ["failed", [{ status: "completed", conclusion: "failure", created_at: "2026-12-01T10:00:00Z" }]],
    [
      "re-run after a success, still running",
      [
        { status: "completed", conclusion: "success", created_at: "2026-12-01T10:00:00Z" },
        { status: "queued", conclusion: null, created_at: "2026-12-01T11:00:00Z" },
      ],
    ],
    ["missing", []],
  ])("waits when CI for that commit is %s", (_label, list) => {
    runs(...list);
    const result = run();
    expect(result.status).toBe(0);
    expect(requests()).not.toContain("tar.gz");
    expect(releaseCalls()).toBe("");
    expect(existsSync(path.join(home, "autodeploy.failed"))).toBe(false);
  });

  it("ignores runs for other commits", () => {
    runs({ status: "completed", conclusion: "success", created_at: "2026-12-01T10:00:00Z", head_sha: "f".repeat(40) });
    expect(run().status).toBe(0);
    expect(releaseCalls()).toBe("");
  });

  it("skips a commit that already failed to deploy", () => {
    writeFileSync(path.join(home, "autodeploy.failed"), `${SHA}\n`);
    expect(run().status).toBe(0);
    expect(requests()).not.toContain("tar.gz");
    expect(releaseCalls()).toBe("");
  });

  it("asks GitHub nothing while paused", () => {
    writeFileSync(path.join(home, "autodeploy.paused"), "");
    const result = run();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("paused");
    expect(requests()).toBe("");
  });

  it("marks the commit failed when its release fails", () => {
    const result = run([], { FAKE_RELEASE_EXIT: "1" });
    expect(result.status).not.toBe(0);
    expect(readFileSync(path.join(home, "autodeploy.failed"), "utf8")).toBe(`${SHA}\n`);
    expect(last()).toMatch(new RegExp(` ${SHA} failed\\n$`));
  });

  it("refuses an archive of another commit", () => {
    rmSync(path.join(fake, "build"), { recursive: true });
    archive(`home-finances-${"e".repeat(40)}`);
    const result = run();
    expect(result.status).not.toBe(0);
    expect(existsSync(path.join(home, "releases", ID))).toBe(false);
    expect(existsSync(path.join(home, "releases", `${ID}.partial`))).toBe(false);
    expect(releaseCalls()).toBe("");
    expect(last()).toMatch(/ bad-archive\n$/);
  });

  it("only says what it would do with --dry-run", () => {
    const result = run(["--dry-run"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`would deploy ${ID}`);
    expect(requests()).not.toContain("tar.gz");
    expect(releaseCalls()).toBe("");
    expect(existsSync(path.join(home, "autodeploy.last"))).toBe(false);
  });

  it("changes nothing when GitHub cannot be reached", () => {
    rmSync(path.join(fake, "head"));
    const result = run();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("trying again next time");
    expect(releaseCalls()).toBe("");
  });

  it("refuses an answer that is not a commit id", () => {
    writeFileSync(path.join(fake, "head"), "<html>rate limited</html>");
    expect(run().status).not.toBe(0);
    expect(releaseCalls()).toBe("");
  });

  it("leaves a manual deploy alone", () => {
    // Hold deploy.lock the way release.sh does while a manual deploy runs.
    const holder = spawnSync("sh", ["-c", `exec 7> "${home}/deploy.lock"; flock -n 7 && HF_HOME="${home}" PATH="${path.join(fake, "bin")}:$PATH" FAKE_DIR="${fake}" HF_GITHUB_API=https://api.example.test HF_CODELOAD=https://codeload.example.test sh "${SCRIPT}"`], {
      encoding: "utf8",
    });
    expect(holder.status).toBe(0);
    expect(holder.stdout).toContain("another deploy is running");
    expect(releaseCalls()).toBe("");
  });
});
