// buildGithubCiProbe: the ELECTRIFY 4.x fallback bridge.
//
// A task dispatched from an unpushed worktree carries a baseSha the public
// mirror never saw and CI never ran. The probe must NOT stop at "no run" — it
// retries against the repo's PUSHED base (gitee/main → snapshot commit) and
// judges THAT run. A verdict is only ever one the probe actually read from
// `gh`; a missing run on both stays unknown, never a fabricated pass/fail.
//
// This suite injects `exec` so the whole decision tree runs with no network.
//
// Run: node --test server/tide-gate-probes.test.js

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildGithubCiProbe } from "./tide-gate-probes.js";

const GH_SHA = "a".repeat(40);
const GITEE = "b".repeat(40);
const SNAP = "c".repeat(40);

// A fake `exec(gh, args)`: the first call (commits?per_page) returns one
// snapshot commit naming GITEE; run-list per commit returns the scripted run.
function fakeExec({ runsByCommit }) {
  return async (_bin, args) => {
    const api = args.find((a) => a.startsWith("repos/")) ?? "";
    if (api.includes("/commits?per_page")) {
      return { stdout: `${SNAP}\tsnapshot: paas gitee/main ${GITEE.slice(0, 7)} — x` };
    }
    if (api.includes("/commits/")) {
      return { stdout: "[]" }; // single-commit resolve path never taken here
    }
    if (args[0] === "run" && args[1] === "list") {
      const i = args.indexOf("--commit");
      const commit = args[i + 1];
      return { stdout: JSON.stringify(runsByCommit[commit] ?? []) };
    }
    return { stdout: "" };
  };
}

const okRun = { name: "CI", workflowName: "CI", status: "completed", conclusion: "success", databaseId: 1, headSha: SNAP };

test("fallback: primary commit has no run → judge the pushed base, read a real verdict", async () => {
  const exec = fakeExec({ runsByCommit: { [SNAP]: [okRun] } });
  const probe = buildGithubCiProbe({ slug: "o/r", sha: GH_SHA, fallbackSha: GITEE, exec });
  const v = await probe();
  assert.equal(v.status, "pass", "a green on the pushed base is a real pass");
  assert.equal(v.runId, 1);
});

test("fallback: no run on the primary AND none on the pushed base → unknown, never green", async () => {
  const exec = fakeExec({ runsByCommit: {} });
  const probe = buildGithubCiProbe({ slug: "o/r", sha: GH_SHA, fallbackSha: GITEE, exec });
  const v = await probe();
  assert.equal(v.status, "unknown");
  assert.match(v.reason, /nor for its pushed base/);
});

test("fallback: a FAIL on the pushed base is a fail — the bridge judges, not wishes", async () => {
  const failRun = { ...okRun, conclusion: "failure", databaseId: 2 };
  const exec = fakeExec({ runsByCommit: { [SNAP]: [failRun] } });
  const probe = buildGithubCiProbe({ slug: "o/r", sha: GH_SHA, fallbackSha: GITEE, exec });
  const v = await probe();
  assert.equal(v.status, "fail");
});

test("BUG-CLASS: the primary commit CANNOT RESOLVE on the mirror → still falls back (the worktree-HEAD case)", async () => {
  // The exact electrify 4.x shape: baseSha is an unpushed worktree HEAD, so
  // `gh api .../commits/<sha>` errors "No commit found". The old code returned
  // early here and NEVER reached the fallback. It must now fall through and
  // judge the pushed base.
  const exec = async (_bin, args) => {
    const api = args.find((a) => a.startsWith("repos/")) ?? "";
    if (api.includes("/commits?per_page")) return { stdout: `${GITEE.slice(0, 7)}\tsnapshot: paas gitee/main ${GITEE}` };
    if (api.includes("/commits/")) { const e = new Error("No commit found for SHA: 21055f"); throw e; }
    if (args[0] === "run" && args[1] === "list") {
      const i = args.indexOf("--commit");
      return { stdout: JSON.stringify(args[i + 1] === GITEE ? [okRun] : []) };
    }
    return { stdout: "" };
  };
  const probe = buildGithubCiProbe({ slug: "o/r", sha: "21055fdfd", fallbackSha: GITEE, exec });
  const v = await probe();
  assert.equal(v.status, "pass", "unresolvable primary must not block the pushed-base verdict");
});

test("no fallback supplied: a missing run stays unknown (old behavior preserved)", async () => {
  const exec = fakeExec({ runsByCommit: {} });
  const probe = buildGithubCiProbe({ slug: "o/r", sha: GH_SHA, exec });
  const v = await probe();
  assert.equal(v.status, "unknown");
  assert.match(v.reason, /no CI run for commit/);
});

test("archived fallback: ambiguous active-face validate falls back to --archived and passes", async () => {
  const { buildOpenSpecProbe } = await import("./tide-gate-probes.js");
  const calls = [];
  const exec = async (_bin, args) => {
    calls.push(args.join(" "));
    if (args[0] === "validate" && args[1] === "--archived") {
      return { stdout: JSON.stringify({ items: [{ id: "2026-12-11-demo-change", type: "change", valid: true, issues: [] }] }) };
    }
    return { stdout: JSON.stringify({ status: [{ severity: "error", code: "ambiguous_item", message: "Ambiguous item 'demo-change' matches both a change and a spec." }] }) };
  };
  const probe = buildOpenSpecProbe({ root: process.cwd(), exec });
  const r = await probe({ changeId: "demo-change" });
  assert.equal(r.status, "pass", JSON.stringify(r));
  assert.match(r.output, /2026-12-11-demo-change/);
  assert.equal(calls.length, 2, "active-face call + archived call");
});

// ── 2026-12-14: the ci check judges the CODE suite, not every workflow ────────
// Measured: one TCR 504 in image-build-check + one shard flake judged ~60
// waiting cards block (the judge domain was wider than its name). The default
// is now workflow="CI"; another workflow's red must not touch this verdict,
// and an explicit `workflow` still gets honoured.
const imageBad = { name: "image-build-check", workflowName: "image-build-check", status: "completed", conclusion: "failure", databaseId: 2, headSha: SNAP };

test("another workflow's red does NOT fail the ci check (default = CI suite)", async () => {
  const exec = fakeExec({ runsByCommit: { [SNAP]: [okRun, imageBad] } });
  const probe = buildGithubCiProbe({ slug: "o/r", sha: GH_SHA, fallbackSha: GITEE, exec });
  const v = await probe();
  assert.equal(v.status, "pass", JSON.stringify(v));
});

test("an explicit workflow still judges only that workflow", async () => {
  const exec = fakeExec({ runsByCommit: { [SNAP]: [okRun, imageBad] } });
  const probe = buildGithubCiProbe({ slug: "o/r", sha: GH_SHA, fallbackSha: GITEE, workflow: "image-build-check", exec });
  const v = await probe();
  assert.equal(v.status, "fail", JSON.stringify(v));
  assert.ok(String(v.failures ?? "").includes("image-build-check"));
});

test("a CI red still fails as before", async () => {
  const ciBad = { name: "CI", workflowName: "CI", status: "completed", conclusion: "failure", databaseId: 3, headSha: SNAP };
  const exec = fakeExec({ runsByCommit: { [SNAP]: [ciBad, imageBad] } });
  const probe = buildGithubCiProbe({ slug: "o/r", sha: GH_SHA, fallbackSha: GITEE, exec });
  const v = await probe();
  assert.equal(v.status, "fail");
  assert.ok(String(v.failures?.[0] ?? "").startsWith("CI:"));
});

// ── 2026-12-15: the DISPATCH seam, not just the probe ────────────────────────
// R2 is a promise about the card the gate actually judges, so it has to hold at
// the wiring — not only in a probe a test built by hand. `gateProbesOf` is the
// only place that supplies the two halves, and each half is load-bearing:
// `fallbackSha` without `repo` can never prove base ≤ judged (it degrades to
// `unknown: no ancestor oracle`, i.e. the fallback silently disappears), and
// `repo` without `fallbackSha` never falls back at all (back to pre-electrify).
// Every case above injects BOTH by hand, so neither half of the wiring was
// covered. These cases build a REAL repo — real commits, a real
// `refs/remotes/gitee/main`, the real `git merge-base --is-ancestor` — and fake
// only `gh` (a network binary), then call the dispatcher's own `gateProbesOf`.
//
// PATH discipline (measured 2026-12-15): the fleet gate shell handed node a
// PATH whose first entry was the literal string `.$PATH` plus sandbox dirs — no
// `/usr/bin`, so `command -v git` was empty and every `spawnSync("git")` was
// ENOENT. A proof that cannot run must fail loudly, never turn the suite green
// by skipping; and the fixture repo itself must be built by a real git. So the
// binary is resolved once (GIT_BIN → PATH → well-known absolute locations) and
// handed to both halves: the fixture's git and the PATH `git` shim below.
function testGitBinary() {
  // A BARE name is not admissible here. These tests put a `git` FORWARDER on
  // PATH (fakeGhOnPath); a forwarder that re-execs "git" resolves back through
  // that same PATH entry to itself, so the child never exits, every call burns
  // its full timeout, and `githubSlugOfRemote` answers null while the suite
  // reports a verdict-shaped `unknown`. Measured 2026-12-15: every wiring test
  // took ~10.5s (= two 5s timeouts) and failed with "github remote lookup
  // returned nothing" — the wiring looked broken while only the lookup was.
  // Resolve ONCE to an absolute path and hand that same path to both the
  // fixture repo and the forwarder: nothing about the proof is stubbed, only
  // its lookup.
  const fromPath = (name) => {
    for (const entry of String(process.env.PATH ?? "").split(path.delimiter)) {
      if (!entry) continue;
      const candidate = path.join(entry, name);
      try {
        if (!fs.statSync(candidate).isFile()) continue;
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch {
        // not executable / not here; try the next PATH entry
      }
    }
    return null;
  };
  const candidates = [process.env.GIT_BIN, "/usr/bin/git", "/usr/local/bin/git", "/opt/homebrew/bin/git", "/bin/git", fromPath("git")]
    .filter((candidate) => typeof candidate === "string" && candidate.length > 0);
  for (const candidate of candidates) {
    // Bare names are exactly the recursion above; never accept one.
    if (!path.isAbsolute(candidate)) continue;
    try {
      execFileSync(candidate, ["--version"], { stdio: "ignore" });
      return candidate;
    } catch {
      // unusable candidate; try the next one
    }
  }
  throw new Error("no usable git binary: set GIT_BIN to an absolute path or install git — the branch-point proof cannot be skipped");
}

function tideBranchRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-branchpoint-"));
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "tide",
    GIT_AUTHOR_EMAIL: "tide@test",
    GIT_COMMITTER_NAME: "tide",
    GIT_COMMITTER_EMAIL: "tide@test",
  };
  const gitBin = testGitBinary();
  const git = (...args) => String(execFileSync(gitBin, ["-C", dir, ...args], { encoding: "utf8", env, stdio: ["ignore", "pipe", "ignore"] })).trim();
  git("init", "-q");
  git("remote", "add", "github", "https://github.com/o/r.git");
  git("commit", "-q", "--allow-empty", "-m", "base");
  const base = git("rev-parse", "HEAD");
  git("commit", "-q", "--allow-empty", "-m", "judged");
  const judged = git("rev-parse", "HEAD");
  return { dir, git, base, judged };
}

/** A `gh` fake on PATH: one snapshot commit naming `base7`, one green run on it.
 *
 * The same bin dir also carries a `git` FORWARDER (not a fake): the probe under
 * test spawns `git` by name for `merge-base --is-ancestor`, and the gate shell's
 * PATH may not have one. Forwarding to the resolved real binary keeps the
 * ancestor query real — nothing about the proof is stubbed, only its lookup.
 */
function fakeGhOnPath(dir, { snap, base7 }) {
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin, { recursive: true });
  const quoted = (value) => `'${String(value).replaceAll("'", `'\\''`)}'`;
  const gitBin = testGitBinary();
  fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh\nexec ${quoted(gitBin)} "$@"\n`, { mode: 0o755 });
  const script = `#!/bin/sh
snap='${snap}'
base7='${base7}'
seen=""
for a in "$@"; do seen="$seen $a"; done
case "$seen" in
  *"commits?per_page="*) printf '%s\\tsnapshot: paas gitee/main %s — tide test\\n' "$snap" "$base7"; exit 0 ;;
esac
case "$seen" in
  *"run list"*)
    case "$seen" in
      *"$snap"*) printf '[{"name":"CI","workflowName":"CI","status":"completed","conclusion":"success","databaseId":77,"headSha":"%s"}]\\n' "$snap" ;;
      *) printf '[]\\n' ;;
    esac
    exit 0 ;;
esac
case "$seen" in
  *"commits/"*) printf '%s\\n' "$snap"; exit 0 ;;
esac
printf '[]\\n'
`;
  const file = path.join(bin, "gh");
  fs.writeFileSync(file, script, { mode: 0o755 });
  return bin;
}

/** Run `fn` with the fake `gh` first on PATH and no verdict file in the way. */
async function withFakeGh(dir, ghOpts, fn) {
  const bin = fakeGhOnPath(dir, ghOpts);
  const prevPath = process.env.PATH;
  const prevVerdictFile = process.env.TIDE_CI_VERDICT_FILE;
  process.env.PATH = `${bin}:${prevPath ?? ""}`;
  delete process.env.TIDE_CI_VERDICT_FILE;
  try {
    return await fn();
  } finally {
    process.env.PATH = prevPath ?? "";
    if (prevVerdictFile === undefined) delete process.env.TIDE_CI_VERDICT_FILE;
    else process.env.TIDE_CI_VERDICT_FILE = prevVerdictFile;
  }
}

test("DISPATCH WIRING: gateProbesOf hands over BOTH the pushed base and the repo — a real branch point passes, labelled", async () => {
  const repo = tideBranchRepo();
  repo.git("update-ref", "refs/remotes/gitee/main", repo.base);
  const snap = "d".repeat(40);
  try {
    const v = await withFakeGh(repo.dir, { snap, base7: repo.base.slice(0, 7) }, async () => {
      const { gateProbesOf } = await import("./tide-dispatch.js");
      const probes = await gateProbesOf({
        task: { repo: repo.dir, baseSha: repo.judged },
        evidence: {},
        cwd: repo.dir,
        ciVerdictFile: null,
      });
      return probes.ci({});
    });
    assert.equal(v.status, "pass", JSON.stringify(v));
    assert.equal(v.relation, "branch_point", "the fallback that supplied the run owns the label — never covers");
    assert.equal(v.base, repo.base, "evidence names the pushed base the green actually came from");
    assert.equal(v.judged, repo.judged, "evidence names the judged commit");
    assert.deepEqual(v.snapshotPin, {
      snapshotSha: snap,
      snapshotBaseSha: repo.base,
      judgedSha: repo.judged,
      relation: "branch_point",
    });
  } finally {
    fs.rmSync(repo.dir, { recursive: true, force: true });
  }
});

test("DISPATCH WIRING: a real PARALLEL base stays unknown naming both shas — the run is never adopted", async () => {
  const repo = tideBranchRepo();
  // An orphan root: no shared history with the judged commit, so neither
  // direction of the real ancestor query answers 0.
  repo.git("checkout", "-q", "--orphan", "parallel");
  repo.git("commit", "-q", "--allow-empty", "-m", "parallel");
  const parallel = repo.git("rev-parse", "HEAD");
  repo.git("update-ref", "refs/remotes/gitee/main", parallel);
  const snap = "e".repeat(40);
  try {
    const v = await withFakeGh(repo.dir, { snap, base7: parallel.slice(0, 7) }, async () => {
      const { gateProbesOf } = await import("./tide-dispatch.js");
      const probes = await gateProbesOf({
        task: { repo: repo.dir, baseSha: repo.judged },
        evidence: {},
        cwd: repo.dir,
        ciVerdictFile: null,
      });
      return probes.ci({});
    });
    assert.equal(v.status, "unknown", JSON.stringify(v));
    assert.equal(v.relation, "unrelated");
    assert.equal(v.base, parallel);
    assert.equal(v.judged, repo.judged);
    assert.match(String(v.reason), new RegExp(parallel.slice(0, 9)));
    assert.match(String(v.reason), new RegExp(repo.judged.slice(0, 9)));
  } finally {
    fs.rmSync(repo.dir, { recursive: true, force: true });
  }
});

test("DISPATCH WIRING: no pushed base in the checkout is not an invented one — no fallback, unknown names the commit", async () => {
  const repo = tideBranchRepo();
  const snap = "f".repeat(40);
  try {
    const v = await withFakeGh(repo.dir, { snap, base7: repo.base.slice(0, 7) }, async () => {
      const { gateProbesOf } = await import("./tide-dispatch.js");
      // No refs/remotes/gitee/main at all: giteeBaseOf must answer null, not guess.
      const probes = await gateProbesOf({
        task: { repo: repo.dir, baseSha: repo.judged },
        evidence: {},
        cwd: repo.dir,
        ciVerdictFile: null,
      });
      return probes.ci({});
    });
    assert.equal(v.status, "unknown", JSON.stringify(v));
    assert.match(String(v.reason), new RegExp(repo.judged.slice(0, 9)));
    assert.equal(v.relation, undefined, "nothing was proven, so nothing is labelled");
  } finally {
    fs.rmSync(repo.dir, { recursive: true, force: true });
  }
});
