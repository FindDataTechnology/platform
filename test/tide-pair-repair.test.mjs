// ── Unit tests for tide-pair-repair.mjs ───────────────────────────────────────
//
// Pure logic tests for: findPairChildren, derivePairing, planPairRepair, remergePairRepairGate

import { test, describe } from "node:test";
import assert from "node:assert";
import { evaluateCrossRepoPairing, UNPAIRED_CROSS_REPO } from "../server/tide-gate.js";
import { planCrossRepoChildren } from "../server/tide-task-card.js";
import { landedRepoLeakViolations, repoIdOfChild, findPairChildren, planPairRepair, remergePairRepairGate } from "../scripts/tide-pair-repair.mjs";

// Mock ledger for testing
function createMockLedger(children) {
  return {
    listWaves: () => ["wave-1"],
    listTaskLedger: (_waveId) => children.map(c => ({
      ...c.task,
      taskId: c.taskId,
      changeId: c.changeId,
      repo: c.repo,
      status: c.status,
      card: {
        source: {
          tide: {
            pairId: c.pairId,
            repos: c.repos,
          }
        }
      },
      baseSha: "abc123",
      branch: "main",
    })),
  };
}

describe("derivePairing", () => {
  test("derives landed/missing from child statuses", () => {
    const repos = [{ id: "repo-a" }, { id: "repo-b" }, { id: "repo-c" }];
    const children = [
      { repoId: "repo-a", status: "done" },
      { repoId: "repo-b", status: "blocked" },
      { repoId: "repo-c", status: "ready" },
    ];

    const landed = children.filter(c => c.status === "done").map(c => c.repoId);
    const repoIds = repos.map(r => r.id);
    const missing = repoIds.filter(id => !landed.includes(id));

    assert.deepStrictEqual(landed, ["repo-a"]);
    assert.deepStrictEqual(missing, ["repo-b", "repo-c"]);
  });

  test("all done -> no missing", () => {
    const repos = [{ id: "repo-a" }, { id: "repo-b" }];
    const children = [
      { repoId: "repo-a", status: "done" },
      { repoId: "repo-b", status: "done" },
    ];

    const landed = children.filter(c => c.status === "done").map(c => c.repoId);
    const repoIds = repos.map(r => r.id);
    const missing = repoIds.filter(id => !landed.includes(id));

    assert.deepStrictEqual(landed, ["repo-a", "repo-b"]);
    assert.deepStrictEqual(missing, []);
  });

  test("none done -> all missing", () => {
    const repos = [{ id: "repo-a" }, { id: "repo-b" }];
    const children = [
      { repoId: "repo-a", status: "blocked" },
      { repoId: "repo-b", status: "ready" },
    ];

    const landed = children.filter(c => c.status === "done").map(c => c.repoId);
    const repoIds = repos.map(r => r.id);
    const missing = repoIds.filter(id => !landed.includes(id));

    assert.deepStrictEqual(landed, []);
    assert.deepStrictEqual(missing, ["repo-a", "repo-b"]);
  });
});

describe("evaluateCrossRepoPairing integration", () => {
  test("paired when all landed", () => {
    const repos = [{ id: "repo-a" }, { id: "repo-b" }];
    const landed = { "repo-a": true, "repo-b": true };
    const result = evaluateCrossRepoPairing({ repos, landed });

    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.verdict, "paired");
    assert.deepStrictEqual(result.landed, ["repo-a", "repo-b"]);
    assert.deepStrictEqual(result.missing, []);
  });

  test("blocked(unpaired_cross_repo) when some landed", () => {
    const repos = [{ id: "repo-a" }, { id: "repo-b" }];
    const landed = { "repo-a": true, "repo-b": false };
    const result = evaluateCrossRepoPairing({ repos, landed });

    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.verdict, "blocked");
    assert.strictEqual(result.reason, UNPAIRED_CROSS_REPO);
    assert.deepStrictEqual(result.landed, ["repo-a"]);
    assert.deepStrictEqual(result.missing, ["repo-b"]);
  });

  test("pending when none landed", () => {
    const repos = [{ id: "repo-a" }, { id: "repo-b" }];
    const landed = { "repo-a": false, "repo-b": false };
    const result = evaluateCrossRepoPairing({ repos, landed });

    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.verdict, "pending");
    assert.strictEqual(result.reason, "no_repo_landed");
    assert.deepStrictEqual(result.landed, []);
    assert.deepStrictEqual(result.missing, ["repo-a", "repo-b"]);
  });

  test("single_repo for <=1 repo", () => {
    const repos = [{ id: "repo-a" }];
    const landed = { "repo-a": true };
    const result = evaluateCrossRepoPairing({ repos, landed });

    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.verdict, "single_repo");
  });
});

describe("planCrossRepoChildren for pair-repair", () => {
  test("creates children only for missing repos with same pairId", () => {
    const repos = [{ id: "repo-a", path: "/path/a" }, { id: "repo-b", path: "/path/b" }, { id: "repo-c", path: "/path/c" }];
    const missing = ["repo-b", "repo-c"]; // repo-a is landed

    const plan = planCrossRepoChildren({
      changeId: "test-change",
      repos: repos.filter(r => missing.includes(r.id)),
      taskIdPrefix: "pr",
      pairId: "pr:test-change"
    });

    assert.strictEqual(plan.pairId, "pr:test-change");
    assert.strictEqual(plan.children.length, 2);
    assert.strictEqual(plan.children[0].repoId, "repo-b");
    assert.strictEqual(plan.children[0].taskId, "pr-test-change--repo-b");
    assert.strictEqual(plan.children[1].repoId, "repo-c");
    assert.strictEqual(plan.children[1].taskId, "pr-test-change--repo-c");
  });
});

describe("remergePairRepairGate logic", () => {
  test("upgraded when all repos landed", () => {
    const originChildren = [
      { repoId: "repo-a", status: "done" },
      { repoId: "repo-b", status: "done" },
    ];
    const repos = [{ id: "repo-a" }, { id: "repo-b" }];

    const repoIds = repos.map(r => r.id);
    const landed = originChildren.filter(c => c.status === "done").map(c => c.repoId);
    const missing = repoIds.filter(id => !landed.includes(id));

    const pairing = evaluateCrossRepoPairing({
      repos,
      landed: landed.reduce((acc, id) => { acc[id] = true; return acc; }, {})
    });

    const upgraded = pairing.ok && pairing.verdict === "paired";

    assert.strictEqual(upgraded, true);
    assert.deepStrictEqual(landed, ["repo-a", "repo-b"]);
    assert.deepStrictEqual(missing, []);
  });

  test("still missing when some repos not landed", () => {
    const originChildren = [
      { repoId: "repo-a", status: "done" },
      { repoId: "repo-b", status: "blocked" },
    ];
    const repos = [{ id: "repo-a" }, { id: "repo-b" }];

    const repoIds = repos.map(r => r.id);
    const landed = originChildren.filter(c => c.status === "done").map(c => c.repoId);
    const missing = repoIds.filter(id => !landed.includes(id));

    const pairing = evaluateCrossRepoPairing({
      repos,
      landed: landed.reduce((acc, id) => { acc[id] = true; return acc; }, {})
    });

    const upgraded = pairing.ok && pairing.verdict === "paired";

    assert.strictEqual(upgraded, false);
    assert.deepStrictEqual(landed, ["repo-a"]);
    assert.deepStrictEqual(missing, ["repo-b"]);
    assert.strictEqual(pairing.verdict, "blocked");
    assert.strictEqual(pairing.reason, UNPAIRED_CROSS_REPO);
  });
});

describe("landedRepoLeakViolations", () => {
  test("flags landed repo id as work target", () => {
    const prompt = `本轮只做这个仓（repo-b），另一仓已 landed（零重跑）。\n规则:\n- 只补 missing 仓：landed 仓的代码与验收已经跑过并通过，不要重做、不要重跑、不要顺手改实现。\n- 改动 repo-a 的文件`;
    const violations = landedRepoLeakViolations(prompt, { landedRepoIds: ["repo-a"], landedRepoPaths: ["/path/a"] });
    assert.strictEqual(violations.length, 1);
    assert.strictEqual(violations[0].kind, "landed-repo-work");
    assert.strictEqual(violations[0].value, "repo-a");
  });

  test("flags landed repo path in whitelist", () => {
    const prompt = `只允许改这些文件:\n- /path/a/some-file.ts\n- repo-b/other-file.ts`;
    const violations = landedRepoLeakViolations(prompt, { landedRepoIds: ["repo-a"], landedRepoPaths: ["/path/a"] });
    assert.strictEqual(violations.length, 1);
    assert.strictEqual(violations[0].kind, "landed-repo-whitelist");
    assert.strictEqual(violations[0].value, "/path/a");
  });

  test("does NOT flag landed repo mentioned in '已 landed' clause", () => {
    const prompt = `本轮只做这个仓（repo-b），另一仓 repo-a 已 landed（零重跑）。\n规则:\n- 只补 missing 仓：landed 仓的代码与验收已经跑过并通过，不要重做、不要重跑、不要顺手改实现。`;
    const violations = landedRepoLeakViolations(prompt, { landedRepoIds: ["repo-a"], landedRepoPaths: ["/path/a"] });
    assert.strictEqual(violations.length, 0);
  });

  test("does NOT flag landed repo in '另一仓已 landed' sentence", () => {
    const prompt = `本轮只做这个仓（repo-b），另一仓已 landed（零重跑）。`;
    const violations = landedRepoLeakViolations(prompt, { landedRepoIds: ["repo-a"], landedRepoPaths: ["/path/a"] });
    assert.strictEqual(violations.length, 0);
  });
});

describe("repoIdOfChild (ledger path vs pairing id)", () => {
  test("maps task.repo path to declared repo id", () => {
    const task = {
      taskId: "xr-c--repo-a",
      repo: "/tmp/smoke/repo-a",
      card: { source: { tide: { pairId: "xr:c", repos: [{ id: "repo-a", path: "/tmp/smoke/repo-a" }, { id: "repo-b", path: "/tmp/smoke/repo-b" }] } } },
    };
    assert.strictEqual(repoIdOfChild(task), "repo-a");
  });

  test("falls back to raw repo when no repos declaration", () => {
    assert.strictEqual(repoIdOfChild({ repo: "solo", card: {} }), "solo");
    assert.strictEqual(repoIdOfChild(null), null);
  });
});

describe("findPairChildren (cross-wave derivation)", () => {
  const ledger = createMockLedger([
    { taskId: "xr-c--repo-a", changeId: "c", repo: "/tmp/a", status: "done", pairId: "xr:c", repos: [{ id: "repo-a", path: "/tmp/a" }, { id: "repo-b", path: "/tmp/b" }] },
    { taskId: "xr-c--repo-b", changeId: "c", repo: "/tmp/b", status: "failed", pairId: "xr:c", repos: [{ id: "repo-a", path: "/tmp/a" }, { id: "repo-b", path: "/tmp/b" }] },
  ]);

  test("derives all children of a change across waves", () => {
    const found = findPairChildren({ ledger, changeId: "c" });
    assert.strictEqual(found.children.length, 2);
    assert.deepStrictEqual(found.children.map(c => c.repoId), ["repo-a", "repo-b"]);
  });

  test("empty when change has no children", () => {
    assert.strictEqual(findPairChildren({ ledger, changeId: "nope" }), null);
  });
});

describe("planPairRepair (landed zero re-run)", () => {
  test("plans children only for missing repos, refuses prompt leaks", () => {
    const repos = [{ id: "repo-a", path: "/tmp/a" }, { id: "repo-b", path: "/tmp/b" }];
    const children = [
      { repoId: "repo-a", status: "done", taskId: "xr-c--repo-a", task: { card: { source: { tide: { pairId: "xr:c" } } } } },
      { repoId: "repo-b", status: "failed", taskId: "xr-c--repo-b", task: { card: { source: { tide: { pairId: "xr:c" } } } } },
    ];
    const plan = planPairRepair({
      changeId: "c",
      waveId: "w",
      repoSpecs: repos,
      originChildren: children,
      repoRoot: "/tmp/fake-root",
      runCwd: "/tmp/fake-root",
      baseSha: "abc",
      branch: "main",
    });
    assert.strictEqual(plan.ok, true);
    assert.deepStrictEqual(plan.missing, ["repo-b"]);
    assert.deepStrictEqual(plan.landed, ["repo-a"]);
    assert.strictEqual(plan.children.length, 1);
    assert.strictEqual(plan.children[0].repoId, "repo-b");
    // 1.2: landed repo must not be a work target in the prompt
    assert.ok(!plan.children[0].prompt.includes("改动 repo-a"));
    assert.ok(plan.children[0].prompt.includes("另一仓已 landed"));
  });

  test("all landed -> nothing missing", () => {
    const repos = [{ id: "repo-a", path: "/tmp/a" }, { id: "repo-b", path: "/tmp/b" }];
    const plan = planPairRepair({
      changeId: "c",
      waveId: "w",
      repoSpecs: repos,
      originChildren: [
        { repoId: "repo-a", status: "done", task: { card: { source: { tide: { pairId: "xr:c" } } } } },
        { repoId: "repo-b", status: "done", task: { card: { source: { tide: { pairId: "xr:c" } } } } },
      ],
      repoRoot: "/tmp/fake-root",
      runCwd: "/tmp/fake-root",
      baseSha: "abc",
      branch: "main",
    });
    assert.strictEqual(plan.ok, false);
    assert.strictEqual(plan.code, "PAIR_REPAIR_NOTHING_MISSING");
  });
});

describe("remergePairRepairGate (upgrade verdict)", () => {
  test("upgrades to paired when repair lands the missing repo", () => {
    const repos = [{ id: "repo-a", path: "/tmp/a" }, { id: "repo-b", path: "/tmp/b" }];
    const merged = remergePairRepairGate({
      originChildren: [
        { repoId: "repo-a", status: "done" },
        { repoId: "repo-b", status: "done" },
      ],
      changeId: "c",
      repoSpecs: repos,
    });
    assert.strictEqual(merged.ok, true);
    assert.strictEqual(merged.code, "PAIR_REPAIR_UPGRADED");
    assert.strictEqual(merged.verdict, "paired");
    assert.deepStrictEqual(merged.missing, []);
  });

  test("still blocked pointing at the missing repo", () => {
    const repos = [{ id: "repo-a", path: "/tmp/a" }, { id: "repo-b", path: "/tmp/b" }];
    const merged = remergePairRepairGate({
      originChildren: [
        { repoId: "repo-a", status: "done" },
        { repoId: "repo-b", status: "failed" },
      ],
      changeId: "c",
      repoSpecs: repos,
    });
    assert.strictEqual(merged.ok, false);
    assert.strictEqual(merged.code, "PAIR_REPAIR_STILL_MISSING");
    assert.strictEqual(merged.verdict, "blocked");
    assert.deepStrictEqual(merged.missing, ["repo-b"]);
  });
});

console.log("All pair-repair unit tests passed!");