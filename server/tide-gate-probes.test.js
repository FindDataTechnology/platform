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
  const probe = buildGithubCiProbe({ slug: "o/r", sha: GH_SHA, fallbackSha: GITEE, exec, isAncestor: () => true });
  const v = await probe();
  assert.equal(v.status, "pass", "a green on the pushed base is a real pass");
  assert.equal(v.runId, 1);
});

test("fallback: no run on the primary AND none on the pushed base → unknown, never green", async () => {
  const exec = fakeExec({ runsByCommit: {} });
  const probe = buildGithubCiProbe({ slug: "o/r", sha: GH_SHA, fallbackSha: GITEE, exec, isAncestor: () => true });
  const v = await probe();
  assert.equal(v.status, "unknown");
  assert.match(v.reason, /nor for its pushed base/);
});

test("fallback: a FAIL on the pushed base is a fail — the bridge judges, not wishes", async () => {
  const failRun = { ...okRun, conclusion: "failure", databaseId: 2 };
  const exec = fakeExec({ runsByCommit: { [SNAP]: [failRun] } });
  const probe = buildGithubCiProbe({ slug: "o/r", sha: GH_SHA, fallbackSha: GITEE, exec, isAncestor: () => true });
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
  const probe = buildGithubCiProbe({ slug: "o/r", sha: "21055fdfd", fallbackSha: GITEE, exec, isAncestor: () => true });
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
  // active-face call → ambiguous：先按 CLI 的提示试 `--type spec` 消歧（仍不可判）→ 再落 archived 面。
  assert.equal(calls.length, 3, "active-face call + --type spec disambiguation + archived call");
  assert.match(calls[1], /--type spec/);
  assert.match(calls.at(-1), /--archived/);
});

// ── 2026-12-14: the ci check judges the CODE suite, not every workflow ────────
// Measured: one TCR 504 in image-build-check + one shard flake judged ~60
// waiting cards block (the judge domain was wider than its name). The default
// is now workflow="CI"; another workflow's red must not touch this verdict,
// and an explicit `workflow` still gets honoured.
const imageBad = { name: "image-build-check", workflowName: "image-build-check", status: "completed", conclusion: "failure", databaseId: 2, headSha: SNAP };

test("another workflow's red does NOT fail the ci check (default = CI suite)", async () => {
  const exec = fakeExec({ runsByCommit: { [SNAP]: [okRun, imageBad] } });
  const probe = buildGithubCiProbe({ slug: "o/r", sha: GH_SHA, fallbackSha: GITEE, exec, isAncestor: () => true });
  const v = await probe();
  assert.equal(v.status, "pass", JSON.stringify(v));
});

test("an explicit workflow still judges only that workflow", async () => {
  const exec = fakeExec({ runsByCommit: { [SNAP]: [okRun, imageBad] } });
  const probe = buildGithubCiProbe({ slug: "o/r", sha: GH_SHA, fallbackSha: GITEE, workflow: "image-build-check", exec, isAncestor: () => true });
  const v = await probe();
  assert.equal(v.status, "fail", JSON.stringify(v));
  assert.ok(String(v.failures ?? "").includes("image-build-check"));
});

test("a CI red still fails as before", async () => {
  const ciBad = { name: "CI", workflowName: "CI", status: "completed", conclusion: "failure", databaseId: 3, headSha: SNAP };
  const exec = fakeExec({ runsByCommit: { [SNAP]: [ciBad, imageBad] } });
  const probe = buildGithubCiProbe({ slug: "o/r", sha: GH_SHA, fallbackSha: GITEE, exec, isAncestor: () => true });
  const v = await probe();
  assert.equal(v.status, "fail");
  assert.ok(String(v.failures?.[0] ?? "").startsWith("CI:"));
});

test("已归档后残留的 ghost notes/ 目录不再判 change directory incomplete（走 archived 面判 pass）", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { buildOpenSpecProbe } = await import("./tide-gate-probes.js");
  const root = mkdtempSync(path.join(os.tmpdir(), "openspec-ghost-"));
  try {
    mkdirSync(path.join(root, "openspec/changes/demo-change/notes"), { recursive: true });
    writeFileSync(path.join(root, "openspec/changes/demo-change/notes/verify-1.md"), "stale note\n");
    const exec = async (_bin, args) => {
      if (args[0] === "validate" && args[1] === "--archived") {
        return { stdout: JSON.stringify({ items: [{ id: "2026-12-23-demo-change", type: "change", valid: true, issues: [] }] }) };
      }
      return { stdout: JSON.stringify({ status: [{ severity: "error", code: "unknown_item", message: "Unknown item 'demo-change'." }] }) };
    };
    const probe = buildOpenSpecProbe({ root, exec });
    // 控制组：没有 archive 条目 → ghost 仍是半棵树，必须 fail（不许把闸放成永真）。
    const before = await probe({ changeId: "demo-change" });
    assert.equal(before.status, "fail", JSON.stringify(before));
    assert.match(before.reason, /change directory incomplete/);
    // 归档落地后：同一 ghost 目录不再触发完整度 fail，交给 archived 面。
    mkdirSync(path.join(root, "openspec/changes/archive/2026-12-23-demo-change"), { recursive: true });
    writeFileSync(path.join(root, "openspec/changes/archive/2026-12-23-demo-change/proposal.md"), "# demo\n");
    const after = await probe({ changeId: "demo-change" });
    assert.equal(after.status, "pass", JSON.stringify(after));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
