import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

// The workflow is the gate on main (docs/pull-request-workflow.md), and the
// homelab deploys only commits whose push run of it succeeded, so its shape is
// worth pinning down.
const text = readFileSync(".github/workflows/ci.yml", "utf8");
const ci = parse(text);

describe("CI workflow", () => {
  it("runs on pull requests and on pushes to main only", () => {
    expect(Object.keys(ci.on).sort()).toEqual(["pull_request", "push"]);
    expect(ci.on.push.branches).toEqual(["main"]);
    // pull_request_target would run fork code with a write token.
    expect(text).not.toContain("pull_request_target");
  });

  it("can only read the repository", () => {
    expect(ci.permissions).toEqual({ contents: "read" });
  });

  it("pins every action to a full commit id", () => {
    const uses = [...text.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1]);
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) expect(u).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
  });

  it("ci-ok needs every other job, always runs, and fails unless all succeeded", () => {
    const others = Object.keys(ci.jobs).filter((j) => j !== "ci-ok").sort();
    expect(others).toEqual(["checks", "e2e", "image"]);
    expect([...ci.jobs["ci-ok"].needs].sort()).toEqual(others);
    // A skipped required check counts as passing on GitHub, so ci-ok must never be skipped.
    expect(ci.jobs["ci-ok"].if).toBe("always()");
    const steps = JSON.stringify(ci.jobs["ci-ok"].steps);
    expect(steps).toContain("join(needs.*.result, ' ')");
    expect(steps).toContain('[ \\"$r\\" = success ] || exit 1');
  });

  it("runs the browser tests and the production image check", () => {
    expect(JSON.stringify(ci.jobs.e2e.steps)).toContain("npm run test:e2e");
    expect(JSON.stringify(ci.jobs.image.steps)).toContain("npm run verify:image");
  });

  it("never cancels a run on main", () => {
    expect(ci.concurrency["cancel-in-progress"]).toBe("${{ github.event_name == 'pull_request' }}");
  });
});
