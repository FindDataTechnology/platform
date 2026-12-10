// checkRepoInFlight: refuse a busy repo; allow a clean one.
import test from "node:test";
import assert from "node:assert/strict";
import { checkRepoInFlight, assertRepoDispatchable } from "./tide-repo-inflight.mjs";

// A fake git that answers the three probes.
function fakeGit({ dirty = 0, commitAgoMins = 9999, branch = "mine" } = {}) {
  return (args) => {
    const cmd = args.join(" ");
    if (cmd.startsWith("status --porcelain")) return Array.from({ length: dirty }, (_, i) => `M file${i}.js`).join("\n");
    if (cmd === "rev-parse --abbrev-ref HEAD") return branch;
    if (cmd.startsWith("log -1 --format=%ct")) return String(Math.floor(Date.now() / 1000) - commitAgoMins * 60);
    return "";
  };
}

test("clean repo -> not in flight", () => {
  const r = checkRepoInFlight("/x", { git: fakeGit({ dirty: 0, commitAgoMins: 9999 }) });
  assert.equal(r.inFlight, false);
  assert.equal(r.dirtyFiles, 0);
});

test("too many dirty files -> in flight (refuse dispatch)", () => {
  const r = checkRepoInFlight("/x", { git: fakeGit({ dirty: 12 }) });
  assert.equal(r.inFlight, true);
  assert.ok(r.reasons.some((x) => x.includes("dirty")));
});

test("very recent commit (another session) -> in flight", () => {
  const r = checkRepoInFlight("/x", { git: fakeGit({ commitAgoMins: 5 }) });
  assert.equal(r.inFlight, true);
  assert.ok(r.reasons.some((x) => x.includes("recent commit")));
});

test("foreign branch (expectBranch mismatch) -> in flight", () => {
  const r = checkRepoInFlight("/x", { git: fakeGit({ branch: "someone-else" }), expectBranch: "mine" });
  assert.equal(r.inFlight, true);
  assert.ok(r.reasons.some((x) => x.includes("branch")));
});

test("assertRepoDispatchable throws structured REPO_IN_FLIGHT, and the override lets it pass", () => {
  assert.throws(() => assertRepoDispatchable("/x", { git: fakeGit({ dirty: 20 }) }), (e) => e.code === "REPO_IN_FLIGHT");
  // override = raise thresholds so it no longer trips
  const ok = assertRepoDispatchable("/x", { git: fakeGit({ dirty: 20 }), dirtyThreshold: 100 });
  assert.equal(ok.inFlight, false);
});
