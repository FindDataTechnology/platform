import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadDevModeSnapshot } from "../lib/development-modes.js";
import { resolveTemplate } from "../lib/object-templates/store.js";
import { scaffoldObjectDocuments, validateObjectDocument } from "../lib/development-doc-objects.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const MODE_TEMPLATES = {
  bdd: { docId: "feature-spec", templateId: "doc-bdd-scenarios" },
  ddd: { docId: "domain-model", templateId: "doc-ddd-domain-model" },
  discovery: { docId: "discovery-brief", templateId: "doc-discovery-brief" },
  "spec-driven": { docId: "spec", templateId: "doc-spec-driven-spec" },
  tdd: { docId: "test-plan", templateId: "doc-tdd-test-plan" },
  "fast-sprint": { docId: "change-summary", templateId: "doc-change-summary" },
  hybrid: { docId: "behavior-spec", templateId: "doc-bdd-scenarios" },
};

const VALID_BLOCKS = {
  "doc-bdd-scenarios": {
    summary: "用户可以按状态筛选故事并看到对应验收场景。",
    scenarios: [{
      id: "SCN-FILTER-1",
      title: "按状态筛选",
      given: ["存在已完成与未完成故事"],
      when: ["用户选择已完成筛选"],
      // biome-ignore lint/suspicious/noThenProperty: BDD 场景 schema 的必填字段名就是 then
      then: ["列表只显示已完成故事"],
      status: "planned",
    }],
    edgeCases: ["没有任何故事时展示空态"],
  },
  "doc-ddd-domain-model": {
    summary: "限界上下文负责故事与冲刺的规划、状态流转与验收门禁裁决。",
    boundedContext: {
      name: "Tide Sprint",
      responsibility: "管理故事进入冲刺后的计划、执行与集成状态。",
      inScope: ["冲刺规划", "门禁裁决"],
      outOfScope: ["具体业务域建模"],
    },
    ubiquitousLanguage: [{ term: "Packet", definition: "冲刺中可独立执行和验收的工作包。" }],
    aggregates: [{ name: "Sprint", root: "sprintId", invariants: ["同一 packet 只能处于一个运行状态"] }],
  },
  "doc-discovery-brief": {
    summary: "探索发现团队需要一种能保留证据与不确定性的开发前评审材料。",
    problem: "需求在缺少证据的早期就被直接排期，失败成本较高。",
    findings: [{ claim: "多数返工源于验收条件缺失", evidence: "最近十个变更中有六个在评审阶段补验收条件", confidence: "medium" }],
    options: [{ name: "Discovery 简报", pros: ["保留证据链"], cons: ["需要额外评审时间"] }],
    recommendation: "先在探索类任务强制产出简报，再进入实现。",
  },
  "doc-spec-driven-spec": {
    summary: "为冲刺看板审批接口提供可验证的规格契约与验证命令。",
    goals: ["提供同源审批写接口"],
    nonGoals: ["不改变托管模式只读约束"],
    requirements: [{ id: "REQ-APPROVE-1", statement: "本地看板可批准 manual 门禁", acceptance: ["批准后状态回到 awaiting_integration"] }],
    interfaces: [{ name: "POST /api/tide/sprint/approve", contract: "接收 sprintId/packetId/gateId 并返回更新后的门禁结果" }],
    verification: [{ command: "node --test facet/sprint-routes.test.mjs", expected: "全部用例通过" }],
  },
  "doc-tdd-test-plan": {
    summary: "先用测试锁定门禁状态流转，再实现共享裁决逻辑与审批写面。",
    cases: [{ id: "TEST-APPROVE-1", behavior: "批准最后一个阻断门禁后进入待集成", expected: "packet 状态变为 awaiting_integration", command: "node --test facet/sprint-routes.test.mjs" }],
    redGreenLog: [{ phase: "red", command: "node --test facet/sprint-routes.test.mjs", result: "新增审批用例先失败" }],
  },
  "doc-change-summary": {
    summary: "完成开发模式对象模板与看板审批写面的实现和验证。",
    changes: [{ area: "objects/templates", description: "新增五种开发模式的专用对象模板" }],
    verification: [{ command: "node --test", result: "全部通过", status: "passed" }],
  },
};

function linkObjects(worktree) {
  fs.symlinkSync(path.join(REPO_ROOT, "objects"), path.join(worktree, "objects"), "dir");
}

test("all built-in development modes use object documents with pinned dedicated templates", () => {
  for (const [modeId, expected] of Object.entries(MODE_TEMPLATES)) {
    const snapshot = loadDevModeSnapshot(modeId, { repoRoot: REPO_ROOT });
    assert.ok(snapshot.documents.length >= 1, modeId);
    for (const doc of snapshot.documents) {
      assert.equal(doc.format, "object", `${modeId}:${doc.id} should be object format`);
      assert.match(doc.path, /^docs\/tide\/sprints\/\{sprintId\}\/\{packetId\}-/, `${modeId}:${doc.id} path`);
      assert.match(doc.template.digest, /^sha256:[0-9a-f]{64}$/, `${modeId}:${doc.id} digest`);
    }
    const doc = snapshot.documents.find((d) => d.id === expected.docId);
    assert.ok(doc, `${modeId} missing ${expected.docId}`);
    assert.equal(doc.template.id, expected.templateId);
    if (modeId !== "fast-sprint") {
      const summary = snapshot.documents.find((d) => d.id === "change-summary" || d.id === "decision-summary");
      assert.ok(summary, `${modeId} should also carry a summary object document`);
      assert.equal(summary.template.id, "doc-change-summary");
    }
  }
});

test("scaffolded mode documents validate as object instances once filled", () => {
  for (const modeId of ["bdd", "ddd", "discovery", "spec-driven", "tdd", "hybrid"]) {
    const snapshot = loadDevModeSnapshot(modeId, { repoRoot: REPO_ROOT });
    const worktree = fs.mkdtempSync(path.join(os.tmpdir(), `facet-mode-object-${modeId}-`));
    try {
      linkObjects(worktree);
      const documents = snapshot.documents.map((doc) => ({
        ...doc,
        path: doc.path.replace("{sprintId}", "sprint-1").replace("{packetId}", "pkt-001"),
      }));
      const scaffold = scaffoldObjectDocuments({ worktree, packet: { id: "pkt-001", documents } });
      assert.equal(scaffold.errors.length, 0, JSON.stringify(scaffold.errors));
      assert.equal(scaffold.initialized.length, documents.length, `${modeId} should scaffold every object document`);
      for (const doc of documents) {
        const instanceFile = path.join(worktree, doc.path, "instance.json");
        const instance = JSON.parse(fs.readFileSync(instanceFile, "utf8"));
        assert.equal(instance.status, "draft");
        assert.equal(instance.template.id, doc.template.id);
        instance.blocks = VALID_BLOCKS[doc.template.id];
        instance.status = "review";
        instance.version = "1.0.0";
        fs.writeFileSync(instanceFile, `${JSON.stringify(instance, null, 2)}\n`);
        const result = validateObjectDocument({ worktree, doc });
        assert.equal(result.status, "present", `${modeId}:${doc.id} -> ${result.detail}`);
        assert.equal(result.object.template.id, doc.template.id);
      }
    } finally {
      fs.rmSync(worktree, { recursive: true, force: true });
    }
  }
});

test("hybrid mode composes stage methods and pins all five method documents", () => {
  const snapshot = loadDevModeSnapshot("hybrid", { repoRoot: REPO_ROOT });
  assert.deepEqual(snapshot.method.stages.map((s) => s.id), ["discover", "model", "specify", "implement", "verify", "land"]);
  assert.deepEqual(snapshot.method.stages.map((s) => s.method), [
    "Discovery 探索",
    "DDD 领域建模",
    "BDD 行为规格",
    "TDD 测试先行",
    "Continuous Verification（lint/测试/验收）",
    "DevOps 集成交付",
  ]);
  for (const stage of snapshot.method.stages) assert.ok(stage.practices.length >= 2, `${stage.id} should carry practices`);
  assert.deepEqual(snapshot.documents.map((d) => d.id), ["discovery-brief", "domain-model", "behavior-spec", "test-plan", "change-summary"]);
  assert.ok(snapshot.documents.every((d) => d.required && d.format === "object"));
  const review = snapshot.method.gates.find((g) => g.id === "method-review");
  assert.equal(review.type, "judge");
  assert.equal(review.required, true);
  assert.equal(review.stage, "specify");
  for (const [gateId, stage, docId] of [
    ["discover-docs", "discover", "discovery-brief"],
    ["model-docs", "model", "domain-model"],
    ["specify-docs", "specify", "behavior-spec"],
    ["implement-docs", "implement", "test-plan"],
    ["delivery-docs", "land", "change-summary"],
  ]) {
    const gate = snapshot.method.gates.find((g) => g.id === gateId);
    assert.ok(gate, gateId);
    assert.equal(gate.stage, stage);
    assert.equal(gate.check, "documents-stage");
    assert.equal(gate.required, true);
    const doc = snapshot.documents.find((d) => d.id === docId);
    assert.ok(doc, docId);
    assert.equal(doc.stage, stage, `${gateId} should check its own stage document`);
  }
});

test("dedicated templates are published in the object registry and pinned to the mode manifest", () => {
  for (const { templateId } of Object.values(MODE_TEMPLATES)) {
    const resolved = resolveTemplate(path.join(REPO_ROOT, "objects"), `${templateId}@1.0.0`);
    assert.equal(resolved.deprecated, false, templateId);
    const modeId = Object.keys(MODE_TEMPLATES).find((id) => MODE_TEMPLATES[id].templateId === templateId);
    const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "modes", modeId, "mode.json"), "utf8"));
    const pinned = manifest.documents.find((d) => d.template.id === templateId);
    assert.equal(pinned.template.version, resolved.version);
    assert.equal(pinned.template.digest, resolved.digest);
  }
});
