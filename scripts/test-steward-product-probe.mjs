// ── test-steward-product-probe: steward 产物探针的拒绝说明形态 ─────────────────
//
// 2026-12-13 19:50 实测形态：steward 回合按岗位契约执行「admit 拒绝 → 写 notes
// 收手」，却被 head-advanced 探针判 failed(role_product_missing)——契约与判据
// 互相矛盾。本测试钉住修复：无 merge commit 但有新 notes 文件 = 合法产物；
// 两者都没有 = 仍然 fail（真无产出不许洗白）。
import test from "node:test";
import assert from "node:assert/strict";

const { roleProductProbe } = await import("./tide-run-backlog.mjs");

const role = "tide-steward";
const taskId = "bl-x--merge";

test("steward：HEAD 前进 → pass（merge commit 形态）", () => {
  const v = roleProductProbe({ role, taskId, evidence: { headSha: "bbb", baseSha: "aaa" } });
  assert.equal(v.status, "pass");
});

test("steward：HEAD 未动但有新 notes → pass（admit 拒绝的合法产物）", () => {
  const v = roleProductProbe({
    role, taskId,
    evidence: { headSha: "aaa", baseSha: "aaa", freshNotes: ["openspec/changes/x/notes/merge-refused.md"] },
  });
  assert.equal(v.status, "pass");
  assert.equal(v.evidence.via, "refusal-notes");
});

test("steward 负例：HEAD 未动且无 notes → fail（真无产出）", () => {
  const v = roleProductProbe({ role, taskId, evidence: { headSha: "aaa", baseSha: "aaa", freshNotes: [] } });
  assert.equal(v.status, "fail");
  assert.equal(v.ok, false);
});

test("steward 负例：freshNotes 读不到（null）不算产物", () => {
  const v = roleProductProbe({ role, taskId, evidence: { headSha: "aaa", baseSha: "aaa", freshNotes: null } });
  assert.equal(v.status, "fail");
});
