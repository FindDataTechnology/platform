#!/usr/bin/env node
// Unit tests for scripts/tide-image-gate.mjs — the CLI that produces the
// image-gate verdicts the gate's fifth check reads.
//
// What these tests exist to prevent (each maps to a spec scenario):
//  1. A verdict for the WRONG tree: record must recompute the run head tree's
//     digest and refuse (rc=2) on mismatch, never write a pass.
//  2. A verdict with no request behind it: record refuses (rc=2) — otherwise a
//     stale digest could be "verified" by an unrelated run.
//  3. A push of an UNSCANNED tree: no gitleaks ⇒ refuse; cleaning failure ⇒
//     no push, no event; freshness failure ⇒ merge hint, no push.
//  4. Silent double dispatch: same sourceDigest ⇒ print the first runId, no
//     second branch/dispatch/event.
//  5. The wrong snapshot knobs: --out must live under
//     dist-opensource/tide-image-gate/<digest12>, SNAPSHOT_SKIP_LINEAGE_CHECK=1
//     must be exported, SNAPSHOT_SKIP_LINE_CHECK must NEVER be (it is a no-op
//     for an explicit sha and was once mis-typed into a dead CI).
//  6. Digest drift between the CLI and the gate probe: one real-git test
//     compares settleSourceTree() with the probe's worktreeImageDigestOf().
//
// All orchestration tests inject ports (git/gh/snapshot/ledger): nothing here
// shells out to gh, pushes, or touches the real ~/.facet/tide.db. The real
// ledger round-trip at the bottom uses a temp DB, like the 1.3 probe test.
//
// Run: node --test scripts/test-tide-image-gate.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after } from "node:test";
import { describe, test } from "node:test";

import { worktreeImageDigestOf } from "../server/tide-gate-probes.js";
import {
  closeWaveDb,
  configureWaveLedgerDb,
  imageGateRequestFor,
} from "../lib/wave-ledger.js";
import {
  imageTreeDigest,
  shortDigest,
} from "./lib/image-gate.mjs";
import {
  BUILD_WORKFLOW_FILE,
  BUILD_WORKFLOW_NAME,
  IMAGE_GATE_REQUESTED,
  IMAGE_GATE_VERDICT,
  buildRuntime,
  branchFor,
  parseArgs,
  parseLsTree,
  parsePorcelain,
  runCli,
  settleSourceTree,
  snapshotInvocation,
  snapshotOutDir,
  surfaceEntriesOf,
} from "./tide-image-gate.mjs";

// The real final-stage shape: `--chown` precedes `--from`. A parser that
// expects `COPY --from=...` finds zero sources.
const DOCKERFILE = [
  "FROM node:22 AS builder",
  "COPY . .",
  "FROM node:22-slim AS runtime",
  "WORKDIR /app",
  "COPY --chown=node:node --from=builder /app/server ./server",
  "COPY --chown=node:node --from=builder /app/scripts ./scripts",
  "COPY --chown=node:node --from=builder /app/facet/index.js ./facet/index.js",
].join("\n");

const SOURCE = "a".repeat(64);
const CHANGE = "add-image-gate-for-change-pipeline";

// The snapshot tree's surface entries (Dockerfile is a build input, so it is
// part of the digest too; notes.md is not).
const RUN_TREE = [
  { path: "Dockerfile", type: "blob", sha: "b-dockerfile" },
  { path: "server/tide-gate.js", type: "blob", sha: "b-server" },
  { path: "scripts/tide-image-gate.mjs", type: "blob", sha: "b-scripts" },
  { path: "notes.md", type: "blob", sha: "b-notes" },
];
const SNAP = surfaceEntriesOf({
  entries: RUN_TREE.map((entry) => ({ path: entry.path, blobSha: entry.sha })),
  dockerfileText: DOCKERFILE,
}).digest;

const SETTLED = {
  commit: "dangling-commit-1",
  tree: "tree-worktree",
  entries: [],
  dockerfileText: DOCKERFILE,
  surface: {
    relevant: true,
    matches: [{ file: "server/tide-gate.js", rule: "final-copy" }],
    entries: [],
    digest: SOURCE,
  },
  sourceDigest: SOURCE,
};

const OK_RUN = {
  name: BUILD_WORKFLOW_NAME,
  status: "completed",
  conclusion: "success",
  head_sha: "snap-commit",
  html_url: "https://github.com/acme/mirror/actions/runs/4242",
};

function harness({ runtime = {}, ledger = {} } = {}) {
  const lines = [];
  const errors = [];
  const calls = { push: [], dispatch: [], events: [], snapshots: [], rmrf: [], runs: [] };
  const runtimeValue = {
    cwd: "/worktree",
    env: { TIDE_IMAGE_GATE_REPO: "acme/mirror" },
    now: () => 1_700_000_000_000,
    io: {
      out: (line) => lines.push(String(line)),
      err: (line) => errors.push(String(line)),
    },
    ledger: {
      imageGateRequestFor: async () => null,
      latestImageGateVerdict: async () => null,
      recordWaveEvent: async (waveId, kind, detail) => {
        calls.events.push({ waveId, kind, detail });
        return { ok: true };
      },
      ...ledger,
    },
    readFile: () => DOCKERFILE,
    which: () => "/usr/local/bin/gitleaks",
    listChangeFiles: async () => ["server/tide-gate.js"],
    settleSourceTree: async () => SETTLED,
    runSnapshot: async (invocation) => {
      calls.snapshots.push(invocation);
      return { code: 0, stdout: "snapshot ok", stderr: "" };
    },
    snapshotDigestOf: async () => ({
      commit: "snap-commit",
      digest: SNAP,
      entries: [],
      surface: { relevant: true, matches: [], entries: [], digest: SNAP },
    }),
    rmrf: (target) => calls.rmrf.push(target),
    git: {
      push: async (args) => calls.push.push(args),
    },
    gh: {
      workflowRun: async (args) => calls.dispatch.push(args),
      latestRun: async (args) => {
        calls.runs.push(args);
        return { databaseId: 4242, headSha: "snap-commit", status: "queued" };
      },
      getRun: async () => OK_RUN,
      getCommit: async () => ({ tree: { sha: "tree-1" } }),
      getTree: async () => ({ truncated: false, tree: RUN_TREE }),
      readBlob: async () => DOCKERFILE,
    },
  };
  Object.assign(runtimeValue, runtime);
  runtimeValue.ledger = { ...runtimeValue.ledger, ...ledger };
  return {
    runtime: runtimeValue,
    lines,
    errors,
    calls,
    out: () => lines.join("\n"),
    err: () => errors.join("\n"),
    run: (argv) => runCli(argv, runtimeValue),
  };
}

// ── pure plumbing ───────────────────────────────────────────────────────────

describe("pure plumbing", () => {
  test("parseArgs reads --flag value, --flag=value and bare booleans", () => {
    const parsed = parseArgs([
      "request",
      "--change",
      CHANGE,
      "--worktree=../wt",
      "--dry-run",
    ]);
    assert.equal(parsed.command, "request");
    assert.equal(parsed.flags.change, CHANGE);
    assert.equal(parsed.flags.worktree, "../wt");
    assert.equal(parsed.flags["dry-run"], true);
    assert.throws(() => parseArgs(["plan", "stray"]), /unexpected argument/);
  });

  test("branch name carries exactly 12 digest chars; out dir is under dist-opensource", () => {
    assert.equal(branchFor(SOURCE), `tide-gate/${SOURCE.slice(0, 12)}`);
    assert.equal(branchFor(SOURCE).length, "tide-gate/".length + 12);
    assert.equal(shortDigest(SOURCE), SOURCE.slice(0, 12));
    const out = snapshotOutDir({ worktree: "/repo", sourceDigest: SOURCE });
    assert.equal(out, `/repo/dist-opensource/tide-image-gate/${SOURCE.slice(0, 12)}`);
  });

  test("snapshotInvocation: lineage switch on, line-check switch stripped, behind-main opt-in", () => {
    const env = { KEEP: "1", SNAPSHOT_SKIP_LINE_CHECK: "1" };
    const base = snapshotInvocation({
      worktree: "/repo",
      commit: "deadbeef",
      outDir: "/repo/dist-opensource/tide-image-gate/abc",
      env,
    });
    assert.equal(base.env.SNAPSHOT_SKIP_LINEAGE_CHECK, "1");
    assert.equal(base.env.SNAPSHOT_SKIP_LINE_CHECK, undefined);
    assert.equal(base.env.KEEP, "1");
    assert.deepEqual(base.args.slice(0, 3), ["scripts/make-public-snapshot.mjs", "--ref", "deadbeef"]);
    assert.ok(base.args.includes("--out"));
    assert.ok(base.args.includes("/repo/dist-opensource/tide-image-gate/abc"));
    assert.ok(base.args.includes("--init"));
    assert.ok(!base.args.includes("--allow-behind-main"));

    const behind = snapshotInvocation({
      worktree: "/repo",
      commit: "deadbeef",
      outDir: "/repo/dist-opensource/tide-image-gate/abc",
      env: {},
      allowBehindMain: true,
    });
    assert.ok(behind.args.includes("--allow-behind-main"));
  });

  test("surfaceEntriesOf keeps the image surface and drops docs (real flag order)", () => {
    const entries = [
      { path: "Dockerfile", blobSha: "b1" },
      { path: "server/tide-gate.js", blobSha: "b2" },
      { path: "facet/index.js", blobSha: "b3" },
      { path: "notes.md", blobSha: "b4" },
      { path: "openspec/changes/x/proposal.md", blobSha: "b5" },
    ];
    const surface = surfaceEntriesOf({ entries, dockerfileText: DOCKERFILE });
    assert.equal(surface.relevant, true);
    assert.deepEqual(
      surface.entries.map((entry) => entry.path),
      ["Dockerfile", "server/tide-gate.js", "facet/index.js"],
    );
    assert.equal(
      surface.digest,
      imageTreeDigest([
        { path: "Dockerfile", blobSha: "b1" },
        { path: "server/tide-gate.js", blobSha: "b2" },
        { path: "facet/index.js", blobSha: "b3" },
      ]),
    );
  });

  test("parsePorcelain and parseLsTree read real git output shapes", () => {
    assert.deepEqual(parsePorcelain(" M server/a.js\n?? scripts/new.mjs\nR  old.js -> new.js\n"), [
      "server/a.js",
      "scripts/new.mjs",
      "new.js",
    ]);
    const raw = [
      "100644 blob aaaa\tDockerfile",
      "040000 tree bbbb\tserver",
      "100644 blob cccc\tserver/x.js",
      "",
    ].join("\0");
    assert.deepEqual(parseLsTree(raw), [
      { path: "Dockerfile", blobSha: "aaaa" },
      { path: "server/x.js", blobSha: "cccc" },
    ]);
  });
});

// ── real git: the CLI digest must equal the gate probe's digest ─────────────

test("settleSourceTree digest equals the gate probe's worktreeImageDigestOf (real git)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-image-cli-digest-"));
  try {
    execFileSync("git", ["init", "-q", dir]);
    fs.writeFileSync(path.join(dir, "Dockerfile"), DOCKERFILE);
    fs.mkdirSync(path.join(dir, "server"));
    fs.writeFileSync(path.join(dir, "server", "tide-gate.js"), "v1\n");
    fs.mkdirSync(path.join(dir, "scripts"));
    fs.writeFileSync(path.join(dir, "scripts", "keep.mjs"), "v1\n");
    fs.writeFileSync(path.join(dir, "notes.md"), "docs\n");
    execFileSync("git", ["-C", dir, "add", "-A"]);
    execFileSync("git", [
      "-C", dir, "-c", "user.name=t", "-c", "user.email=t@local", "commit", "-qm", "init",
    ]);
    // Uncommitted + untracked change: both must land in the temp-index tree.
    fs.writeFileSync(path.join(dir, "server", "tide-gate.js"), "v2\n");
    fs.writeFileSync(path.join(dir, "scripts", "new.mjs"), "fresh\n");

    const settled = settleSourceTree({ worktree: dir, changeId: CHANGE, needCommit: true });
    const probeDigest = worktreeImageDigestOf({ cwd: dir });
    assert.equal(settled.sourceDigest, probeDigest);
    assert.match(settled.sourceDigest, /^[0-9a-f]{64}$/);
    assert.match(settled.commit, /^[0-9a-f]{40}$/);
    // The dangling commit is a real commit object in this repo.
    const kind = execFileSync("git", ["-C", dir, "cat-file", "-t", settled.commit], {
      encoding: "utf8",
    }).trim();
    assert.equal(kind, "commit");
    // The repository's own index was never touched.
    const status = execFileSync("git", ["-C", dir, "status", "--porcelain"], { encoding: "utf8" });
    assert.match(status, /\.m\. server\/tide-gate\.js|M server\/tide-gate\.js/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── plan: read-only ─────────────────────────────────────────────────────────

describe("plan", () => {
  test("image-relevant worktree prints relevance, matches and sourceDigest — no push/dispatch/event", async () => {
    const h = harness();
    const code = await h.run(["plan", "--change", CHANGE, "--worktree", "."]);
    assert.equal(code, 0);
    assert.match(h.out(), /relevant:true/);
    assert.match(h.out(), /match:server\/tide-gate\.js rule:final-copy/);
    assert.match(h.out(), new RegExp(`sourceDigest:${SOURCE}`));
    assert.match(h.out(), new RegExp(`branch:tide-gate/${SOURCE.slice(0, 12)}`));
    assert.equal(h.calls.push.length, 0);
    assert.equal(h.calls.dispatch.length, 0);
    assert.equal(h.calls.events.length, 0);
    assert.equal(h.calls.snapshots.length, 0);
  });

  test("doc-only worktree prints relevant:false and not image-relevant", async () => {
    const h = harness({
      runtime: { listChangeFiles: async () => ["openspec/changes/x/proposal.md", "docs/a.md"] },
    });
    const code = await h.run(["plan", "--change", CHANGE, "--worktree", "."]);
    assert.equal(code, 0);
    assert.match(h.out(), /relevant:false/);
    assert.match(h.out(), /not image-relevant/);
    assert.match(h.out(), /sourceDigest:unavailable/);
    assert.equal(h.calls.events.length, 0);
  });
});

// ── request ─────────────────────────────────────────────────────────────────

describe("request", () => {
  test("happy path: one snapshot, one force-push, one dispatch, one requested event", async () => {
    const h = harness();
    const code = await h.run(["request", "--change", CHANGE, "--worktree", "."]);
    assert.equal(code, 0);

    assert.equal(h.calls.snapshots.length, 1);
    const invocation = h.calls.snapshots[0];
    assert.equal(invocation.env.SNAPSHOT_SKIP_LINEAGE_CHECK, "1");
    assert.equal(invocation.env.SNAPSHOT_SKIP_LINE_CHECK, undefined);
    const outArg = invocation.args[invocation.args.indexOf("--out") + 1];
    assert.equal(outArg, `/worktree/dist-opensource/tide-image-gate/${SOURCE.slice(0, 12)}`);

    assert.deepEqual(h.calls.push, [
      {
        dir: `/worktree/dist-opensource/tide-image-gate/${SOURCE.slice(0, 12)}`,
        url: "https://github.com/acme/mirror.git",
        branch: `tide-gate/${SOURCE.slice(0, 12)}`,
        env: { TIDE_IMAGE_GATE_REPO: "acme/mirror" },
      },
    ]);
    assert.equal(h.calls.dispatch.length, 1);
    assert.equal(h.calls.dispatch[0].workflow, BUILD_WORKFLOW_FILE);
    assert.equal(h.calls.dispatch[0].ref, `tide-gate/${SOURCE.slice(0, 12)}`);

    assert.equal(h.calls.events.length, 1);
    const event = h.calls.events[0];
    assert.equal(event.waveId, "drive");
    assert.equal(event.kind, IMAGE_GATE_REQUESTED);
    assert.equal(event.detail.changeId, CHANGE);
    assert.equal(event.detail.sourceDigest, SOURCE);
    assert.equal(event.detail.snapshotDigest, SNAP);
    assert.equal(event.detail.headSha, "snap-commit");
    assert.equal(event.detail.runId, 4242);
    assert.equal(event.detail.at, 1_700_000_000_000);
    assert.match(h.out(), /runId:4242/);

    // The cleaned slice is deleted after the dispatch, and before it too.
    assert.ok(h.calls.rmrf.includes(`/worktree/dist-opensource/tide-image-gate/${SOURCE.slice(0, 12)}`));
  });

  test("same sourceDigest twice is idempotent: prints the first runId, no second push/dispatch/event", async () => {
    const h = harness({
      ledger: {
        imageGateRequestFor: async () => ({
          changeId: CHANGE,
          sourceDigest: SOURCE,
          snapshotDigest: SNAP,
          branch: `tide-gate/${SOURCE.slice(0, 12)}`,
          runId: 777,
        }),
      },
    });
    const code = await h.run(["request", "--change", CHANGE, "--worktree", "."]);
    assert.equal(code, 0);
    assert.match(h.out(), /reused:true/);
    assert.match(h.out(), /runId:777/);
    assert.equal(h.calls.push.length, 0);
    assert.equal(h.calls.dispatch.length, 0);
    assert.equal(h.calls.events.length, 0);
    assert.equal(h.calls.snapshots.length, 0);
  });

  test("changed image bytes produce a new branch and a new request, not a reuse", async () => {
    // The ledger holds a request for the OLD tree only. Reuse keyed on anything
    // but the digest (changeId, "a request exists") would pass the test above
    // and silently answer with a stale run here.
    const changed = "b".repeat(64);
    const newSnap = "c".repeat(64);
    const h = harness({
      ledger: {
        imageGateRequestFor: async (digest) =>
          digest === SOURCE
            ? {
                changeId: CHANGE,
                sourceDigest: SOURCE,
                snapshotDigest: SNAP,
                branch: `tide-gate/${SOURCE.slice(0, 12)}`,
                runId: 777,
              }
            : null,
      },
      runtime: {
        settleSourceTree: async () => ({ ...SETTLED, sourceDigest: changed }),
        snapshotDigestOf: async () => ({
          commit: "snap-commit-2",
          digest: newSnap,
          entries: [],
          surface: { relevant: true, matches: [], entries: [], digest: newSnap },
        }),
      },
    });
    const code = await h.run(["request", "--change", CHANGE, "--worktree", "."]);
    assert.equal(code, 0);
    assert.doesNotMatch(h.out(), /reused:true/);
    assert.equal(h.calls.push.length, 1);
    assert.equal(h.calls.push[0].branch, `tide-gate/${changed.slice(0, 12)}`);
    assert.equal(h.calls.dispatch.length, 1);
    assert.equal(h.calls.dispatch[0].ref, `tide-gate/${changed.slice(0, 12)}`);
    assert.equal(h.calls.events.length, 1);
    assert.equal(h.calls.events[0].detail.sourceDigest, changed);
    assert.equal(h.calls.events[0].detail.snapshotDigest, newSnap);
    assert.match(h.out(), new RegExp(`branch:tide-gate/${changed.slice(0, 12)}`));
  });

  test("dry-run prints both digests, the branch and the commands — and does nothing else", async () => {
    const h = harness();
    const code = await h.run(["request", "--change", CHANGE, "--worktree", ".", "--dry-run"]);
    assert.equal(code, 0);
    assert.match(h.out(), /dry-run: no push, no dispatch, no wave_events/);
    assert.match(h.out(), new RegExp(`sourceDigest:${SOURCE}`));
    assert.match(h.out(), new RegExp(`snapshotDigest:${SNAP}`));
    assert.match(h.out(), new RegExp(`branch:tide-gate/${SOURCE.slice(0, 12)}`));
    assert.match(h.out(), /would run: git -C .* push --force https:\/\/github\.com\/acme\/mirror\.git/);
    assert.match(h.out(), new RegExp(`would run: gh workflow run ${BUILD_WORKFLOW_FILE}`));
    assert.equal(h.calls.push.length, 0);
    assert.equal(h.calls.dispatch.length, 0);
    assert.equal(h.calls.events.length, 0);
  });

  test("doc-only worktree is a success and never touches gitleaks or the network", async () => {
    const h = harness({
      runtime: {
        listChangeFiles: async () => ["openspec/changes/x/proposal.md"],
        which: () => null,
      },
    });
    const code = await h.run(["request", "--change", CHANGE, "--worktree", "."]);
    assert.equal(code, 0);
    assert.match(h.out(), /not image-relevant/);
    assert.equal(h.calls.snapshots.length, 0);
    assert.equal(h.calls.push.length, 0);
    assert.equal(h.calls.events.length, 0);
  });

  test("missing gitleaks refuses before staging: rc=2, install hint, no push", async () => {
    const h = harness({ runtime: { which: () => null } });
    const code = await h.run(["request", "--change", CHANGE, "--worktree", "."]);
    assert.equal(code, 2);
    assert.match(h.err(), /gitleaks not found/);
    assert.match(h.err(), /brew install gitleaks/);
    assert.equal(h.calls.snapshots.length, 0);
    assert.equal(h.calls.push.length, 0);
    assert.equal(h.calls.events.length, 0);
  });

  test("cleaning failure (behind origin/main) exits non-zero with the merge hint, no push/event", async () => {
    const h = harness({
      runtime: {
        runSnapshot: async () => ({
          code: 1,
          stdout: "",
          stderr: "✗ this branch is 2 commit(s) BEHIND origin/main in the shipped code trees",
        }),
      },
    });
    const code = await h.run(["request", "--change", CHANGE, "--worktree", "."]);
    assert.notEqual(code, 0);
    assert.match(h.err(), /make-public-snapshot failed \(exit 1\)/);
    assert.match(h.err(), /git merge origin\/main/);
    assert.equal(h.calls.push.length, 0);
    assert.equal(h.calls.events.length, 0);
  });

  test("TIDE_IMAGE_GATE_ALLOW_BEHIND_MAIN=1 forwards --allow-behind-main and records it", async () => {
    const h = harness({
      runtime: { env: { TIDE_IMAGE_GATE_REPO: "acme/mirror", TIDE_IMAGE_GATE_ALLOW_BEHIND_MAIN: "1" } },
    });
    const code = await h.run(["request", "--change", CHANGE, "--worktree", "."]);
    assert.equal(code, 0);
    assert.ok(h.calls.snapshots[0].args.includes("--allow-behind-main"));
    assert.equal(h.calls.events[0].detail.allowBehindMain, true);
  });
});

// ── record ──────────────────────────────────────────────────────────────────

describe("record", () => {
  test("no request event: rc=2, 判定必须先有请求, no verdict written", async () => {
    const h = harness();
    const code = await h.run(["record", "--digest", SOURCE, "--run", "4242"]);
    assert.equal(code, 2);
    assert.match(h.err(), /判定必须先有请求/);
    assert.equal(h.calls.events.length, 0);
  });

  test("different tree: rc=2, sample paths printed, no pass verdict", async () => {
    const h = harness({
      ledger: {
        imageGateRequestFor: async () => ({
          sourceDigest: SOURCE,
          snapshotDigest: "f".repeat(64),
          headSha: "snap-commit",
        }),
      },
    });
    const code = await h.run(["record", "--digest", SOURCE, "--run", "4242"]);
    assert.equal(code, 2);
    assert.match(h.err(), /tree digest mismatch/);
    assert.match(h.err(), /sample surface paths in run tree: Dockerfile, server\/tide-gate\.js/);
    assert.equal(h.calls.events.length, 0);
  });

  test("same tree + success: one verdict event keyed by sourceDigest", async () => {
    const h = harness({
      ledger: {
        imageGateRequestFor: async () => ({
          sourceDigest: SOURCE,
          snapshotDigest: SNAP,
          headSha: "snap-commit",
        }),
      },
    });
    const code = await h.run(["record", "--digest", SOURCE, "--run", "4242"]);
    assert.equal(code, 0);
    assert.equal(h.calls.events.length, 1);
    const event = h.calls.events[0];
    assert.equal(event.kind, IMAGE_GATE_VERDICT);
    assert.equal(event.detail.sourceDigest, SOURCE);
    assert.equal(event.detail.snapshotDigest, SNAP);
    assert.equal(event.detail.conclusion, "success");
    assert.equal(event.detail.runId, "4242");
    assert.equal(event.detail.treeSha, "tree-1");
    assert.match(h.out(), /verdict:recorded/);
  });

  test("failed build is recorded as failure, never as pass", async () => {
    const h = harness({
      ledger: {
        imageGateRequestFor: async () => ({
          sourceDigest: SOURCE,
          snapshotDigest: SNAP,
          headSha: "snap-commit",
        }),
      },
      runtime: {
        gh: {
          ...harness().runtime.gh,
          getRun: async () => ({ ...OK_RUN, conclusion: "failure" }),
        },
      },
    });
    const code = await h.run(["record", "--digest", SOURCE, "--run", "4242"]);
    assert.equal(code, 0);
    assert.equal(h.calls.events.length, 1);
    assert.equal(h.calls.events[0].detail.conclusion, "failure");
  });

  test("same run recorded twice does not write a second event", async () => {
    const h = harness({
      ledger: {
        imageGateRequestFor: async () => ({
          sourceDigest: SOURCE,
          snapshotDigest: SNAP,
          headSha: "snap-commit",
        }),
        latestImageGateVerdict: async () => ({ runId: "4242", conclusion: "success" }),
      },
    });
    const code = await h.run(["record", "--digest", SOURCE, "--run", "4242"]);
    assert.equal(code, 0);
    assert.match(h.out(), /reused:true/);
    assert.equal(h.calls.events.length, 0);
  });

  test("a run that is not image-build-check is refused", async () => {
    const h = harness({
      ledger: {
        imageGateRequestFor: async () => ({
          sourceDigest: SOURCE,
          snapshotDigest: SNAP,
          headSha: "snap-commit",
        }),
      },
      runtime: {
        gh: { ...harness().runtime.gh, getRun: async () => ({ ...OK_RUN, name: "ci" }) },
      },
    });
    const code = await h.run(["record", "--digest", SOURCE, "--run", "4242"]);
    assert.equal(code, 2);
    assert.match(h.err(), /not a image-build-check run/);
    assert.equal(h.calls.events.length, 0);
  });

  test("an unfinished run is not judgeable", async () => {
    const h = harness({
      ledger: {
        imageGateRequestFor: async () => ({
          sourceDigest: SOURCE,
          snapshotDigest: SNAP,
          headSha: "snap-commit",
        }),
      },
      runtime: {
        gh: { ...harness().runtime.gh, getRun: async () => ({ ...OK_RUN, status: "in_progress" }) },
      },
    });
    const code = await h.run(["record", "--digest", SOURCE, "--run", "4242"]);
    assert.equal(code, 2);
    assert.match(h.err(), /not completed/);
    assert.equal(h.calls.events.length, 0);
  });
});

// ── status ──────────────────────────────────────────────────────────────────

describe("status", () => {
  test("prints the latest verdict", async () => {
    const h = harness({
      ledger: {
        latestImageGateVerdict: async () => ({
          conclusion: "success",
          runId: "4242",
          url: "https://github.com/acme/mirror/actions/runs/4242",
          at: 1_700_000_000_000,
        }),
      },
    });
    const code = await h.run(["status", "--digest", SOURCE]);
    assert.equal(code, 0);
    assert.match(h.out(), /verdict:success/);
    assert.match(h.out(), /runId:4242/);
    assert.match(h.out(), /url:https:\/\/github\.com\/acme\/mirror\/actions\/runs\/4242/);
  });

  test("says no verdict when none exists", async () => {
    const h = harness();
    const code = await h.run(["status", "--digest", SOURCE]);
    assert.equal(code, 0);
    assert.match(h.out(), /no verdict/);
  });
});

// ── real ledger round-trip (temp DB, like the 1.3 probe test) ───────────────

describe("real ledger integration", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-image-cli-ledger-"));
  after(() => {
    closeWaveDb();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("request → record → status round-trip through the default ledger adapter", async () => {
    configureWaveLedgerDb(path.join(dir, "fleets.db"));

    // Each stage drops the fake ledger so runCli falls back to the real
    // helpers in lib/wave-ledger.js — that seam is what 1.3 added for this CLI.
    const request = harness();
    request.runtime.ledger = undefined;
    const requestCode = await request.run(["request", "--change", CHANGE, "--worktree", "."]);
    assert.equal(requestCode, 0);
    assert.equal(
      request.calls.events.length,
      0,
      "default adapter must be the real ledger, not the fake",
    );
    // What request wrote is exactly what record looks up.
    const stored = await imageGateRequestFor(SOURCE);
    assert.equal(stored?.snapshotDigest, SNAP);
    assert.equal(stored?.headSha, "snap-commit");

    // record rewrites nothing and refuses if the request event is not readable,
    // so a green record is the read-back proof.
    const record = harness();
    record.runtime.ledger = undefined;
    const recordCode = await record.run(["record", "--digest", SOURCE, "--run", "4242"]);
    assert.equal(recordCode, 0);
    assert.match(record.out(), /verdict:recorded/);
    assert.equal(record.calls.events.length, 0);

    // status reads the verdict record just wrote (spec: latest verdict, not a
    // pending request — a request alone must stay `no verdict`).
    const status = { lines: [], errors: [] };
    const statusRuntime = {
      ...buildRuntime({}),
      io: {
        out: (line) => status.lines.push(String(line)),
        err: (line) => status.errors.push(String(line)),
      },
    };
    const statusCode = await runCli(["status", "--digest", SOURCE], statusRuntime);
    const text = status.lines.join("\n");
    assert.equal(statusCode, 0);
    assert.match(text, /verdict:success/);
    assert.match(text, /runId:4242/);
    assert.doesNotMatch(text, /no verdict/);
  });
});

// ── usage ───────────────────────────────────────────────────────────────────

test("unknown command and missing flags are usage errors (rc=2)", async () => {
  const h = harness();
  assert.equal(await h.run(["frobnicate"]), 2);
  assert.match(h.err(), /unknown command/);
  assert.equal(await h.run(["record", "--digest", SOURCE]), 2);
  assert.match(h.err(), /missing required flag --run/);
});
