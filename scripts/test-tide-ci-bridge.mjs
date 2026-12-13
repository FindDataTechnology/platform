// electrify-tide-gate 1.1/1.2/1.3 — the CI predicate bridge, tested locally.
// Run: node --test scripts/test-tide-ci-bridge.mjs
//
// A real gitee worktree has no github slug in its path: the only bridge to the
// public mirror where CI runs is its `github` remote. These tests build real
// temp git repositories (no mocked git) and pin the three-layer order:
// verdict file -> githubSlugOf(task.repo) -> githubSlugOfRemote(repo).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { githubSlugOfRemote, gateProbesOf } from "../server/tide-dispatch.js";
import { runTideGate } from "../server/tide-gate.js";

const dirs = [];
function tmpRepo(remote = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-ci-bridge-"));
  dirs.push(dir);
  execFileSync("git", ["-C", dir, "init", "-q"]);
  if (remote) execFileSync("git", ["-C", dir, "remote", "add", ...remote]);
  return dir;
}
test.after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

const SHA = "a".repeat(40);
// Inject the other three probes so gateProbesOf only assembles CI.
const STUBS = () => ({
  acceptance: async () => [{ id: "a1", status: "pass" }],
  openspecValidate: async () => ({ status: "pass" }),
});
const assemble = (task, extra = {}) => gateProbesOf({ task, evidence: {}, given: STUBS(), ...extra });

test("1.1 githubSlugOfRemote resolves a local checkout's github remote", () => {
  const repo = tmpRepo(["github", "git@github.com:a/b.git"]);
  assert.equal(githubSlugOfRemote(repo), "a/b");
});

test("1.1 no github remote -> null", () => {
  assert.equal(githubSlugOfRemote(tmpRepo()), null);
});

test("1.1 gitee-only remote (origin) -> null", () => {
  assert.equal(githubSlugOfRemote(tmpRepo(["origin", "git@gitee.com:x/y.git"])), null);
});

// F16: a standard clone carries ONE remote and it is named `origin`, never
// `github`. Before the fallback, every single-origin checkout resolved to null
// and its CI verdict stayed `unknown` forever (fd-recruitment-mcp, measured).
test("1.1 single origin remote pointing at github.com -> slug", () => {
  assert.equal(githubSlugOfRemote(tmpRepo(["origin", "git@github.com:org/repo.git"])), "org/repo");
});

test("1.1 https origin pointing at github.com -> slug", () => {
  assert.equal(githubSlugOfRemote(tmpRepo(["origin", "https://github.com/org/repo.git"])), "org/repo");
});

test("1.1 named github remote outranks origin (the gitee-pinned convention)", () => {
  const dir = tmpRepo(["github", "git@github.com:a/b.git"]);
  execFileSync("git", ["-C", dir, "remote", "add", "origin", "git@github.com:c/d.git"]);
  assert.equal(githubSlugOfRemote(dir), "a/b", "origin must not shadow the named github remote");
});

test("1.1 fallback scans every remote name, not just origin", () => {
  const dir = tmpRepo(["origin", "git@gitee.com:x/y.git"]);
  execFileSync("git", ["-C", dir, "remote", "add", "upstream", "git@github.com:u/v.git"]);
  assert.equal(githubSlugOfRemote(dir), "u/v");
});

test("1.2 layer 1 wins: a configured verdict file outranks both slug paths", async () => {
  const file = path.join(tmpRepo(), "verdict.json");
  fs.writeFileSync(file, JSON.stringify({ status: "pass", runId: "ci-file-1" }));
  const repo = tmpRepo(["github", "git@github.com:a/b.git"]);
  const probes = await assemble({ repo, baseSha: SHA }, { ciVerdictFile: file });
  assert.equal(probes.ci.name, "ciProbe");
  const verdict = await probes.ci({});
  assert.equal(verdict.status, "pass");
  assert.equal(verdict.runId, "ci-file-1");
});

test("1.2 layer 2: a github slug in task.repo wires the GitHub CI probe", async () => {
  // Not a git worktree at all — only githubSlugOf can succeed here.
  const probes = await assemble({ repo: "git@github.com:a/b.git", baseSha: SHA });
  assert.equal(probes.ci.name, "githubCiProbe");
});

test("1.2 layer 3: a local gitee path falls back to its github remote", async () => {
  const repo = tmpRepo(["github", "git@github.com:a/b.git"]);
  assert.equal(githubSlugOfRemote(repo), "a/b", "the temp path itself names no github repo");
  const probes = await assemble({ repo, baseSha: SHA });
  assert.equal(probes.ci.name, "githubCiProbe");
});

test("1.2 layer 3: a single-origin clone now wires the GitHub CI probe (F16)", async () => {
  // Before the fallback this assembled the "no CI predicate source" stub, so
  // the gate's ci check was unknown for every plain `git clone` checkout.
  const repo = tmpRepo(["origin", "git@github.com:org/repo.git"]);
  const probes = await assemble({ repo, baseSha: SHA });
  assert.equal(probes.ci.name, "githubCiProbe");
});

test("1.3 all three layers miss -> unknown naming every source", async () => {
  const repo = tmpRepo(["origin", "git@gitee.com:x/y.git"]);
  const probes = await assemble({ repo, baseSha: SHA });
  const verdict = await probes.ci({});
  assert.equal(verdict.status, "unknown", "a gitee-only clone must never fake a green");
  assert.match(verdict.reason, /no CI predicate source/);
  assert.match(verdict.reason, /TIDE_CI_VERDICT_FILE/);
  assert.match(verdict.reason, /githubSlugOf/);
  assert.match(verdict.reason, /github remote/);

  const gate = await runTideGate({
    task: { taskId: "gitee-only", fileWhitelist: ["a.js"] },
    evidence: { changedFiles: ["a.js"] },
    probes: { ci: probes.ci, ...STUBS() },
  });
  assert.equal(gate.verdict, "unknown");
  assert.deepEqual(gate.missing, ["ci"]);
  assert.match(gate.checks.find((c) => c.id === "ci").reason, /no CI predicate source/);
});
