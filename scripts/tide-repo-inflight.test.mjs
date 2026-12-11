// checkRepoInFlight: refuse a BUSY repo, pass a clean one, and say "unknown"
// when the only "dirt" is a stale-checkout phantom.
//
// The 2026-12-11 defect: recency alone refused, so a freshly set-up clean
// worktree (one proposal commit, zero edits) needed --allow-in-flight. The
// judgement is now a conjunction (recent AND dirty) plus a third state.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkRepoInFlight, assertRepoDispatchable } from "./tide-repo-inflight.mjs";

// A fake git that answers every probe the guard can make. Unknown probes THROW,
// like real git on an unknown ref — silently returning "" would make the phantom
// detector read every path as equal.
function fakeGit({ dirtyPaths = [], commitAgoMins = 9999, branch = "mine", upstream = null, phantom = false } = {}) {
  return (args) => {
    const cmd = args.join(" ");
    if (cmd === "status --porcelain") return dirtyPaths.map((p) => ` M ${p}`).join("\n");
    if (cmd === "rev-parse --abbrev-ref HEAD") return branch;
    if (cmd === "log -1 --format=%ct") return String(Math.floor(Date.now() / 1000) - commitAgoMins * 60);
    if (args[0] === "rev-parse" && args[1] === "--verify") {
      const ref = args[args.length - 1];
      if (upstream && ref === upstream) return "ref-oid";
      if (upstream && ref.startsWith(`${upstream}:`)) {
        const p = ref.slice(upstream.length + 1);
        return phantom ? `blob-${p}` : `blob-upstream-${p}`;
      }
      throw new Error(`unknown ref ${ref}`);
    }
    if (args[0] === "hash-object") return `blob-${args[args.length - 1]}`;
    throw new Error(`unexpected git ${cmd}`);
  };
}

const many = (n) => Array.from({ length: n }, (_, i) => `file${i}.js`);

// ── the conjunction ─────────────────────────────────────────────────────────
test("clean recent-commit tree passes (a fresh worktree is not an active edit)", () => {
  const r = checkRepoInFlight("/x", { git: fakeGit({ dirtyPaths: [], commitAgoMins: 1 }) });
  assert.equal(r.inFlight, false);
  assert.equal(r.unknown, false);
  assert.equal(r.dirtyFiles, 0);
  assert.equal(r.recentCommitMins, 1, "recency is still reported as context");
});

test("recent commit + dirty files -> in flight (someone is really editing)", () => {
  const r = checkRepoInFlight("/x", { git: fakeGit({ dirtyPaths: many(2), commitAgoMins: 5 }) });
  assert.equal(r.inFlight, true);
  const why = r.reasons.join(" ; ");
  assert.match(why, /recent commit 5min/);
  assert.match(why, /2 uncommitted file/);
});

test("old commits + a few dirty files -> not in flight (pre-existing dirt, not an edit in progress)", () => {
  const r = checkRepoInFlight("/x", { git: fakeGit({ dirtyPaths: many(2), commitAgoMins: 9999 }) });
  assert.equal(r.inFlight, false);
  assert.equal(r.dirtyFiles, 2);
});

test("many dirty files refuse regardless of recency", () => {
  const r = checkRepoInFlight("/x", { git: fakeGit({ dirtyPaths: many(12), commitAgoMins: 9999 }) });
  assert.equal(r.inFlight, true);
  assert.ok(r.reasons.some((x) => x.includes("dirty: 12")));
});

test("foreign branch (expectBranch mismatch) -> in flight", () => {
  const r = checkRepoInFlight("/x", { git: fakeGit({ branch: "someone-else" }), expectBranch: "mine" });
  assert.equal(r.inFlight, true);
  assert.ok(r.reasons.some((x) => x.includes("branch")));
});

test("clean repo -> not in flight", () => {
  const r = checkRepoInFlight("/x", { git: fakeGit({ dirtyPaths: [], commitAgoMins: 9999 }) });
  assert.equal(r.inFlight, false);
  assert.equal(r.dirtyFiles, 0);
});

// ── the third state: stale-checkout phantom ─────────────────────────────────
test("stale index (status dirt, content == upstream) -> unknown, not a pass and not a refusal", () => {
  const r = checkRepoInFlight("/x", {
    git: fakeGit({ dirtyPaths: many(3), commitAgoMins: 1, upstream: "origin/main", phantom: true }),
  });
  assert.equal(r.inFlight, false, "phantom dirt must not refuse");
  assert.equal(r.unknown, true, "and must not read as green either");
  assert.equal(r.statusDirtyFiles, 3, "what git reported is still visible");
  assert.equal(r.dirtyFiles, 0, "but none of it counts as dirt");
  assert.ok(r.unknowns.some((x) => x.includes("stale index")));
});

test("partial phantom (content really differs upstream) -> in flight, not unknown", () => {
  const r = checkRepoInFlight("/x", {
    git: fakeGit({ dirtyPaths: many(2), commitAgoMins: 1, upstream: "origin/main", phantom: false }),
  });
  assert.equal(r.inFlight, true);
  assert.equal(r.unknown, false);
});

test("no upstream ref (offline clone) -> phantom cannot be proven, dirt stands", () => {
  const r = checkRepoInFlight("/x", {
    git: fakeGit({ dirtyPaths: many(2), commitAgoMins: 1, upstream: null }),
  });
  assert.equal(r.inFlight, true, "cannot prove phantom => conservative refusal");
  assert.equal(r.unknown, false);
});

test("untracked files are never phantoms (new work is real dirt)", () => {
  const git = (args) => {
    const cmd = args.join(" ");
    if (cmd === "status --porcelain") return "?? new-file.js";
    if (cmd === "rev-parse --abbrev-ref HEAD") return "mine";
    if (cmd === "log -1 --format=%ct") return String(Math.floor(Date.now() / 1000) - 60);
    if (args[0] === "rev-parse" && args[1] === "--verify") return "ref-oid";
    if (args[0] === "hash-object") return "blob-new-file.js";
    throw new Error(`unexpected git ${cmd}`);
  };
  const r = checkRepoInFlight("/x", { git });
  assert.equal(r.inFlight, true, "recent commit + a new file is a live edit");
  assert.equal(r.unknown, false);
});

// ── the throwing face ───────────────────────────────────────────────────────
test("assertRepoDispatchable: clean recent tree passes without an override", () => {
  const r = assertRepoDispatchable("/x", { git: fakeGit({ dirtyPaths: [], commitAgoMins: 1 }) });
  assert.equal(r.inFlight, false);
});

test("assertRepoDispatchable throws structured REPO_IN_FLIGHT, and the override lets it pass", () => {
  assert.throws(
    () => assertRepoDispatchable("/x", { git: fakeGit({ dirtyPaths: many(20) }) }),
    (e) => e.code === "REPO_IN_FLIGHT",
  );
  // override = raise thresholds so it no longer trips
  const ok = assertRepoDispatchable("/x", { git: fakeGit({ dirtyPaths: many(20) }), dirtyThreshold: 100 });
  assert.equal(ok.inFlight, false);
});

test("assertRepoDispatchable reports unknown with its own code, never a silent pass", () => {
  assert.throws(
    () => assertRepoDispatchable("/x", {
      git: fakeGit({ dirtyPaths: many(2), commitAgoMins: 1, upstream: "origin/main", phantom: true }),
    }),
    (e) => e.code === "REPO_IN_FLIGHT_UNKNOWN" && /cannot judge/.test(e.message),
  );
});

// ── real git: the injected shape must match what git actually emits ──────────
// The guard's upstream IS git. A porcelain line for an index-clean/worktree-
// modified file begins with a SPACE (" M a.txt"); a whole-output trim (the old
// runner did that) shifts every path by one char and silently disables the
// phantom judgement. This fixture pins the REAL bytes, not a hand-written shape.
test("real git: clean passes, phantom is unknown, a real edit refuses", () => {
  const git = (cwd, ...args) =>
    execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "inflight-real-"));
  const origin = path.join(root, "origin.git");
  git(root, "init", "-q", "--bare", origin);
  // Pin the default branch end-to-end: CI runners have no init.defaultBranch
  // (git defaults to `master`), so without this the later `push origin main`
  // fails AND clone b checks out an unborn branch (cdc20216 shard 6).
  execFileSync("git", ["--git-dir", origin, "symbolic-ref", "HEAD", "refs/heads/main"], { stdio: "ignore" });

  const a = path.join(root, "a");
  git(root, "clone", "-q", origin, a);
  git(a, "config", "user.email", "t@example.invalid");
  git(a, "config", "user.name", "t");
  git(a, "checkout", "-qb", "main");
  fs.writeFileSync(path.join(a, "a.txt"), "a\n");
  git(a, "add", "-A");
  git(a, "commit", "-qm", "init");
  git(a, "push", "-q", "origin", "HEAD:main");

  const b = path.join(root, "b");
  git(root, "clone", "-q", origin, b);

  // 1. clean tree -> pass (no override)
  const clean = checkRepoInFlight(b);
  assert.equal(clean.inFlight, false);
  assert.equal(clean.unknown, false);

  // upstream moves ahead; b fetches but keeps its OLD HEAD
  fs.writeFileSync(path.join(a, "a.txt"), "new\n");
  git(a, "commit", "-qam", "second");
  git(a, "push", "-q", "origin", "main");
  git(b, "fetch", "-q", "origin");

  // 2. content == origin/main -> stale-checkout phantom -> unknown
  fs.writeFileSync(path.join(b, "a.txt"), "new\n");
  // (the helper trims; the guard's own probe reads RAW stdout — see below)
  assert.equal(git(b, "status", "--porcelain"), "M a.txt", "git really reports the modification");
  const phantom = checkRepoInFlight(b);
  assert.equal(phantom.statusDirtyFiles, 1, "git's own report");
  assert.equal(phantom.dirtyFiles, 0, "proven phantom is not dirt");
  assert.equal(phantom.inFlight, false, "phantom must not refuse");
  assert.equal(phantom.unknown, true, "and must not pass either");

  // 3. real edit in progress -> refuse
  fs.writeFileSync(path.join(b, "a.txt"), "local-only-edit\n");
  const dirty = checkRepoInFlight(b);
  assert.equal(dirty.inFlight, true);
  assert.equal(dirty.unknown, false);
});
