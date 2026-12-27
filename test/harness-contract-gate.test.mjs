#!/usr/bin/env node
// Disk-level integration tests for the Spec-Driven Harness contract gate.
// Covers: open change gate in check-product-blueprint changes, audit CLI/helper,
// legacy story compatibility, and the two real repo changes.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { auditContractRepo, evaluateChangeHarnessContractGate } from "../scripts/lib/harness-contract-repo.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const CHECK_SCRIPT = path.join(REPO_ROOT, "scripts", "check-product-blueprint.mjs");
const dirs = [];

const BLUEPRINT_HEAD = `schema: product-blueprint/v1
version: 1
vision: 规范驱动 Harness 契约层
problem: 迭代基础设施留到事后补丁
outcomes:
  - 开工前解析契约
roles:
  - id: R-op
    name: 操作者
    wants: 可预期的迭代
out_of_scope:
  - 不做概率生成
uses:
  domains: [serious-text]
  capabilities: [legal-text]
  components: [DataTable]
user_stories:
`;

const CONTRACT_STORY = `  - id: S-harness
    title: Harness 契约故事
    as_a: R-op
    i_want: 提前声明契约
    so_that: 不靠概率生成
    status: ready
    harness_contract:
      required_capabilities:
        - cap.alpha
      boundaries:
        - 不绕过 OpenSpec
      legacy_touchpoints:
        - id: legacy-x
          path: lib/x.js
          risk: 旧入口需要适配
      invariants:
        - id: inv-x
          text: 契约必须可验证
      non_goals:
        - 不做第二套系统
    links:
      changes: [change-a]
    acceptance:
      - id: A1
        given: 契约已声明
        when: 运行门禁
        then: 产出证据
`;

const LEGACY_STORY = `  - id: S-legacy
    title: 旧故事
    as_a: R-op
    i_want: 保持兼容
    so_that: 不被追溯判红
    status: ready
    links:
      changes: [change-legacy]
    acceptance:
      - id: L1
        given: 旧故事没有契约
        when: 运行门禁
        then: 不新增错误
`;

const VALID_CONTRACT = `schema: harness-contract/1
stories: [S-harness]
capabilities:
  - id: cap.alpha
    mode: reuse
    ref: lib/alpha.js
legacy:
  - id: legacy-x
    path: lib/x.js
    adapter: lib/x-adapter.js
    characterization: test/x.test.mjs
boundaries_acknowledged: true
invariants:
  - id: inv-x
    text: 契约必须可验证
    verified_by: test/x.test.mjs
non_goals_acknowledged: true
`;

const ACCEPTANCE = `scenarios:
  - story: S-harness
    scenario: A1
    kind: command-succeeds
    target: node --test test/x.test.mjs
    expect: "pass"
`;

const LEGACY_ACCEPTANCE = `scenarios:
  - story: S-legacy
    scenario: L1
    kind: command-succeeds
    target: node --test test/legacy.test.mjs
    expect: "pass"
`;

function makeRepo({ blueprintBody, changes }) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "harness-contract-gate-"));
  dirs.push(repo);
  fs.mkdirSync(path.join(repo, "web", "public"), { recursive: true });
  fs.writeFileSync(path.join(repo, "web", "public", "domains.json"), JSON.stringify({ domains: [{ id: "serious-text" }, { id: "yizuo-platform" }] }));
  fs.mkdirSync(path.join(repo, "site-plaza"), { recursive: true });
  fs.writeFileSync(path.join(repo, "site-plaza", "capability-domains.json"), JSON.stringify({ domains: [{ slug: "legal-text" }, { slug: "yizuo-cluster" }] }));
  fs.mkdirSync(path.join(repo, "packages", "facet-components", "src"), { recursive: true });
  fs.writeFileSync(path.join(repo, "packages", "facet-components", "src", "index.ts"), 'export { DataTable } from "./data-table/index";\nexport { KPIRow } from "./dashboard-grid/index";\n');
  fs.mkdirSync(path.join(repo, "product-blueprints"), { recursive: true });
  fs.writeFileSync(path.join(repo, "product-blueprints", "harness.yaml"), blueprintBody);
  for (const [id, spec] of Object.entries(changes)) {
    const dir = path.join(repo, "openspec", "changes", id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "proposal.md"), spec.proposal);
    fs.writeFileSync(path.join(dir, ".openspec.yaml"), "schema: spec-driven\ncreated: 2026-12-26\n");
    if (spec.acceptance) fs.writeFileSync(path.join(dir, "acceptance.yaml"), spec.acceptance);
    if (spec.contract !== undefined) fs.writeFileSync(path.join(dir, "harness-contract.yaml"), spec.contract);
  }
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  git("init", "-q");
  git("config", "user.email", "tide@example.test");
  git("config", "user.name", "tide");
  git("add", "-A");
  git("commit", "-qm", "base");
  return repo;
}

function runCheck(repo) {
  try {
    const stdout = execFileSync(process.execPath, [CHECK_SCRIPT, "--root", repo, "changes", "--strict"], { encoding: "utf8" });
    return { code: 0, stdout };
  } catch (err) {
    return { code: err.status ?? 1, stdout: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  }
}

const PROPOSAL = (stories) => `---\nstories: [${stories}]\n---\n\n# Change\n\n## Why\n\n测试。\n\n## Stories\n\n${stories.split(",").map((id) => `- \`${id.trim()}\` — story`).join("\n")}\n`;

test.after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

test("open change with valid harness-contract.yaml passes check --strict", () => {
  const repo = makeRepo({
    blueprintBody: BLUEPRINT_HEAD + CONTRACT_STORY + LEGACY_STORY,
    changes: {
      "change-a": { proposal: PROPOSAL("S-harness"), acceptance: ACCEPTANCE, contract: VALID_CONTRACT },
      "change-legacy": { proposal: PROPOSAL("S-legacy"), acceptance: LEGACY_ACCEPTANCE },
    },
  });
  const r = runCheck(repo);
  assert.equal(r.code, 0, r.stdout);
  const audit = auditContractRepo(repo);
  assert.equal(audit.summary.openGateFailures, 0);
  assert.equal(audit.summary.contractStories, 1);
  assert.equal(audit.summary.changesWithContract, 1);
});

test("missing harness-contract.yaml on a declared story is open-red", () => {
  const repo = makeRepo({
    blueprintBody: BLUEPRINT_HEAD + CONTRACT_STORY + LEGACY_STORY,
    changes: { "change-a": { proposal: PROPOSAL("S-harness"), acceptance: ACCEPTANCE } },
  });
  const r = runCheck(repo);
  assert.equal(r.code, 1, r.stdout);
  assert.match(r.stdout, /HARNESS_CONTRACT_MISSING/);
  const audit = auditContractRepo(repo);
  assert.equal(audit.openFailures.length, 1);
  assert.equal(audit.openFailures[0].changeId, "change-a");
});

test("legacy contract issues: reuse ref, legacy adapter/characterization, boundaries, invariant evidence", () => {
  const repo = makeRepo({
    blueprintBody: BLUEPRINT_HEAD + CONTRACT_STORY + LEGACY_STORY,
    changes: {
      "change-a": {
        proposal: PROPOSAL("S-harness"),
        acceptance: ACCEPTANCE,
        contract: `schema: harness-contract/1
stories: [S-harness]
capabilities:
  - id: cap.alpha
    mode: reuse
legacy:
  - id: legacy-x
    path: lib/x.js
boundaries_acknowledged: false
invariants:
  - id: inv-x
    text: 契约必须可验证
non_goals_acknowledged: true
`,
      },
      "change-legacy": { proposal: PROPOSAL("S-legacy"), acceptance: LEGACY_ACCEPTANCE },
    },
  });
  const r = runCheck(repo);
  assert.equal(r.code, 1, r.stdout);
  for (const code of ["CAPABILITY_REUSE_REF_MISSING", "LEGACY_ADAPTER_MISSING", "LEGACY_CHARACTERIZATION_MISSING", "BOUNDARIES_NOT_ACKNOWLEDGED", "INVARIANT_NOT_VERIFIED"]) {
    assert.match(r.stdout, new RegExp(code));
  }
});

test("ledger readiness: reuse capability must exist and be ready", () => {
  const repo = makeRepo({
    blueprintBody: BLUEPRINT_HEAD + CONTRACT_STORY + LEGACY_STORY,
    changes: { "change-a": { proposal: PROPOSAL("S-harness"), acceptance: ACCEPTANCE, contract: VALID_CONTRACT } },
  });
  const gate = evaluateChangeHarnessContractGate(repo, {
    changeId: "change-a",
    dir: path.join(repo, "openspec", "changes", "change-a"),
    capabilities: [{ id: "cap.alpha", status: "draft" }],
  });
  assert.equal(gate.ok, false);
  assert.ok(gate.errors.some((e) => e.code === "CAPABILITY_NOT_READY"));
  const okGate = evaluateChangeHarnessContractGate(repo, {
    changeId: "change-a",
    dir: path.join(repo, "openspec", "changes", "change-a"),
    capabilities: [{ id: "cap.alpha", status: "ready" }],
  });
  assert.equal(okGate.ok, true, JSON.stringify(okGate.errors));
});

test("new capability requires ref + tests", () => {
  const repo = makeRepo({
    blueprintBody: BLUEPRINT_HEAD + CONTRACT_STORY + LEGACY_STORY,
    changes: {
      "change-a": {
        proposal: PROPOSAL("S-harness"),
        acceptance: ACCEPTANCE,
        contract: VALID_CONTRACT.replace("  - id: cap.alpha\n    mode: reuse\n    ref: lib/alpha.js", "  - id: cap.alpha\n    mode: new\n    ref: lib/alpha.js"),
      },
    },
  });
  const gate = evaluateChangeHarnessContractGate(repo, {
    changeId: "change-a",
    dir: path.join(repo, "openspec", "changes", "change-a"),
  });
  assert.equal(gate.ok, false);
  assert.ok(gate.errors.some((e) => e.code === "NEW_CAPABILITY_UNVERIFIED"));
});

test("legacy story without harness_contract is not gated", () => {
  const repo = makeRepo({
    blueprintBody: BLUEPRINT_HEAD + CONTRACT_STORY + LEGACY_STORY,
    changes: {
      "change-a": { proposal: PROPOSAL("S-harness"), acceptance: ACCEPTANCE, contract: VALID_CONTRACT },
      "change-legacy": { proposal: PROPOSAL("S-legacy"), acceptance: LEGACY_ACCEPTANCE },
    },
  });
  const gate = evaluateChangeHarnessContractGate(repo, {
    changeId: "change-legacy",
    dir: path.join(repo, "openspec", "changes", "change-legacy"),
  });
  assert.equal(gate.ok, true, JSON.stringify(gate.errors));
});

test("real repo: the Harness changes resolve all contracts under the current blueprints", () => {
  const audit = auditContractRepo(REPO_ROOT, { blueprintId: "long-term-collaboration" });
  assert.equal(audit.schema, "harness-contract-audit/1");
  assert.equal(audit.summary.contractStories, 15);
  assert.equal(audit.summary.openGateFailures, 0, JSON.stringify(audit.openFailures));
  // openspec/changes/ is pruned from the public snapshot; change-level contract
  // rows only exist in the private tree, while blueprint story contracts stay.
  if (fs.existsSync(path.join(REPO_ROOT, "openspec", "changes"))) {
    assert.ok(audit.summary.changesWithContract >= 13, `expected the 12 Harness change contracts + facet-memory-lineage-diff, got ${audit.summary.changesWithContract}`);
  } else {
    assert.equal(audit.summary.changesWithContract, 0, "public snapshot ships no openspec/changes archives");
  }
  const ids = audit.storyContracts.map((s) => s.storyId).sort();
  for (const id of ["us-collab-spec-harness-contract", "us-collab-capability-ledger", "us-collab-harness-memory-contract", "us-collab-perspective-ledger", "us-collab-capability-runtime", "us-collab-acp-session-continuity", "us-collab-runtime-enforcement-closure", "us-collab-capability-precipitation", "us-collab-memory-precipitation", "us-collab-memory-maintenance", "us-collab-memory-review", "us-collab-memory-review-queue", "us-collab-memory-transfer", "us-collab-memory-conflict-resolution", "us-collab-memory-lineage"]) {
    assert.ok(ids.includes(id), `missing ${id}`);
  }
});