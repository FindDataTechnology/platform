import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  DEV_MODE_SCHEMA,
  listDevModes,
  loadDevModeSnapshot,
  summarizeDevMode,
  validateDevModeManifest,
} from "../lib/development-modes.js";
import { modeMain } from "../facet/cli/mode-commands.mjs";
import { sprintMain } from "../facet/cli/sprint-commands.mjs";
import { buildModesPayload, readSprintSnapshot } from "../facet/sprint-routes.js";
import { compareDevModeExplanations, explainDevMode } from "../lib/development-mode-explain.js";
import { methodPromptLines } from "../lib/development-methods.js";
import { buildPacketPrompt } from "../lib/facet-sprint.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function git(cwd, args) {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout.trim();
}

function makeRepoWithMode() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-dev-mode-repo-"));
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test"]);
  fs.mkdirSync(path.join(dir, "product-blueprints"), { recursive: true });
  fs.writeFileSync(path.join(dir, "README.md"), "hello\n");
  fs.writeFileSync(path.join(dir, "product-blueprints", "alpha.yaml"), `schema: product-blueprint/v1
version: 1
title: Alpha
user_stories:
  - id: us-alpha-one
    title: Alpha one story
    status: ready
    acceptance:
      - id: A1
        given: a repo
        when: alpha runs
        then: it passes
  - id: us-alpha-two
    title: Alpha two story
    status: ready
    acceptance:
      - id: A2
        given: a repo
        when: alpha two runs
        then: it passes
`);
  fs.writeFileSync(path.join(dir, "product-blueprints", "beta.yaml"), `schema: product-blueprint/v1
version: 1
title: Beta
user_stories:
  - id: us-beta-one
    title: Beta one story
    status: ready
    acceptance:
      - id: B1
        given: a repo
        when: beta runs
        then: it passes
`);
  fs.mkdirSync(path.join(dir, "openspec", "changes", "change-x"), { recursive: true });
  fs.writeFileSync(path.join(dir, "openspec", "changes", "change-x", "tasks.md"), "- [ ] finish change x\n");
  fs.cpSync(path.join(REPO_ROOT, "modes", "fast-sprint"), path.join(dir, "modes", "fast-sprint"), { recursive: true });
  // These tests exercise the legacy packet-level mode contract (per-packet
  // verify command + integration gate passed at merge). Central batch
  // verification is opt-in via execution.centralVerify and has its own tests
  // in test/facet-sprint.test.mjs; strip it here so both contracts are covered.
  const copiedModePath = path.join(dir, "modes", "fast-sprint", "mode.json");
  const copiedMode = JSON.parse(fs.readFileSync(copiedModePath, "utf8"));
  if (copiedMode.execution) delete copiedMode.execution.centralVerify;
  fs.writeFileSync(copiedModePath, JSON.stringify(copiedMode, null, 2) + "\n");
  fs.cpSync(path.join(REPO_ROOT, "objects", "registry"), path.join(dir, "objects", "registry"), { recursive: true });
  fs.cpSync(path.join(REPO_ROOT, "objects", "templates"), path.join(dir, "objects", "templates"), { recursive: true });
  git(dir, ["add", "."]);
  git(dir, ["commit", "-qm", "init"]);
  return dir;
}

// 测试环境隔离：这些 CLI 会经 resolveDevModeSelection 读「活跃开发模式选择器」，
// 而它落在 $TIDE_DISPATCH_DIR/dev-mode（缺省 ~/.facet/dispatch/dev-mode）——那是
// **开发者机器/泵的运行时状态**（本机泵当前把 dev-mode 设成 orchestration-solution，
// 于是只带 modes/fast-sprint 的夹具仓解析不出模式，断言 mode=null 全红；CI 上没有
// 这个文件，本地与 CI 因此给出不同结论）。测试 MUST NOT 依赖跑测试那台机器的选择器：
// 统一指向一次性的空 dispatch 目录，选择器链从「无 env 覆盖、无 active 文件」起步。
const TEST_ENV = Object.freeze({
  ...process.env,
  TIDE_DISPATCH_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "facet-dev-mode-dispatch-")),
  TIDE_DEV_MODE: "",
  TIDE_SPRINT_DEV_MODE: "",
});

function runSprintCli(argv, deps = {}) {
  const out = [];
  const errs = [];
  return sprintMain(argv, {
    env: TEST_ENV,
    ...deps,
    log: (line) => out.push(line),
    logError: (line) => errs.push(line),
  }).then((code) => ({
    code,
    out: out.length ? JSON.parse(out[out.length - 1]) : null,
    err: errs.length ? JSON.parse(errs[errs.length - 1]) : null,
  }));
}

function runModeCli(argv, deps = {}) {
  const out = [];
  const errs = [];
  return modeMain(argv, {
    env: TEST_ENV,
    ...deps,
    log: (line) => out.push(line),
    logError: (line) => errs.push(line),
  }).then((code) => ({
    code,
    out: out.length ? JSON.parse(out[out.length - 1]) : null,
    err: errs.length ? JSON.parse(errs[errs.length - 1]) : null,
  }));
}

function completeChangeSummaryObject(worktree, doc, packetId) {
  const instanceFile = path.join(worktree, doc.path, "instance.json");
  const data = JSON.parse(fs.readFileSync(instanceFile, "utf8"));
  data.status = "review";
  data.blocks = {
    summary: `完成 ${packetId} 的实现并通过对象文档门禁校验。`,
    changes: [{ area: "docs/tide", description: "补齐对象实例文档并验证门禁" }],
    verification: [{ command: "node --test", result: "targeted tests passed", status: "passed" }],
  };
  data.changelog = [
    ...(Array.isArray(data.changelog) ? data.changelog : []),
    { version: data.version, change: "补全 blocks 并提交评审" },
  ];
  fs.writeFileSync(instanceFile, JSON.stringify(data, null, 2) + "\n");
}

function fillPacketDocuments(packet) {
  const worktree = packet.worktree;
  const conditions = Array.isArray(packet.conditions) ? packet.conditions : [];
  for (const doc of packet.documents ?? []) {
    if (!doc.path || (doc.when && !conditions.includes(doc.when))) continue;
    if (doc.format === "object") {
      const instanceFile = path.join(worktree, doc.path, "instance.json");
      if (fs.existsSync(instanceFile)) completeChangeSummaryObject(worktree, doc, packet.id);
      else throw new Error("object document was not scaffolded: " + doc.id);
      continue;
    }
    const target = path.join(worktree, doc.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, `# ${doc.title ?? doc.id}\n\n证据：${packet.id}\n`);
  }
}

test("fast-sprint development mode validates, snapshots materials, and is listed by mode CLI", async () => {
  const listed = listDevModes({ repoRoot: REPO_ROOT });
  const entry = listed.modes.find((m) => m.id === "fast-sprint");
  assert.ok(entry, JSON.stringify(listed));
  assert.equal(entry.ok, true);
  assert.equal(entry.name, "快捷开发模式");
  assert.deepEqual(entry.planning.sources, ["blueprints", "changes"]);
  assert.equal(entry.planning.groupBy, "blueprint");
  assert.equal(entry.planning.capacity, 18);
  assert.equal(entry.planning.limit, 200);
  assert.equal(entry.materials.length, 2);
  assert.deepEqual(entry.materials.map((m) => m.id), ["delivery-contract", "story-sprint-guide"]);
  assert.equal(entry.documents.length, 2);
  assert.deepEqual(entry.documents.map((d) => d.id), ["change-summary", "architecture-impact"]);
  assert.equal(entry.documents[0].title, "变更摘要");
  assert.equal(entry.documents[0].stage, "land");
  assert.equal(entry.documents[0].required, true);
  assert.equal(entry.documents[0].template.id, "doc-change-summary");
  assert.equal(entry.documents[0].template.version, "1.0.0");
  assert.match(entry.documents[0].template.digest, /^sha256:[0-9a-f]{64}$/);
  assert.equal(entry.documents[0].scope, "packet");
  assert.equal(entry.documents[1].required, true, "条件命中即必选");
  assert.equal(entry.documents[1].scope, "packet");
  assert.equal(entry.documents[1].when, "architecture_changed");
  assert.equal(entry.documents[1].template.id, "doc-architecture-spec");
  assert.equal(entry.documents[1].template.version, "1.1.0");
  assert.equal(entry.method.id, "scrum");
  assert.equal(entry.method.name, "Scrum（敏捷交付）");
  assert.deepEqual(entry.method.stages.map((s) => s.id), ["plan", "implement", "verify", "land"]);
  assert.deepEqual(entry.method.stages.map((s) => s.role), ["worker", "worker", "worker", "integrator"]);
  assert.deepEqual(entry.method.gates.map((g) => g.id), ["acceptance", "verify-command", "delivery-docs", "integration"]);
  assert.equal(entry.method.gates[0].stage, "verify");
  assert.equal(entry.method.gates[1].stage, "verify");
  assert.equal(entry.method.gates[2].stage, "land");
  assert.equal(entry.method.roles.length, 2);
  assert.equal(entry.method.roles[0].id, "worker");
  assert.deepEqual(entry.execution.centralVerify, {
    command: "node scripts/tide-sprint-central-verify.mjs",
    timeoutMs: 4200000,
    batchSize: 6,
    required: true,
  });

  const snapshot = loadDevModeSnapshot("fast-sprint", { repoRoot: REPO_ROOT });
  assert.equal(snapshot.schema, "tide-development-mode-snapshot/1");
  assert.match(snapshot.materials[0].content, /敏捷交付契约/);
  assert.match(snapshot.materials[1].content, /Story → Sprint 执行指南/);
  assert.equal(snapshot.documents.length, 2);
  assert.equal(snapshot.documents[0].template.digest, entry.documents[0].template.digest);
  assert.equal(snapshot.method.id, "scrum");
  assert.deepEqual(snapshot.method.stages.map((s) => s.exitCriteria.length), [2, 2, 3, 5]);
  assert.match(snapshot.prompt.resultMarker, /SPRINT_RESULT/);
  const summary = summarizeDevMode(snapshot);
  assert.equal("content" in summary.materials[0], false, "public summary must not duplicate material bodies");
  assert.equal(summary.documents.length, 2);
  assert.equal(summary.documents[0].title, "变更摘要");
  assert.equal(summary.documents[0].template.id, "doc-change-summary");
  assert.equal(summary.method.id, "scrum");
  assert.equal(summary.method.gates.length, 4);
  assert.equal(summary.method.gates.some((g) => g.id === "delivery-docs" && g.check === "documents-required"), true);
  assert.equal(summary.method.bindings.memory.keyBy, "change");

  const show = await runModeCli(["show", "--id", "fast-sprint", "--repo", REPO_ROOT]);
  assert.equal(show.code, 0, JSON.stringify(show));
  assert.equal(show.out.ok, true);
  assert.equal(show.out.summary.id, "fast-sprint");
  assert.equal(show.out.summary.documents.length, 2);
  assert.equal(show.out.summary.method.id, "scrum");
  assert.match(show.out.mode.materials[0].content, /敏捷交付契约/);
  assert.equal(show.out.mode.documents[1].template.id, "doc-architecture-spec");
  assert.equal(show.out.mode.method.roles[1].id, "integrator");

  const validate = await runModeCli(["validate", "--repo", REPO_ROOT]);
  assert.equal(validate.code, 0, JSON.stringify(validate));
  assert.equal(validate.out.ok, true);
  // 不锁死模式总数：新增模式（orchestration-solution / pattern-shaping 就各加过一次）
  // 不该让这条断言变红——validate 的语义是「仓里每个模式都合法」，不是「恰好 8 个」。
  // 锁的是「随仓变化的清单」这件事本身：至少包含全部内置模式 id，且每个都 ok。
  const expectedModeIds = [
    "bdd",
    "ddd",
    "discovery",
    "fast-sprint",
    "hybrid",
    "orchestration-solution",
    "pattern-shaping",
    "solution-design",
    "spec-driven",
    "tdd",
  ];
  const gotModeIds = validate.out.results.map((r) => r.id).sort();
  for (const id of expectedModeIds) assert.ok(gotModeIds.includes(id), `模式 ${id} 不在 validate 结果里`);
  assert.deepEqual(
    validate.out.results.filter((r) => !r.ok).map((r) => r.id),
    [],
    "每个模式都必须 validate ok",
  );
  const fastValidated = validate.out.results.find((r) => r.id === "fast-sprint");
  assert.equal(fastValidated.ok, true);
  assert.equal(fastValidated.documents.length, 2);
  assert.equal(fastValidated.method.id, "scrum");
  assert.equal(fastValidated.method.gates.length, 4);
  assert.equal(fastValidated.documents[0].path, "docs/tide/sprints/{sprintId}/{packetId}-change-summary");
  assert.equal(fastValidated.documents[0].format, "object");
});

test("development mode validation rejects bad schema, missing material, and path traversal", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-dev-mode-invalid-"));
  try {
    const modeDir = path.join(tmp, "modes", "bad-mode");
    fs.mkdirSync(modeDir, { recursive: true });
    const manifest = {
      schema: DEV_MODE_SCHEMA,
      id: "bad-mode",
      name: "Bad",
      version: "1",
      planning: { sources: ["blueprints"], capacity: 18, limit: 18 },
      materials: [{ id: "missing", title: "Missing", file: "materials/nope.md" }, { id: "escape", title: "Escape", file: "../outside.md" }],
    };
    const invalid = validateDevModeManifest(manifest, { expectedId: "bad-mode", modeDir, repoRoot: tmp });
    assert.equal(invalid.ok, false);
    assert.ok(invalid.errors.some((e) => /does not exist/.test(e)));
    assert.ok(invalid.errors.some((e) => /escapes the mode directory/.test(e)));

    fs.writeFileSync(path.join(modeDir, "mode.json"), JSON.stringify({ ...manifest, schema: "wrong/1", id: "other" }));
    assert.throws(() => loadDevModeSnapshot("bad-mode", { repoRoot: tmp }), (err) => err?.code === "DEV_MODE_INVALID" && /schema must be/.test(err.message));
    const listed = listDevModes({ repoRoot: tmp });
    assert.equal(listed.modes.length, 1);
    assert.equal(listed.modes[0].ok, false);
    assert.equal(listed.modes[0].error.code, "DEV_MODE_INVALID");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("development mode documents require pinned object-template references and reject unpinned shorthand", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-dev-mode-documents-"));
  try {
    const base = {
      schema: DEV_MODE_SCHEMA,
      id: "doc-mode",
      name: "Doc Mode",
      version: "1",
      planning: { sources: ["blueprints"], capacity: 18, limit: 18 },
      documents: [
        {
          id: "change-summary",
          title: "变更摘要",
          stage: "land",
          required: true,
          template: {
            id: "doc-change-summary",
            version: "1.0.0",
            digest: "sha256:95e0fec7433b391bb86f76ae330ecdbb23b91725dfa56634fc3db7f5049bb5e7",
          },
        },
        {
          id: "architecture-impact",
          stage: "land",
          required: false,
          when: "architecture_changed",
          template: {
            id: "doc-architecture-spec",
            version: "1.1.0",
            digest: "sha256:58d4354d8c95279a9f6045067fbfb3ae97ce42af1232804b5d2adf3c66ecc003",
          },
        },
      ],
    };
    const valid = validateDevModeManifest(base, { expectedId: "doc-mode", modeDir: tmp, repoRoot: tmp });
    assert.equal(valid.ok, true, JSON.stringify(valid.errors));
    assert.equal(valid.normalized.documents[0].title, "变更摘要");
    assert.equal(valid.normalized.documents[1].title, "architecture-impact");
    assert.equal(valid.normalized.documents[1].when, "architecture_changed");

    const invalid = validateDevModeManifest({
      ...base,
      documents: [
        { id: "unpinned", stage: "land", required: true, template: "doc-change-summary@latest" },
        {
          id: "bad-doc",
          stage: "Bad Stage",
          required: "yes",
          when: "Has Space",
          template: { id: "doc-change-summary", version: "latest", digest: "sha256:nope" },
        },
        {
          id: "bad-doc",
          stage: "land",
          required: true,
          template: { id: "doc-change-summary", version: "1.0.0", digest: "sha256:95e0fec7433b391bb86f76ae330ecdbb23b91725dfa56634fc3db7f5049bb5e7" },
        },
      ],
    }, { expectedId: "doc-mode", modeDir: tmp, repoRoot: tmp });
    assert.equal(invalid.ok, false);
    assert.ok(invalid.errors.some((e) => /template must be an object/.test(e)));
    assert.ok(invalid.errors.some((e) => /duplicates another document/.test(e)));
    assert.ok(invalid.errors.some((e) => /stage must match/.test(e)));
    assert.ok(invalid.errors.some((e) => /required must be a boolean/.test(e)));
    assert.ok(invalid.errors.some((e) => /when must match/.test(e)));
    assert.ok(invalid.errors.some((e) => /version must be an exact semver/.test(e)));
    assert.ok(invalid.errors.some((e) => /digest must be sha256/.test(e)));

    const notArray = validateDevModeManifest({ ...base, documents: "doc-change-summary@latest" }, { expectedId: "doc-mode", modeDir: tmp, repoRoot: tmp });
    assert.equal(notArray.ok, false);
    assert.ok(notArray.errors.includes("documents must be an array when provided"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("development mode method validates stages/gates/roles, binds documents, and pins snapshot digest", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-dev-mode-method-"));
  try {
    const method = {
      id: "bdd",
      name: "BDD",
      description: "行为契约驱动",
      stages: [
        { id: "discover", title: "Discovery", intent: "先澄清目标与约束", exitCriteria: ["问题边界清楚"] },
        { id: "specify", title: "Specify", intent: "写可验证行为场景", method: "BDD 行为规格", practices: ["用 Given/When/Then 描述行为", "覆盖失败路径"], role: "planner" },
        { id: "land", title: "Deliver", intent: "实现并交付" },
      ],
      gates: [
        { id: "scenario-review", stage: "specify", title: "场景评审", type: "judge", required: true, description: "Given/When/Then 可验证" },
      ],
      roles: [
        { id: "planner", title: "规划者", responsibility: "定义场景与边界" },
      ],
    };
    const base = {
      schema: DEV_MODE_SCHEMA,
      id: "bdd-mode",
      name: "BDD Mode",
      version: "1",
      planning: { sources: ["blueprints"], capacity: 18, limit: 18 },
      method,
      documents: [{
        id: "change-summary",
        title: "变更摘要",
        stage: "land",
        required: true,
        template: { id: "doc-change-summary", version: "1.0.0", digest: "sha256:95e0fec7433b391bb86f76ae330ecdbb23b91725dfa56634fc3db7f5049bb5e7" },
      }],
    };
    const valid = validateDevModeManifest(base, { expectedId: "bdd-mode", modeDir: tmp, repoRoot: tmp });
    assert.equal(valid.ok, true, JSON.stringify(valid.errors));
    assert.equal(valid.normalized.method.id, "bdd");
    assert.deepEqual(valid.normalized.method.stages.map((s) => s.id), ["discover", "specify", "land"]);
    assert.equal(valid.normalized.method.stages[1].method, "BDD 行为规格");
    assert.deepEqual(valid.normalized.method.stages[1].practices, ["用 Given/When/Then 描述行为", "覆盖失败路径"]);
    assert.equal(valid.normalized.method.stages[0].method, undefined, "stage method is optional");
    assert.equal(valid.normalized.method.stages[1].role, "planner");
    assert.equal(valid.normalized.method.stages[0].role, undefined, "stage role is optional");
    const stagePromptLines = methodPromptLines(valid.normalized.method, { stage: "specify" });
    assert.equal(stagePromptLines.includes("当前阶段责任角色：planner · 规划者：定义场景与边界"), true, JSON.stringify(stagePromptLines));
    const allPromptLines = methodPromptLines(valid.normalized.method);
    assert.equal(allPromptLines.some((line) => line.includes("责任角色：planner · 规划者")), true, JSON.stringify(allPromptLines));
    assert.equal(valid.normalized.method.gates[0].type, "judge");
    assert.equal(valid.normalized.method.roles[0].id, "planner");

    const routed = validateDevModeManifest({
      ...base,
      method: {
        ...method,
        bindings: {
          a2a: {
            channel: "tide.sprint",
            notifyOn: ["verify_failed"],
            roleEndpoints: { planner: "http://role-planner.local:1234" },
          },
        },
      },
    }, { expectedId: "bdd-mode", modeDir: tmp, repoRoot: tmp });
    assert.equal(routed.ok, true, JSON.stringify(routed.errors));
    assert.deepEqual(routed.normalized.method.bindings.a2a.roleEndpoints, { planner: "http://role-planner.local:1234" });
    const unknownRoleRoute = validateDevModeManifest({
      ...base,
      method: {
        ...method,
        bindings: {
          a2a: {
            channel: "tide.sprint",
            notifyOn: ["verify_failed"],
            roleEndpoints: { ghost: "http://ghost.local:1234" },
          },
        },
      },
    }, { expectedId: "bdd-mode", modeDir: tmp, repoRoot: tmp });
    assert.equal(unknownRoleRoute.ok, false);
    assert.ok(unknownRoleRoute.errors.some((e) => /roleEndpoints references unknown role: ghost/.test(e)), JSON.stringify(unknownRoleRoute.errors));

    const bad = validateDevModeManifest({
      ...base,
      method: {
        id: "Bad Method",
        name: "",
        stages: [
          { id: "land", title: "", intent: "", exitCriteria: "not-array", method: 42, practices: "not-array", role: "missing-role" },
          { id: "land", title: "dup", intent: "ok", role: 42 },
        ],
        gates: [
          { id: "bad gate", stage: "missing", title: "Bad", type: "magic", required: "yes" },
        ],
        roles: [
          { id: "R", title: "", responsibility: "" },
        ],
      },
      documents: [
        { ...base.documents[0], stage: "nowhere" },
      ],
    }, { expectedId: "bdd-mode", modeDir: tmp, repoRoot: tmp });
    assert.equal(bad.ok, false);
    assert.ok(bad.errors.some((e) => /method\.id must match/.test(e)));
    assert.ok(bad.errors.some((e) => /method\.name must be/.test(e)));
    assert.ok(bad.errors.some((e) => /duplicates another stage/.test(e)));
    assert.ok(bad.errors.some((e) => /intent must be/.test(e)));
    assert.ok(bad.errors.some((e) => /method\.stages\[0\]\.method must be a string/.test(e)));
    assert.ok(bad.errors.some((e) => /method\.stages\[0\]\.practices must be an array/.test(e)));
    assert.ok(bad.errors.some((e) => /method\.stages\[0\]\.role references unknown role: missing-role/.test(e)));
    assert.ok(bad.errors.some((e) => /method\.stages\[1\]\.role must match/.test(e)));
    assert.ok(bad.errors.some((e) => /type must be one of/.test(e)));
    assert.ok(bad.errors.some((e) => /unknown method stage/.test(e)));
    assert.ok(bad.errors.some((e) => /roles\[0\]\.id must match/.test(e)));
    assert.ok(bad.errors.some((e) => /documents\[0\]\.stage references unknown method stage: nowhere/.test(e)));

    const notObj = validateDevModeManifest({ ...base, method: "bdd" }, { expectedId: "bdd-mode", modeDir: tmp, repoRoot: tmp });
    assert.equal(notObj.ok, false);
    assert.ok(notObj.errors.includes("method must be an object when provided"));

    const modeDir = path.join(tmp, "modes", "bdd-mode");
    fs.mkdirSync(modeDir, { recursive: true });
    const write = (manifest) => fs.writeFileSync(path.join(modeDir, "mode.json"), JSON.stringify(manifest, null, 2));
    write(base);
    const first = loadDevModeSnapshot("bdd-mode", { repoRoot: tmp });
    assert.equal(first.method.id, "bdd");
    write({ ...base, method: { ...method, stages: [...method.stages, { id: "review", title: "Review", intent: "审查变更" }] } });
    const second = loadDevModeSnapshot("bdd-mode", { repoRoot: tmp });
    assert.deepEqual(second.method.stages.map((s) => s.id), ["discover", "specify", "land", "review"]);
    assert.notEqual(second.digest, first.digest, "method changes must change the mode snapshot digest");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("modeSnapshot pins document declarations and changes digest when they change", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "facet-dev-mode-doc-snapshot-"));
  try {
    const modeDir = path.join(repo, "modes", "doc-mode");
    fs.mkdirSync(modeDir, { recursive: true });
    const base = {
      schema: DEV_MODE_SCHEMA,
      id: "doc-mode",
      name: "Doc Mode",
      version: "1",
      planning: { sources: ["blueprints"], capacity: 18, limit: 18 },
    };
    const write = (manifest) => fs.writeFileSync(path.join(modeDir, "mode.json"), JSON.stringify(manifest, null, 2));

    write(base);
    const withoutDocs = loadDevModeSnapshot("doc-mode", { repoRoot: repo });
    assert.deepEqual(withoutDocs.documents, []);

    const pinned = {
      id: "change-summary",
      title: "变更摘要",
      stage: "land",
      required: true,
      template: {
        id: "doc-change-summary",
        version: "1.0.0",
        digest: "sha256:95e0fec7433b391bb86f76ae330ecdbb23b91725dfa56634fc3db7f5049bb5e7",
      },
    };
    write({ ...base, documents: [pinned] });
    const withDocs = loadDevModeSnapshot("doc-mode", { repoRoot: repo });
    assert.equal(withDocs.documents.length, 1);
    assert.equal(withDocs.documents[0].template.version, "1.0.0");
    assert.notEqual(withDocs.digest, withoutDocs.digest);

    write({ ...base, documents: [{ ...pinned, template: { ...pinned.template, version: "1.0.1" } }] });
    const upgraded = loadDevModeSnapshot("doc-mode", { repoRoot: repo });
    assert.equal(upgraded.documents[0].template.version, "1.0.1");
    assert.notEqual(upgraded.digest, withDocs.digest);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("fast-sprint mode organizes stories into a sprint, injects materials, and keeps mode execution defaults", async () => {
  const repo = makeRepoWithMode();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-dev-mode-store-"));
  try {
    let r = await runSprintCli(["plan", "--repo", repo, "--limit", "4", "--id", "mode-sprint", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.mode, "fast-sprint");
    assert.equal(r.out.modePlugin.name, "快捷开发模式");
    assert.equal(r.out.modePlugin.materials.length, 2);
    assert.equal(r.out.modePlugin.documents.length, 2);
    assert.equal(r.out.modePlugin.documents[0].template.id, "doc-change-summary");
    assert.equal(r.out.modePlugin.documents[1].when, "architecture_changed");
    assert.equal(r.out.modePlugin.method.id, "scrum");
    assert.equal(r.out.modePlugin.method.stages.length, 4);
    assert.equal(r.out.modePlugin.method.gates.length, 4);
    assert.equal(r.out.stats.total, 4);
    assert.equal(r.out.scan.changeGaps, 1, "fast-sprint sources include active changes without --include-changes");
    assert.equal(r.out.scan.storyGaps, 3);
    assert.deepEqual(r.out.storyGroups.map((g) => g.key).sort(), ["alpha", "beta", "change-x"]);
    assert.ok(r.out.packets.every((p) => p.group));

    r = await runSprintCli(["show", "--id", "mode-sprint", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.mode, "fast-sprint");
    assert.equal(r.out.modePlugin.materials[0].id, "delivery-contract");
    assert.equal(r.out.modePlugin.documents.length, 2);
    assert.equal(r.out.modePlugin.documents[1].template.id, "doc-architecture-spec");
    assert.equal(r.out.modePlugin.method.name, "Scrum（敏捷交付）");
    assert.equal(r.out.packets.length, 4);
    assert.equal(r.out.packets[0].materials.length, 2);
    assert.equal(r.out.packets[0].materials[0].title, "敏捷交付契约");
    assert.equal(r.out.packets[0].documents.length, 2);
    assert.equal(r.out.packets[0].documents[0].template.id, "doc-change-summary");

    r = await runSprintCli(["run", "--id", "mode-sprint", "--dir", store, "--dry-run"]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.mode, "fast-sprint");
    assert.equal(r.out.autoIntegrate, true, "mode execution default applies");
    assert.equal(r.out.autoLand, false, "packets never auto-land; release requires an explicit approval action");

    const prompts = [];
    r = await runSprintCli([
      "run", "--id", "mode-sprint", "--dir", store, "--capacity", "2", "--timeout-ms", "5000",
      "--no-auto-integrate", "--no-auto-land",
    ], {
      runChatTurn: async ({ packet, prompt }) => {
        prompts.push({ id: packet.id, prompt });
        fs.writeFileSync(path.join(packet.worktree, `${packet.id}.txt`), `work for ${packet.id}\n`);
        fillPacketDocuments(packet);
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nimplemented " + packet.id, sessionId: "sid-" + packet.id } };
      },
      sleep: async () => {},
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.ran, 4, JSON.stringify(r));
    assert.equal(r.out.stats.byStatus.awaiting_integration, 4, JSON.stringify(r.out));
    assert.equal(prompts.length, 4);
    for (const { prompt } of prompts) {
      assert.match(prompt, /开发模式：快捷开发模式（fast-sprint v1\.\d+\.\d+）/);
      assert.match(prompt, /开发方法：Scrum（敏捷交付）（scrum）/);
      assert.match(prompt, /方法阶段：/);
      assert.match(prompt, /1\. plan · Sprint 规划/);
      assert.match(prompt, /阶段方法：Scrum 迭代规划/);
      assert.match(prompt, /实践要点：按故事分组排出可交付批次；控制批次容量与在制/);
      assert.match(prompt, /4\. land · 集成交付/);
      assert.match(prompt, /阶段方法：DevOps 集成交付/);
      assert.match(prompt, /方法门禁：/);
      assert.match(prompt, /acceptance · 验收场景通过（stage=verify, type=auto, check=result-done）/);
      assert.match(prompt, /文档交付物（固定 object-template 模板/);
      assert.match(prompt, /change-summary · 变更摘要/);
      assert.match(prompt, /template=doc-change-summary@1\.0\.0/);
      assert.match(prompt, /# 敏捷交付契约（Fast Sprint）/);
      assert.match(prompt, /# Story → Sprint 执行指南/);
      assert.match(prompt, /只在当前工作树内工作/);
      assert.match(prompt, /SPRINT_RESULT/);
    }

    // Default mode (no --mode) uses fast-sprint when the repo ships modes/.
    const defaultStore = fs.mkdtempSync(path.join(os.tmpdir(), "facet-dev-mode-default-"));
    try {
      r = await runSprintCli(["plan", "--repo", repo, "--limit", "1", "--id", "default-mode", "--dir", defaultStore]);
      assert.equal(r.code, 0, JSON.stringify(r));
      assert.equal(r.out.mode, "fast-sprint");
    } finally {
      fs.rmSync(defaultStore, { recursive: true, force: true });
    }

    // --mode none explicitly preserves the legacy no-mode behavior.
    const legacyStore = fs.mkdtempSync(path.join(os.tmpdir(), "facet-dev-mode-legacy-"));
    try {
      r = await runSprintCli(["plan", "--repo", repo, "--mode", "none", "--limit", "1", "--id", "legacy-mode", "--dir", legacyStore]);
      assert.equal(r.code, 0, JSON.stringify(r));
      assert.equal(r.out.mode, null);
      assert.equal(r.out.storyGroups.length, 1);
    } finally {
      fs.rmSync(legacyStore, { recursive: true, force: true });
    }

    r = await runSprintCli(["plan", "--repo", repo, "--mode", "no-such-mode", "--limit", "1", "--dir", store]);
    assert.equal(r.code, 1);
    assert.equal(r.err.error.code, "DEV_MODE_NOT_FOUND");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet mode use validates and writes the active dev mode; list/show expose it", async () => {
  const repo = makeRepoWithMode();
  const activeDir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-dev-mode-active-"));
  const activeFile = path.join(activeDir, "dev-mode");
  try {
    let r = await runModeCli(["list", "--repo", repo, "--file", activeFile]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.active, null);
    assert.equal(r.out.activeFile, activeFile);

    r = await runModeCli(["use", "fast-sprint", "--repo", repo, "--file", activeFile]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.active, "fast-sprint");
    assert.equal(r.out.mode.id, "fast-sprint");
    assert.equal(fs.readFileSync(activeFile, "utf8").trim(), "fast-sprint");

    r = await runModeCli(["list", "--repo", repo, "--file", activeFile]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.active, "fast-sprint");

    r = await runModeCli(["show", "--id", "fast-sprint", "--repo", repo, "--file", activeFile]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.active, "fast-sprint");

    r = await runModeCli(["use", "no-such-mode", "--repo", repo, "--file", activeFile]);
    assert.equal(r.code, 1);
    assert.equal(r.err.error.code, "DEV_MODE_NOT_FOUND");
    assert.equal(fs.readFileSync(activeFile, "utf8").trim(), "fast-sprint", "invalid use must not overwrite active mode");

    r = await runModeCli(["use", "none", "--repo", repo, "--file", activeFile]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.active, "none");
    assert.equal(fs.readFileSync(activeFile, "utf8").trim(), "none");

    r = await runModeCli(["use", "auto", "--repo", repo, "--file", activeFile]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.active, "auto");
    assert.equal(r.out.selector, "auto");
    assert.equal(fs.readFileSync(activeFile, "utf8").trim(), "auto");
    r = await runModeCli(["use", "recommend", "--repo", repo, "--file", activeFile]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.active, "auto", "recommend alias normalizes to auto selector");
    r = await runModeCli(["list", "--repo", repo, "--file", activeFile]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.active, "auto");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(activeDir, { recursive: true, force: true });
  }
});
test("builtin modes declare abilities and validate reports missing abilities as warnings unless strict", async () => {
  const builtin = await runModeCli(["validate", "--repo", REPO_ROOT, "--strict-abilities"]);
  assert.equal(builtin.code, 0, JSON.stringify(builtin));
  assert.equal(builtin.out.ok, true);
  assert.equal(builtin.out.abilityWarnings, 0);
  assert.ok(builtin.out.results.every((r) => r.abilities && r.abilities.packs.length > 0), "every builtin mode must declare ability packs");
  const discovery = builtin.out.results.find((r) => r.id === "discovery");
  assert.ok(discovery.abilities.skills.includes("fd-source-discovery"));
  assert.equal(discovery.warnings, undefined);

  const repo = makeRepoWithMode();
  try {
    const loose = await runModeCli(["validate", "--repo", repo]);
    assert.equal(loose.code, 0, JSON.stringify(loose));
    assert.ok(loose.out.abilityWarnings >= 1);
    assert.ok(loose.out.results[0].warnings.some((w) => w.includes("missing ability packs")));
    const strict = await runModeCli(["validate", "--repo", repo, "--strict-abilities"]);
    assert.equal(strict.code, 1, JSON.stringify(strict));
    assert.equal(strict.out.ok, false);
    assert.equal(strict.out.strictAbilities, true);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("facet mode recommend exposes ranked choices for AI/customer selection", async () => {
  const r = await runModeCli(["recommend", "--goal", "做领域建模、限界上下文和聚合设计", "--repo", REPO_ROOT]);
  assert.equal(r.code, 0, JSON.stringify(r));
  assert.equal(r.out.ok, true);
  assert.equal(r.out.recommended.id, "ddd");
  assert.equal(r.out.candidates.length >= 6, true);
  assert.match(r.out.recommended.reason, /领域/);
});

test("facet mode explain/compare and catalog expose stage contracts and readiness", async () => {
  const ids = ["fast-sprint", "tdd", "bdd", "ddd", "discovery", "spec-driven", "hybrid", "solution-design"];
  const listed = listDevModes({ repoRoot: REPO_ROOT });
  for (const id of ids) assert.ok(listed.modes.some((mode) => mode.id === id), `missing builtin ${id}`);
  for (const id of ids) {
    const r = await runModeCli(["explain", id, "--strict", "--repo", REPO_ROOT]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.ok, true);
    assert.equal(r.out.schema, "tide-development-mode-explain/1");
    assert.equal(r.out.readiness.ok, true, `${id}: ${JSON.stringify(r.out.readiness)}`);
    assert.ok(r.out.stages.length >= 1);
    for (const stage of r.out.stages) {
      assert.ok(stage.materials.length >= 1, `${id}/${stage.id} has no playbook material`);
      assert.ok(Array.isArray(stage.documents));
      assert.ok(Array.isArray(stage.gates));
    }
    assert.ok(r.out.readiness.checks.some((check) => check.id === "document-gates" && check.ok));
    assert.ok(r.out.readiness.checks.some((check) => check.id === "verify-command" && check.ok));
  }
  const cmp = await runModeCli(["compare", "--strict", "--repo", REPO_ROOT]);
  assert.equal(cmp.code, 0, JSON.stringify(cmp));
  assert.ok(cmp.out.count >= 8);
  assert.equal(cmp.out.allReady, true);
  const tdd = cmp.out.modes.find((mode) => mode.id === "tdd");
  assert.deepEqual(tdd.stageFlow, ["red", "green", "refactor", "verify", "land"]);
  assert.equal(tdd.stageCount, 5);
  const fast = cmp.out.modes.find((mode) => mode.id === "fast-sprint");
  assert.equal(fast.sprintBatch, true);
  const bdd = cmp.out.modes.find((mode) => mode.id === "bdd");
  assert.equal(bdd.judgeGateCount, 1);
  assert.equal(bdd.autoJudgeGateCount, 1);
  assert.equal(bdd.judgeGates[0].id, "scenario-review");
  assert.equal(cmp.out.schema, "tide-development-mode-compare/1");
  const specifyStage = bdd.stageDocuments.find((stage) => stage.stage === "specify");
  assert.ok(specifyStage && specifyStage.documents.some((doc) => doc.id === "feature-spec" && doc.scope === "packet" && doc.required && doc.template?.id));
  const hybrid = cmp.out.modes.find((mode) => mode.id === "hybrid");
  assert.ok(hybrid.stageDocuments.some((stage) => stage.stage === "discover" && stage.documents.some((doc) => doc.id === "discovery-brief")));
  const solution = cmp.out.modes.find((mode) => mode.id === "solution-design");
  const reviewStage = solution.stageDocuments.find((stage) => stage.stage === "review");
  assert.ok(reviewStage && reviewStage.documents.some((doc) => doc.id === "capability-solution" && doc.scope === "domain"));
  assert.equal(fast.stageDocuments.every((stage) => Array.isArray(stage.documents)), true);
  assert.ok(fast.stageDocuments.some((stage) => stage.stage === "land" && stage.documents.some((doc) => doc.id === "change-summary")));

  const bddSummary = summarizeDevMode(loadDevModeSnapshot("bdd", { repoRoot: REPO_ROOT }));
  const brokenMaterials = explainDevMode({ ...bddSummary, materials: [] });
  assert.equal(brokenMaterials.readiness.ok, false);
  assert.ok(brokenMaterials.readiness.failedChecks.includes("stage-materials"));
  const brokenJudge = explainDevMode({
    ...bddSummary,
    method: {
      ...bddSummary.method,
      gates: bddSummary.method.gates.map((gate) => gate.type === "judge" ? { ...gate, judge: { harness: "doubao" } } : gate),
    },
  });
  assert.equal(brokenJudge.readiness.ok, false);
  assert.ok(brokenJudge.readiness.failedChecks.includes("judge-config"));
  assert.equal(compareDevModeExplanations([brokenJudge]).allReady, false);

  const payload = buildModesPayload({ repoRoot: REPO_ROOT });
  assert.equal(payload.readiness.ok, true);
  assert.ok(payload.readiness.total >= 8);
  assert.equal(payload.modes.filter((mode) => ids.includes(mode.id)).every((mode) => mode.readiness?.ok && Array.isArray(mode.explain?.stages)), true);
});

test("mode stats aggregates gate judge outcomes and recommend surfaces them", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-mode-cli-judge-"));
  try {
    fs.writeFileSync(
      path.join(dir, "sprint-bdd.json"),
      JSON.stringify({
        sprintId: "sprint-bdd",
        mode: "bdd",
        packets: [
          {
            status: "integrated",
            attempts: 1,
            gateJudgeRuns: [
              { gateId: "scenario-review", ok: true, approved: true },
              { gateId: "scenario-review", ok: true, approved: false },
              { gateId: "scenario-review", ok: false },
            ],
          },
          {
            status: "integrated",
            attempts: 1,
            gateJudgeRuns: [{ gateId: "scenario-review", ok: true, approved: true }],
          },
        ],
      }),
    );
    const stats = await runModeCli(["stats", "--sprint-dir", dir]);
    assert.equal(stats.code, 0, JSON.stringify(stats));
    const bdd = stats.out.modes.bdd;
    assert.equal(bdd.judge.runs, 4);
    assert.equal(bdd.judge.approved, 2);
    assert.equal(bdd.judge.rejected, 1);
    assert.equal(bdd.judge.errors, 1);
    assert.equal(bdd.judge.approvalRate, 0.6667);
    assert.equal(bdd.judge.errorRate, 0.25);
    assert.equal(bdd.judge.byGate["scenario-review"].runs, 4);
    const rec = await runModeCli([
      "recommend",
      "--goal",
      "行为场景验收",
      "--repo",
      REPO_ROOT,
      "--sprint-dir",
      dir,
    ]);
    assert.equal(rec.code, 0, JSON.stringify(rec));
    const candidate = rec.out.candidates.find((item) => item.id === "bdd");
    assert.equal(candidate.history.judge.runs, 4);
    assert.match(candidate.reason, /自动评审通过 2\/3（67%）/);
    assert.match(candidate.reason, /驳回 1/);
    assert.match(candidate.reason, /异常 1/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("sprint run blocks a DONE packet with missing required document and passes integration gate after landing", async () => {
  const repo = makeRepoWithMode();
  const missingStore = fs.mkdtempSync(path.join(os.tmpdir(), "facet-dev-mode-gate-missing-"));
  const passStore = fs.mkdtempSync(path.join(os.tmpdir(), "facet-dev-mode-gate-pass-"));
  try {
    let r = await runSprintCli(["plan", "--repo", repo, "--limit", "1", "--id", "gate-missing", "--dir", missingStore]);
    assert.equal(r.code, 0, JSON.stringify(r));
    const planned = await runSprintCli(["show", "--id", "gate-missing", "--dir", missingStore]);
    assert.equal(planned.code, 0, JSON.stringify(planned));
    assert.equal(planned.out.packets[0].documents[0].path, "docs/tide/sprints/gate-missing/pkt-001-change-summary");
    assert.equal(planned.out.packets[0].documents[0].format, "object");
    assert.equal(planned.out.packets[0].gateResults.length, 4);
    assert.equal(planned.out.packets[0].memoryBinding.keyBy, "change");
    r = await runSprintCli([
      "run", "--id", "gate-missing", "--dir", missingStore, "--capacity", "1", "--timeout-ms", "5000",
      "--no-auto-integrate", "--no-auto-land",
    ], {
      runChatTurn: async ({ packet }) => {
        fs.writeFileSync(path.join(packet.worktree, `${packet.id}.txt`), "work without required doc\n");
        // Simulate a session that started the required doc but left it as an
        // incomplete draft: the runner must not overwrite authored content.
        const doc = packet.documents.find((d) => d.id === "change-summary");
        const instFile = path.join(packet.worktree, doc.path, "instance.json");
        const inst = JSON.parse(fs.readFileSync(instFile, "utf8"));
        inst.blocks = { ...inst.blocks, summary: "半成品" };
        fs.writeFileSync(instFile, JSON.stringify(inst, null, 2) + "\n");
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nimplemented without complete docs", sessionId: "sid-missing" } };
      },
      sleep: async () => {},
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.ran, 1, JSON.stringify(r.out));
    assert.equal(r.out.stats.byStatus.verify_failed, 1, JSON.stringify(r.out));
    const missing = await runSprintCli(["show", "--id", "gate-missing", "--dir", missingStore]);
    const missPkt = missing.out.packets[0];
    assert.equal(missPkt.status, "verify_failed");
    assert.match(missPkt.lastError, /method gate failed/);
    assert.equal(missPkt.gateResults.find((g) => g.id === "delivery-docs").status, "failed");
    assert.equal(missPkt.gateResults.find((g) => g.id === "delivery-docs").blocking, true);
    assert.equal(missPkt.documentResults.find((d) => d.id === "change-summary").status, "invalid");
    assert.equal(missPkt.documentResults.find((d) => d.id === "change-summary").object.status, "draft");
    assert.equal(missPkt.gateResults.filter((g) => g.required && g.status === "failed").length, 1);

    r = await runSprintCli(["plan", "--repo", repo, "--limit", "1", "--id", "gate-pass", "--dir", passStore]);
    assert.equal(r.code, 0, JSON.stringify(r));
    r = await runSprintCli([
      "run", "--id", "gate-pass", "--dir", passStore, "--capacity", "1", "--timeout-ms", "5000", "--no-auto-land",
    ], {
      runChatTurn: async ({ packet }) => {
        fs.writeFileSync(path.join(packet.worktree, `${packet.id}.txt`), "work with required doc\n");
        fillPacketDocuments(packet);
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nimplemented with docs", sessionId: "sid-pass" } };
      },
      sleep: async () => {},
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.ran, 1, JSON.stringify(r.out));
    assert.equal(r.out.stats.byStatus.integrated, 1, JSON.stringify(r.out));
    const passed = await runSprintCli(["show", "--id", "gate-pass", "--dir", passStore]);
    const passPkt = passed.out.packets[0];
    assert.equal(passPkt.status, "integrated");
    assert.equal(passPkt.gateResults.find((g) => g.id === "delivery-docs").status, "passed");
    assert.equal(passPkt.gateResults.find((g) => g.id === "integration").status, "passed");
    assert.equal(passPkt.documentResults.find((d) => d.id === "change-summary").status, "present");
    assert.equal(passPkt.documentResults.find((d) => d.id === "change-summary").object.status, "review");
    assert.equal(passPkt.documentResults.find((d) => d.id === "change-summary").object.template.id, "doc-change-summary");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(missingStore, { recursive: true, force: true });
    fs.rmSync(passStore, { recursive: true, force: true });
  }
});

test("runner auto-drafts an untouched change-summary object from real commit facts", async () => {
  const repo = makeRepoWithMode();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-dev-mode-autofill-"));
  try {
    let r = await runSprintCli(["plan", "--repo", repo, "--limit", "1", "--id", "auto-fill", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    r = await runSprintCli([
      "run", "--id", "auto-fill", "--dir", store, "--capacity", "1", "--timeout-ms", "5000",
      "--no-auto-integrate", "--no-auto-land",
    ], {
      runChatTurn: async ({ packet }) => {
        fs.mkdirSync(path.join(packet.worktree, "src"), { recursive: true });
        fs.writeFileSync(path.join(packet.worktree, "src", "feature.js"), "export const answer = 42;\n");
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\n实现 feature 并通过会话自检", sessionId: "sid-auto" } };
      },
      sleep: async () => {},
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    const shown = await runSprintCli(["show", "--id", "auto-fill", "--dir", store]);
    assert.equal(shown.code, 0, JSON.stringify(shown));
    const pkt = shown.out.packets[0];
    assert.equal(pkt.status, "awaiting_integration", JSON.stringify(pkt));
    assert.equal(pkt.gateResults.find((g) => g.id === "delivery-docs").status, "passed");
    assert.equal(pkt.documentAutofill.filled.length, 1);
    assert.equal(pkt.documentAutofill.filled[0].id, "change-summary");
    const doc = pkt.documents.find((d) => d.id === "change-summary");
    const instFile = path.join(pkt.worktree, doc.path, "instance.json");
    const inst = JSON.parse(fs.readFileSync(instFile, "utf8"));
    assert.equal(inst.status, "review");
    assert.match(inst.blocks.summary, /src\/feature\.js|src/);
    assert.equal(inst.blocks.changes.some((c) => c.description.includes("feature.js")), true, JSON.stringify(inst.blocks.changes));
    assert.equal(inst.blocks.verification.length, 1);
    assert.equal(inst.blocks.verification[0].status, "pending");
    assert.match(inst.blocks.verification[0].result, /未额外执行测试命令/);
    assert.equal(git(pkt.worktree, ["status", "--porcelain"]), "", "auto-drafted instance must be committed with the packet");
    assert.equal(git(pkt.worktree, ["show", "--name-only", "--format=", "HEAD"]).includes("instance.json"), true);
    const docResult = pkt.documentResults.find((d) => d.id === "change-summary");
    assert.equal(docResult.status, "present");
    assert.equal(docResult.object.status, "review");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("runner records the real verify-command receipt in an auto-drafted change-summary", async () => {
  const repo = makeRepoWithMode();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-dev-mode-autofill-verify-"));
  try {
    let r = await runSprintCli(["plan", "--repo", repo, "--limit", "1", "--id", "auto-verify", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    const verifyCmd = "node -e \"console.log('verify-ok');\"";
    r = await runSprintCli([
      "run", "--id", "auto-verify", "--dir", store, "--capacity", "1", "--timeout-ms", "5000",
      "--verify-command", verifyCmd, "--packet-verify-command", verifyCmd, "--no-auto-integrate", "--no-auto-land",
    ], {
      runChatTurn: async ({ packet }) => {
        fs.writeFileSync(path.join(packet.worktree, `${packet.id}.txt`), "verified work\n");
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\n实现并自检", sessionId: "sid-verify" } };
      },
      sleep: async () => {},
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    const shown = await runSprintCli(["show", "--id", "auto-verify", "--dir", store]);
    const pkt = shown.out.packets[0];
    assert.equal(pkt.status, "awaiting_integration", JSON.stringify(pkt));
    assert.equal(pkt.documentAutofill.verification.status, "passed");
    const doc = pkt.documents.find((d) => d.id === "change-summary");
    const inst = JSON.parse(fs.readFileSync(path.join(pkt.worktree, doc.path, "instance.json"), "utf8"));
    assert.equal(inst.blocks.verification.length, 1);
    assert.equal(inst.blocks.verification[0].status, "passed");
    assert.equal(inst.blocks.verification[0].command, verifyCmd);
    assert.match(inst.blocks.verification[0].result, /exit 0/);
    assert.match(inst.blocks.verification[0].result, /verify-ok/);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("manual/judge gates block integration until approved and freeze after integration", async () => {
  const repo = makeRepoWithMode();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-dev-mode-approve-"));
  try {
    const modePath = path.join(repo, "modes", "fast-sprint", "mode.json");
    const manifest = JSON.parse(fs.readFileSync(modePath, "utf8"));
    manifest.method.gates.push({
      id: "release-review",
      stage: "land",
      title: "发布评审",
      type: "judge",
      required: true,
      description: "人工确认实现与证据后方可集成。",
    });
    fs.writeFileSync(modePath, JSON.stringify(manifest, null, 2) + "\n");
    git(repo, ["add", "."]);
    git(repo, ["commit", "-qm", "add judge gate"]);

    let r = await runSprintCli(["plan", "--repo", repo, "--limit", "1", "--id", "approve-flow", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));

    r = await runSprintCli([
      "run", "--id", "approve-flow", "--dir", store, "--capacity", "1", "--timeout-ms", "5000",
      "--no-auto-integrate", "--no-auto-land",
    ], {
      runChatTurn: async ({ packet }) => {
        fs.writeFileSync(path.join(packet.worktree, `${packet.id}.txt`), "work awaiting judge approval\n");
        fillPacketDocuments(packet);
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nimplemented", sessionId: "sid-review" } };
      },
      sleep: async () => {},
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.stats.byStatus.verify_failed, 1, JSON.stringify(r.out));

    let shown = await runSprintCli(["show", "--id", "approve-flow", "--dir", store]);
    let pkt = shown.out.packets[0];
    assert.equal(pkt.status, "verify_failed");
    assert.equal(pkt.gateResults.find((g) => g.id === "release-review").status, "pending");
    assert.equal(pkt.gateResults.find((g) => g.id === "release-review").blocking, true);

    // Manual integrate must not merge a packet blocked by a non-integration gate.
    r = await runSprintCli(["integrate", "--id", "approve-flow", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.integrated, 0, JSON.stringify(r.out));
    shown = await runSprintCli(["show", "--id", "approve-flow", "--dir", store]);
    assert.equal(shown.out.packets[0].status, "verify_failed");

    r = await runSprintCli([
      "approve", "--id", "approve-flow", "--packet", "pkt-001", "--gate", "release-review",
      "--by", "alice", "--note", "实现与证据已复核", "--dir", store,
    ]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.approved, true);
    assert.equal(r.out.statusChanged, true);
    assert.equal(r.out.packetStatus, "awaiting_integration");
    shown = await runSprintCli(["show", "--id", "approve-flow", "--dir", store]);
    pkt = shown.out.packets[0];
    assert.equal(pkt.status, "awaiting_integration");
    assert.equal(pkt.gateResults.find((g) => g.id === "release-review").status, "passed");
    assert.equal(pkt.gateResults.find((g) => g.id === "release-review").blocking, false);
    assert.match(pkt.gateResults.find((g) => g.id === "release-review").detail, /alice.*实现与证据已复核/);
    assert.equal(pkt.gateApprovals["release-review"].by, "alice");
    assert.equal(pkt.gateApprovalLog.length, 1);

    // Revoking a required approval moves the packet back to verify_failed.
    r = await runSprintCli([
      "approve", "--id", "approve-flow", "--packet", "pkt-001", "--gate", "release-review",
      "--revoke", "--by", "bob", "--note", "补充证据后再集成", "--dir", store,
    ]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.approved, false);
    assert.equal(r.out.statusChanged, true);
    assert.equal(r.out.packetStatus, "verify_failed");
    shown = await runSprintCli(["show", "--id", "approve-flow", "--dir", store]);
    pkt = shown.out.packets[0];
    assert.equal(pkt.status, "verify_failed");
    assert.equal(pkt.gateApprovals["release-review"].by, "bob");
    assert.equal(pkt.gateApprovalLog.length, 2);

    // Re-approve, then integrate for real.
    r = await runSprintCli([
      "approve", "--id", "approve-flow", "--packet", "pkt-001", "--gate", "release-review",
      "--by", "alice", "--dir", store,
    ]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.packetStatus, "awaiting_integration");
    r = await runSprintCli(["integrate", "--id", "approve-flow", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.integrated, 1, JSON.stringify(r.out));
    shown = await runSprintCli(["show", "--id", "approve-flow", "--dir", store]);
    pkt = shown.out.packets[0];
    assert.equal(pkt.status, "integrated");
    assert.equal(pkt.gateResults.find((g) => g.id === "integration").status, "passed");

    // Integrated packet approvals are frozen.
    r = await runSprintCli([
      "approve", "--id", "approve-flow", "--packet", "pkt-001", "--gate", "release-review",
      "--revoke", "--by", "bob", "--dir", store,
    ]);
    assert.equal(r.code, 1, JSON.stringify(r));
    assert.equal(r.err?.error?.code, "PACKET_ALREADY_INTEGRATED");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet mode stats and recommend expose sprint history evidence and can opt out", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-mode-cli-history-"));
  try {
    fs.writeFileSync(
      path.join(dir, "sprint-a.json"),
      JSON.stringify({
        sprintId: "sprint-a",
        mode: "fast-sprint",
        packets: [
          { status: "integrated", attempts: 1 },
          { status: "integrated", attempts: 1 },
          { status: "integrated", attempts: 1 },
          { status: "verify_failed", attempts: 2 },
        ],
      }),
    );
    const stats = await runModeCli(["stats", "--sprint-dir", dir]);
    assert.equal(stats.code, 0, JSON.stringify(stats));
    assert.equal(stats.out.ok, true);
    assert.equal(stats.out.totalSprints, 1);
    const fast = stats.out.modes["fast-sprint"];
    assert.equal(fast.completionRate, 0.75);
    assert.equal(fast.retryRate, 0.25);

    const scored = await runModeCli([
      "recommend",
      "--goal",
      "实现一个小功能，快速交付",
      "--repo",
      REPO_ROOT,
      "--sprint-dir",
      dir,
    ]);
    assert.equal(scored.code, 0, JSON.stringify(scored));
    assert.equal(scored.out.historySummary.totalSprints, 1);
    const fastCandidate = scored.out.candidates.find((c) => c.id === "fast-sprint");
    assert.equal(fastCandidate.history.completionRate, 0.75);
    assert.equal(fastCandidate.historyScore, 1, "round((0.75 - 0.5) * 4) = 1");
    assert.match(fastCandidate.reason, /历史完成率 75%（3\/4 包）/);

    const plain = await runModeCli([
      "recommend",
      "--goal",
      "实现一个小功能，快速交付",
      "--repo",
      REPO_ROOT,
      "--no-history",
    ]);
    assert.equal(plain.code, 0, JSON.stringify(plain));
    assert.equal(plain.out.historySummary, undefined);
    assert.equal(plain.out.candidates.find((c) => c.id === "fast-sprint").historyScore, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("serial stage execution pauses at stage gates, preserves worktree, and resumes the next stage after approval", async () => {
  const repo = makeRepoWithMode();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-dev-mode-serial-"));
  try {
    const modePath = path.join(repo, "modes", "fast-sprint", "mode.json");
    const manifest = JSON.parse(fs.readFileSync(modePath, "utf8"));
    const template = manifest.documents[0].template;
    manifest.method.stageExecution = "serial";
    manifest.method.stages = [
      {
        id: "discover",
        title: "探索阶段",
        intent: "先写出探索结论与证据。",
        exitCriteria: ["探索文档完成"],
        method: "Discovery 探索",
        practices: ["先收集证据"],
        role: "worker",
      },
      {
        id: "land",
        title: "收尾阶段",
        intent: "补齐变更摘要并完成交付。",
        exitCriteria: ["变更摘要完成"],
        method: "DevOps 集成交付",
        practices: ["保留可追溯摘要"],
        role: "integrator",
      },
    ];
    manifest.documents = [
      {
        id: "discover-doc",
        title: "探索文档",
        stage: "discover",
        required: true,
        path: "docs/tide/sprints/{sprintId}/{packetId}-discover",
        format: "object",
        template,
      },
      {
        id: "summary-doc",
        title: "总结文档",
        stage: "land",
        required: true,
        path: "docs/tide/sprints/{sprintId}/{packetId}-summary",
        format: "object",
        template,
      },
    ];
    manifest.method.bindings = {
      ...(manifest.method.bindings ?? {}),
      a2a: {
        ...(manifest.method.bindings?.a2a ?? {}),
        channel: "tide.sprint",
        notifyOn: ["verify_failed"],
        roleEndpoints: { worker: "http://role-worker.local:18080" },
        ownerEndpoints: { "alice@example.com": "http://owner-alice.local:18081" },
      },
    };
    manifest.method.gates = [
      {
        id: "discover-docs",
        stage: "discover",
        title: "探索文档完成",
        type: "auto",
        required: true,
        check: "documents-stage",
      },
      {
        id: "discover-review",
        stage: "discover",
        title: "探索评审",
        type: "judge",
        required: true,
        description: "阶段人工/评审门禁",
      },
      {
        id: "land-docs",
        stage: "land",
        title: "总结文档完成",
        type: "auto",
        required: true,
        check: "documents-stage",
      },
      {
        id: "integration",
        stage: "land",
        title: "集成验证",
        type: "auto",
        required: true,
        check: "integration-verify",
      },
    ];
    fs.writeFileSync(modePath, JSON.stringify(manifest, null, 2) + "\n");
    git(repo, ["add", "."]);
    git(repo, ["commit", "-qm", "add serial mode"]);

    let r = await runSprintCli(["plan", "--repo", repo, "--limit", "1", "--id", "serial-flow", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    const plannedPath = path.join(store, "serial-flow.json");
    const plannedRecord = JSON.parse(fs.readFileSync(plannedPath, "utf8"));
    plannedRecord.packets[0].ownership = {
      assignee: "alice@example.com",
      assignedBy: "lead",
      assignedAt: "2026-12-29T00:00:00.000Z",
      action: "claim",
    };
    fs.writeFileSync(plannedPath, JSON.stringify(plannedRecord, null, 2) + "\n");
    const prompts = [];
    const a2aBodies = [];
    const a2aUrls = [];
    r = await runSprintCli([
      "run", "--id", "serial-flow", "--dir", store, "--capacity", "1", "--timeout-ms", "5000",
      "--no-auto-integrate", "--no-auto-land",
    ], {
      env: { ...process.env, FACET_A2A_ENDPOINT: "http://127.0.0.1:18080" },
      fetch: async (url, init) => {
        a2aUrls.push(String(url));
        a2aBodies.push(JSON.parse(init.body));
        return { ok: true, status: 200, text: async () => JSON.stringify({ result: { parts: [{ kind: "text", text: "received" }] } }) };
      },
      runChatTurn: async ({ packet, prompt }) => {
        prompts.push({ stageIndex: packet.stageIndex, prompt });
        const doc = (packet.documents ?? []).find((d) => d.stage === (packet.stageIndex === 0 ? "discover" : "land"));
        completeChangeSummaryObject(packet.worktree, doc, packet.id);
        fs.writeFileSync(path.join(packet.worktree, `stage-${packet.stageIndex}.txt`), `stage ${packet.stageIndex}\n`);
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nstage done", sessionId: "sid-serial" } };
      },
      sleep: async () => {},
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.ran, 1, JSON.stringify(r.out));
    assert.equal(r.out.stats.byStatus.verify_failed, 1, JSON.stringify(r.out));
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0].stageIndex, 0);
    assert.match(prompts[0].prompt, /只执行阶段 discover/);
    assert.match(prompts[0].prompt, /探索文档/);
    assert.match(prompts[0].prompt, /当前阶段责任角色：worker · 工作包执行会话/);
    assert.doesNotMatch(prompts[0].prompt, /总结文档/);
    assert.equal(a2aBodies.length, 1, "verify_failed should emit one A2A notification");
    assert.equal(a2aUrls[0], "http://owner-alice.local:18081/");
    const a2aPayload = JSON.parse(a2aBodies[0].params.message.parts[0].text);
    assert.equal(a2aPayload.event, "verify_failed");
    assert.equal(a2aPayload.owner, "alice@example.com");
    assert.equal(a2aPayload.ownership.assignee, "alice@example.com");
    assert.equal(a2aPayload.stage, "discover");
    assert.equal(a2aPayload.stageRole, "worker");
    assert.equal(a2aPayload.stageRoleTitle, "工作包执行会话");
    assert.equal(a2aPayload.stageResponsibility.includes("独立 worktree"), true, JSON.stringify(a2aPayload));
    assert.equal(a2aPayload.blockingGates.includes("discover-review"), true, JSON.stringify(a2aPayload));

    let shown = await runSprintCli(["show", "--id", "serial-flow", "--dir", store]);
    let pkt = shown.out.packets[0];
    assert.equal(pkt.status, "verify_failed");
    assert.equal(pkt.stageIndex, 0);
    assert.equal(pkt.stageResults.length, 1);
    assert.equal(pkt.stageResults[0].stage, "discover");
    assert.equal(pkt.a2aNotification.routedBy, "owner");
    assert.equal(pkt.a2aNotification.owner, "alice@example.com");
    assert.equal(pkt.a2aNotification.roleId, "worker");
    assert.equal(pkt.a2aNotification.endpoint, "http://owner-alice.local:18081");
    assert.equal(pkt.stageResults[0].marker, "DONE");
    assert.equal(pkt.stageResults[0].status, "blocked");
    assert.equal(pkt.gateResults.find((g) => g.id === "discover-docs").status, "passed");
    assert.equal(pkt.gateResults.find((g) => g.id === "discover-review").status, "pending");
    assert.equal(pkt.gateResults.find((g) => g.id === "discover-review").blocking, true);
    const snapshotView = readSprintSnapshot({ dir: store, env: {}, id: "serial-flow" });
    const apiPacket = snapshotView.selected.packets.find((p) => p.id === "pkt-001");
    assert.equal(apiPacket.responsibility.stage, "discover");
    assert.equal(apiPacket.responsibility.stageStatus, "blocked");
    assert.equal(apiPacket.responsibility.role, "worker");
    assert.equal(apiPacket.responsibility.roleTitle, "工作包执行会话");
    const firstCommit = pkt.commitSha;
    assert.ok(firstCommit, "stage commit should be recorded");
    assert.match(apiPacket.stageProgress[0].summary, /stage done/);
    assert.equal(apiPacket.stageProgress[0].marker, "DONE");
    assert.equal(apiPacket.stageProgress[0].commitSha, firstCommit);
    assert.equal(apiPacket.stageProgress[0].gateBlocking.includes("discover-review"), true, JSON.stringify(apiPacket.stageProgress));
    assert.equal(fs.existsSync(path.join(pkt.worktree, "stage-0.txt")), true);

    // Intermediate staged packet keeps worktree across cleanup and is not integrated.
    r = await runSprintCli(["cleanup", "--id", "serial-flow", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.removed, 0, JSON.stringify(r.out));
    shown = await runSprintCli(["show", "--id", "serial-flow", "--dir", store]);
    pkt = shown.out.packets[0];
    assert.equal(fs.existsSync(pkt.worktree), true);
    assert.equal(fs.existsSync(path.join(pkt.worktree, "stage-0.txt")), true);
    r = await runSprintCli(["integrate", "--id", "serial-flow", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.integrated, 0, JSON.stringify(r.out));

    // Approving an intermediate gate queues the next stage (not awaiting_integration).
    r = await runSprintCli([
      "approve", "--id", "serial-flow", "--packet", "pkt-001", "--gate", "discover-review",
      "--by", "alice", "--note", "探索结论通过", "--dir", store,
    ]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.statusChanged, true);
    assert.equal(r.out.packetStatus, "queued");

    r = await runSprintCli([
      "run", "--id", "serial-flow", "--dir", store, "--capacity", "1", "--timeout-ms", "5000",
      "--no-auto-integrate", "--no-auto-land",
    ], {
      runChatTurn: async ({ packet, prompt }) => {
        prompts.push({ stageIndex: packet.stageIndex, prompt });
        assert.equal(packet.stageIndex, 1);
        const doc = (packet.documents ?? []).find((d) => d.stage === "land");
        completeChangeSummaryObject(packet.worktree, doc, packet.id);
        fs.writeFileSync(path.join(packet.worktree, "stage-1.txt"), "stage 1\n");
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nland done", sessionId: "sid-serial" } };
      },
      sleep: async () => {},
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.ran, 1, JSON.stringify(r.out));
    assert.equal(r.out.stats.byStatus.awaiting_integration, 1, JSON.stringify(r.out));
    assert.equal(prompts.length, 2);
    assert.equal(prompts[1].stageIndex, 1);
    assert.match(prompts[1].prompt, /只执行阶段 land/);
    assert.match(prompts[1].prompt, /总结文档/);
    assert.match(prompts[1].prompt, /已完成阶段交接/);
    assert.match(prompts[1].prompt, /discover · 探索阶段/);
    assert.match(prompts[1].prompt, new RegExp(firstCommit));
    assert.match(prompts[1].prompt, /discover-doc/);
    shown = await runSprintCli(["show", "--id", "serial-flow", "--dir", store]);
    pkt = shown.out.packets[0];
    assert.equal(pkt.status, "awaiting_integration");
    assert.equal(pkt.stageIndex, 2);
    assert.equal(pkt.stageResults.length, 2);
    assert.deepEqual(pkt.stageResults.map((s) => s.stage), ["discover", "land"]);
    assert.equal(pkt.stageResults.every((s) => s.status === "passed"), true, JSON.stringify(pkt.stageResults));
    assert.notEqual(pkt.commitSha, firstCommit);
    assert.equal(fs.existsSync(path.join(pkt.worktree, "stage-0.txt")), true);
    assert.equal(fs.existsSync(path.join(pkt.worktree, "stage-1.txt")), true);
    assert.equal(pkt.gateResults.find((g) => g.id === "land-docs").status, "passed");
    const landedCommit = pkt.commitSha;
    const packetWorktree = pkt.worktree;
    assert.ok(pkt.gateApprovals["discover-review"], "discover-review approval should exist before reopen");

    // Reopen is fail-closed on unknown stage or dirty worktree.
    r = await runSprintCli([
      "reopen", "--id", "serial-flow", "--packet", "pkt-001", "--stage", "missing-stage", "--dir", store,
    ]);
    assert.equal(r.code, 1);
    assert.equal(r.err.error.code, "STAGE_NOT_FOUND");
    fs.writeFileSync(path.join(packetWorktree, "dirty-note.txt"), "uncommitted\n");
    r = await runSprintCli([
      "reopen", "--id", "serial-flow", "--packet", "pkt-001", "--stage", "discover", "--dir", store,
    ]);
    assert.equal(r.code, 1);
    assert.equal(r.err.error.code, "WORKTREE_DIRTY");
    fs.rmSync(path.join(packetWorktree, "dirty-note.txt"));

    // Explicit reopen: rolls back worktree to before discover, keeps audit snapshot, resets approvals/gates and queues rework.
    r = await runSprintCli([
      "reopen", "--id", "serial-flow", "--packet", "pkt-001", "--stage", "discover",
      "--by", "alice", "--note", "发现探索假设不成立，需要重新探索", "--dir", store,
    ]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.ok, true);
    assert.equal(r.out.stageId, "discover");
    assert.equal(r.out.stageIndex, 0);
    assert.equal(r.out.previousCommit, landedCommit);
    assert.equal(r.out.restoredCommit, r.out.stageHistory[0].restoredCommit);
    assert.equal(r.out.packetStatus, "queued");
    assert.equal(git(packetWorktree, ["rev-parse", "HEAD"]), r.out.restoredCommit);
    assert.equal(git(packetWorktree, ["cat-file", "-t", r.out.backupRef]), "commit", "pre-reopen commit must be preserved under backup ref");
    assert.equal(fs.existsSync(path.join(packetWorktree, "stage-0.txt")), false);
    assert.equal(fs.existsSync(path.join(packetWorktree, "stage-1.txt")), false);
    shown = await runSprintCli(["show", "--id", "serial-flow", "--dir", store]);
    pkt = shown.out.packets[0];
    assert.equal(pkt.status, "queued");
    assert.equal(pkt.stageIndex, 0);
    assert.equal(pkt.stageResults.length, 0);
    assert.equal(pkt.stageHistory.length, 1);
    assert.equal(pkt.stageHistory[0].stageId, "discover");
    assert.equal(pkt.stageHistory[0].by, "alice");
    assert.match(pkt.stageHistory[0].note, /探索假设不成立/);
    assert.equal(pkt.stageHistory[0].stageResults.length, 2);
    assert.deepEqual(pkt.stageHistory[0].stageResults.map((x) => x.status), ["passed", "passed"]);
    assert.equal(pkt.gateApprovals["discover-review"], undefined);
    assert.equal(pkt.gateApprovalLog.some((e) => e.reason === "stage_reopen" && e.gateId === "discover-review"), true);
    assert.equal(pkt.gateResults.find((g) => g.id === "discover-docs").status, "pending");
    assert.equal(pkt.gateResults.find((g) => g.id === "land-docs").status, "pending");
    const apiReopened = readSprintSnapshot({ dir: store, env: {}, id: "serial-flow" });
    const reopenedApiPacket = apiReopened.selected.packets.find((p) => p.id === "pkt-001");
    assert.equal(reopenedApiPacket.stageHistory.length, 1);
    assert.equal(reopenedApiPacket.stageHistory[0].backupRef, r.out.backupRef);

    // Re-running after reopen executes discover again with explicit reopen context.
    r = await runSprintCli([
      "run", "--id", "serial-flow", "--dir", store, "--capacity", "1", "--timeout-ms", "5000",
      "--no-auto-integrate", "--no-auto-land",
    ], {
      runChatTurn: async ({ packet, prompt }) => {
        prompts.push({ stageIndex: packet.stageIndex, prompt });
        assert.equal(packet.stageIndex, 0);
        const doc = (packet.documents ?? []).find((d) => d.stage === "discover");
        completeChangeSummaryObject(packet.worktree, doc, packet.id);
        fs.writeFileSync(path.join(packet.worktree, "stage-0-v2.txt"), "stage 0 v2\n");
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nstage v2 done", sessionId: "sid-serial" } };
      },
      sleep: async () => {},
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(prompts.length, 3);
    assert.equal(prompts[2].stageIndex, 0);
    assert.match(prompts[2].prompt, /本阶段曾被阶段回退/);
    assert.match(prompts[2].prompt, /发现探索假设不成立，需要重新探索/);
    shown = await runSprintCli(["show", "--id", "serial-flow", "--dir", store]);
    pkt = shown.out.packets[0];
    assert.equal(pkt.status, "verify_failed");
    assert.equal(pkt.stageResults[0].status, "blocked");
    assert.match(pkt.stageResults[0].summary, /stage v2 done/);

    // Approve intermediate gate again and redo land stage, then integrate normally.
    r = await runSprintCli([
      "approve", "--id", "serial-flow", "--packet", "pkt-001", "--gate", "discover-review",
      "--by", "alice", "--note", "重新探索通过", "--dir", store,
    ]);
    assert.equal(r.code, 0, JSON.stringify(r));
    r = await runSprintCli([
      "run", "--id", "serial-flow", "--dir", store, "--capacity", "1", "--timeout-ms", "5000",
      "--no-auto-integrate", "--no-auto-land",
    ], {
      runChatTurn: async ({ packet, prompt }) => {
        prompts.push({ stageIndex: packet.stageIndex, prompt });
        assert.equal(packet.stageIndex, 1);
        const doc = (packet.documents ?? []).find((d) => d.stage === "land");
        completeChangeSummaryObject(packet.worktree, doc, packet.id);
        fs.writeFileSync(path.join(packet.worktree, "stage-1-v2.txt"), "stage 1 v2\n");
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nland v2 done", sessionId: "sid-serial" } };
      },
      sleep: async () => {},
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.match(prompts[3].prompt, /已完成阶段交接/);
    assert.match(prompts[3].prompt, /stage v2 done/);
    shown = await runSprintCli(["show", "--id", "serial-flow", "--dir", store]);
    pkt = shown.out.packets[0];
    assert.equal(pkt.status, "awaiting_integration");
    assert.equal(pkt.stageIndex, 2);
    assert.deepEqual(pkt.stageResults.map((x) => x.stage), ["discover", "land"]);
    assert.equal(pkt.stageHistory.length, 1);
    assert.equal(pkt.gateApprovals["discover-review"].note, "重新探索通过");
    assert.equal(fs.existsSync(path.join(pkt.worktree, "stage-0-v2.txt")), true);
    assert.equal(fs.existsSync(path.join(pkt.worktree, "stage-1-v2.txt")), true);

    r = await runSprintCli(["integrate", "--id", "serial-flow", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.integrated, 1, JSON.stringify(r.out));
    shown = await runSprintCli(["show", "--id", "serial-flow", "--dir", store]);
    pkt = shown.out.packets[0];
    assert.equal(pkt.status, "integrated");

    r = await runSprintCli([
      "reopen", "--id", "serial-flow", "--packet", "pkt-001", "--stage", "discover",
      "--by", "alice", "--note", "集成后不允许回退", "--dir", store,
    ]);
    assert.equal(r.code, 1);
    assert.equal(r.err.error.code, "PACKET_ALREADY_INTEGRATED");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("auto judge runs during sprint execution and advances or blocks the serial stage", async () => {
  const repo = makeRepoWithMode();
  const storeApprove = fs.mkdtempSync(path.join(os.tmpdir(), "facet-dev-mode-autojudge-"));
  const storeReject = fs.mkdtempSync(path.join(os.tmpdir(), "facet-dev-mode-autojudge-reject-"));
  try {
    const modePath = path.join(repo, "modes", "fast-sprint", "mode.json");
    const manifest = JSON.parse(fs.readFileSync(modePath, "utf8"));
    const template = manifest.documents[0].template;
    manifest.method.stageExecution = "serial";
    manifest.method.stages = [
      {
        id: "discover",
        title: "探索阶段",
        intent: "先写出探索结论与证据。",
        exitCriteria: ["探索文档完成"],
        method: "Discovery 探索",
        practices: ["先收集证据"],
      },
      {
        id: "land",
        title: "收尾阶段",
        intent: "补齐变更摘要并完成交付。",
        exitCriteria: ["变更摘要完成"],
        method: "DevOps 集成交付",
        practices: ["保留可追溯摘要"],
      },
    ];
    manifest.documents = [
      {
        id: "discover-doc",
        title: "探索文档",
        stage: "discover",
        required: true,
        path: "docs/tide/sprints/{sprintId}/{packetId}-discover",
        format: "object",
        template,
      },
      {
        id: "summary-doc",
        title: "总结文档",
        stage: "land",
        required: true,
        path: "docs/tide/sprints/{sprintId}/{packetId}-summary",
        format: "object",
        template,
      },
    ];
    manifest.method.gates = [
      {
        id: "discover-docs",
        stage: "discover",
        title: "探索文档完成",
        type: "auto",
        required: true,
        check: "documents-stage",
      },
      {
        id: "discover-review",
        stage: "discover",
        title: "探索评审",
        type: "judge",
        required: true,
        description: "自动评审门禁",
        judge: { command: "auto-judge", auto: true },
      },
      {
        id: "land-docs",
        stage: "land",
        title: "总结文档完成",
        type: "auto",
        required: true,
        check: "documents-stage",
      },
      {
        id: "integration",
        stage: "land",
        title: "集成验证",
        type: "auto",
        required: true,
        check: "integration-verify",
      },
    ];
    fs.writeFileSync(modePath, JSON.stringify(manifest, null, 2) + "\n");
    git(repo, ["add", "."]);
    git(repo, ["commit", "-qm", "add auto judge serial mode"]);

    let verdictApproved = true;
    const judgeCalls = [];
    const executeJudgeCommand = async (args) => {
      judgeCalls.push(args);
      return {
        status: 0,
        stderr: "",
        stdout: JSON.stringify({
          approved: verdictApproved,
          summary: verdictApproved ? "方法链一致" : "缺少证据",
          findings: verdictApproved ? [] : [{ severity: "high", message: "探索文档缺少约束" }],
        }),
      };
    };

    let r = await runSprintCli(["plan", "--repo", repo, "--limit", "1", "--id", "serial-auto-ok", "--dir", storeApprove]);
    assert.equal(r.code, 0, JSON.stringify(r));
    const prompts = [];
    r = await runSprintCli([
      "run", "--id", "serial-auto-ok", "--dir", storeApprove, "--capacity", "1", "--timeout-ms", "5000",
      "--no-auto-integrate", "--no-auto-land",
    ], {
      runChatTurn: async ({ packet, prompt }) => {
        prompts.push({ stageIndex: packet.stageIndex, prompt });
        const doc = (packet.documents ?? []).find((d) => d.stage === (packet.stageIndex === 0 ? "discover" : "land"));
        completeChangeSummaryObject(packet.worktree, doc, packet.id);
        fs.writeFileSync(path.join(packet.worktree, `stage-${packet.stageIndex}.txt`), `stage ${packet.stageIndex}\n`);
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nstage done", sessionId: "sid-auto" } };
      },
      executeJudgeCommand,
      sleep: async () => {},
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.stats.byStatus.awaiting_integration, 1, JSON.stringify(r.out));
    assert.equal(prompts.length, 2, "auto-approved gate should advance to the next stage in one run");
    assert.equal(judgeCalls.length, 1);
    let shown = await runSprintCli(["show", "--id", "serial-auto-ok", "--dir", storeApprove]);
    let pkt = shown.out.packets[0];
    assert.equal(pkt.status, "awaiting_integration");
    assert.equal(pkt.stageResults.every((s) => s.status === "passed"), true, JSON.stringify(pkt.stageResults));
    assert.equal(pkt.gateApprovals["discover-review"].by, "judge:auto:command");
    assert.equal(pkt.gateJudgeRuns.length, 1);
    assert.equal(pkt.gateJudgeRuns[0].auto, true);
    assert.equal(pkt.gateJudgeRuns[0].approved, true);
    assert.equal(pkt.gateResults.find((g) => g.id === "discover-review").status, "passed");

    verdictApproved = false;
    r = await runSprintCli(["plan", "--repo", repo, "--limit", "1", "--id", "serial-auto-reject", "--dir", storeReject]);
    assert.equal(r.code, 0, JSON.stringify(r));
    const rejectPrompts = [];
    r = await runSprintCli([
      "run", "--id", "serial-auto-reject", "--dir", storeReject, "--capacity", "1", "--timeout-ms", "5000",
      "--no-auto-integrate", "--no-auto-land",
    ], {
      runChatTurn: async ({ packet, prompt }) => {
        rejectPrompts.push(prompt);
        const doc = (packet.documents ?? []).find((d) => d.stage === "discover");
        completeChangeSummaryObject(packet.worktree, doc, packet.id);
        fs.writeFileSync(path.join(packet.worktree, "stage-0.txt"), "stage 0\n");
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nstage done", sessionId: "sid-auto-reject" } };
      },
      executeJudgeCommand,
      sleep: async () => {},
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.stats.byStatus.verify_failed, 1, JSON.stringify(r.out));
    assert.equal(rejectPrompts.length, 1, "rejected judge gate must stop before the next stage");
    shown = await runSprintCli(["show", "--id", "serial-auto-reject", "--dir", storeReject]);
    pkt = shown.out.packets[0];
    assert.equal(pkt.status, "verify_failed");
    assert.equal(pkt.stageIndex, 0);
    assert.equal(pkt.gateApprovals["discover-review"].approved, false);
    assert.equal(pkt.gateResults.find((g) => g.id === "discover-review").status, "pending");
    assert.equal(pkt.gateResults.find((g) => g.id === "discover-review").blocking, true);
    const rejectedRun = pkt.gateJudgeRuns.find((run) => run.gateId === "discover-review" && run.auto);
    assert.equal(rejectedRun.ok, true);
    assert.equal(rejectedRun.approved, false);
    assert.equal(rejectedRun.verdict.findings[0].message, "探索文档缺少约束");
    assert.match(pkt.lastError, /method gate failed at stage discover/);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(storeApprove, { recursive: true, force: true });
    fs.rmSync(storeReject, { recursive: true, force: true });
  }
});

test("buildPacketPrompt injects serial stage handoff and blocked-stage retry context", () => {
  const modeSnapshot = {
    id: "hybrid-test",
    name: "Hybrid Test",
    stageExecution: "serial",
    method: {
      id: "hybrid-test",
      name: "Hybrid Test",
      stageExecution: "serial",
      stages: [
        { id: "discover", title: "探索阶段", intent: "先探索", role: "worker" },
        { id: "land", title: "交付阶段", intent: "再交付", role: "integrator" },
      ],
      roles: [
        { id: "worker", title: "执行者", responsibility: "实现与取证" },
        { id: "integrator", title: "集成者", responsibility: "集成落地" },
      ],
      gates: [],
    },
    documents: [
      { id: "discover-doc", title: "探索文档", stage: "discover", required: true, path: "docs/discover" },
      { id: "summary-doc", title: "总结文档", stage: "land", required: true, path: "docs/summary" },
    ],
  };
  const blockedPrompt = buildPacketPrompt({
    id: "pkt-9",
    title: "演示",
    status: "verify_failed",
    stageIndex: 0,
    stageResults: [
      { stage: "discover", status: "blocked", marker: "DONE", summary: "初步结论", detail: "等待人工评审", gateBlocking: ["discover-review"] },
    ],
  }, { modeSnapshot, stage: modeSnapshot.method.stages[0] });
  assert.match(blockedPrompt, /本阶段上次尝试（status=blocked，marker=DONE）/);
  assert.match(blockedPrompt, /上次摘要：初步结论/);
  assert.match(blockedPrompt, /上次阻断门禁：discover-review/);
  assert.match(blockedPrompt, /保留之前已通过阶段的成果/);

  const handoffPrompt = buildPacketPrompt({
    id: "pkt-9",
    title: "演示",
    status: "queued",
    stageIndex: 1,
    stageResults: [
      { stage: "discover", status: "passed", marker: "DONE", summary: "探索结论已定", commitSha: "abc1234def", gateBlocking: [] },
    ],
    documentResults: [{ id: "discover-doc", status: "passed", path: "docs/discover" }],
  }, { modeSnapshot, stage: modeSnapshot.method.stages[1] });
  assert.match(handoffPrompt, /已完成阶段交接/);
  assert.match(handoffPrompt, /discover · 探索阶段：status=passed，marker=DONE，commit=abc1234def/);
  assert.match(handoffPrompt, /摘要：探索结论已定/);
  assert.match(handoffPrompt, /discover-doc\(passed: docs\/discover\)/);
  assert.match(handoffPrompt, /当前阶段责任角色：integrator · 集成者/);
});

test("stage-scoped materials validate against method stages and filter serial prompts", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-material-stages-"));
  try {
    const manifest = {
      schema: DEV_MODE_SCHEMA,
      id: "material-stages",
      name: "Material Stages",
      version: "1",
      planning: { sources: ["blueprints"] },
      materials: [
        { id: "all-stages", title: "通用清单", text: "通用材料内容" },
        { id: "discover-guide", title: "探索清单", text: "探索阶段专用内容", stages: ["discover"] },
        { id: "land-guide", title: "交付清单", text: "交付阶段专用内容", stages: ["land", "discover"] },
      ],
      method: {
        id: "material-stages",
        name: "Material Stages",
        stageExecution: "serial",
        stages: [
          { id: "discover", title: "探索阶段", intent: "先探索", exitCriteria: ["探索完成"] },
          { id: "land", title: "交付阶段", intent: "再交付", exitCriteria: ["交付完成"] },
        ],
      },
    };
    const valid = validateDevModeManifest(manifest, { expectedId: "material-stages", modeDir: tmp, repoRoot: tmp });
    assert.equal(valid.ok, true, JSON.stringify(valid.errors));
    assert.equal(valid.normalized.materials[0].stages, undefined);
    assert.deepEqual(valid.normalized.materials[1].stages, ["discover"]);
    assert.deepEqual(valid.normalized.materials[2].stages, ["land", "discover"]);
    const summary = summarizeDevMode({ materials: valid.normalized.materials });
    assert.deepEqual(summary.materials.map((m) => m.stages ?? null), [null, ["discover"], ["land", "discover"]]);

    const unknownStage = validateDevModeManifest({
      ...manifest,
      materials: [{ id: "bad-stage", title: "错误阶段", text: "内容", stages: ["ghost"] }],
    }, { expectedId: "material-stages", modeDir: tmp, repoRoot: tmp });
    assert.equal(unknownStage.ok, false);
    assert.ok(unknownStage.errors.some((e) => /materials\[0\]\.stages references unknown stage: ghost/.test(e)), JSON.stringify(unknownStage.errors));

    const emptyStages = validateDevModeManifest({
      ...manifest,
      materials: [{ id: "empty-stages", title: "空阶段", text: "内容", stages: [] }],
    }, { expectedId: "material-stages", modeDir: tmp, repoRoot: tmp });
    assert.equal(emptyStages.ok, false);
    assert.ok(emptyStages.errors.some((e) => /stages must be a non-empty array/.test(e)), JSON.stringify(emptyStages.errors));

    const modeSnapshot = {
      id: "material-stages",
      name: "Material Stages",
      version: "1",
      materials: valid.normalized.materials.map((m) => ({
        id: m.id,
        title: m.title,
        ...(m.stages ? { stages: m.stages } : {}),
        content: m.content,
      })),
      method: valid.normalized.method,
    };
    const stageFor = (id) => modeSnapshot.method.stages.find((s) => s.id === id);
    const discoverPrompt = buildPacketPrompt({ id: "pkt-m", title: "演示" }, { modeSnapshot, stage: stageFor("discover") });
    assert.match(discoverPrompt, /模式辅助材料（由开发模式注入，执行前先阅读；当前阶段 discover）/);
    assert.match(discoverPrompt, /通用材料内容/);
    assert.match(discoverPrompt, /探索阶段专用内容/);
    assert.match(discoverPrompt, /交付阶段专用内容/);
    const landPrompt = buildPacketPrompt({ id: "pkt-m", title: "演示" }, { modeSnapshot, stage: stageFor("land") });
    assert.match(landPrompt, /通用材料内容/);
    assert.match(landPrompt, /交付阶段专用内容/);
    assert.doesNotMatch(landPrompt, /探索阶段专用内容/);
    const unscoped = buildPacketPrompt({ id: "pkt-m", title: "演示" }, { modeSnapshot });
    assert.match(unscoped, /模式辅助材料（由开发模式注入，执行前先阅读）：/);
    assert.match(unscoped, /探索阶段专用内容/);
    assert.match(unscoped, /交付阶段专用内容/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("sprint lifecycle emits packet_ready and packet_integrated A2A events routed to the human owner", async () => {
  const repo = makeRepoWithMode();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-lifecycle-a2a-"));
  try {
    const modePath = path.join(repo, "modes", "fast-sprint", "mode.json");
    const manifest = JSON.parse(fs.readFileSync(modePath, "utf8"));
    manifest.method.bindings = {
      ...(manifest.method.bindings ?? {}),
      a2a: {
        ...(manifest.method.bindings?.a2a ?? {}),
        channel: "tide.sprint",
        notifyOn: ["verify_failed", "packet_ready", "packet_integrated"],
        roleEndpoints: { worker: "http://role-worker.local:19090" },
        ownerEndpoints: { "alice@example.com": "http://owner-alice.local:19091" },
      },
    };
    fs.writeFileSync(modePath, JSON.stringify(manifest, null, 2) + "\n");
    git(repo, ["add", "."]);
    git(repo, ["commit", "-qm", "enable lifecycle a2a events"]);

    let r = await runSprintCli(["plan", "--repo", repo, "--limit", "1", "--id", "lifecycle-a2a", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    const recordPath = path.join(store, "lifecycle-a2a.json");
    const record = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    record.packets[0].ownership = {
      assignee: "alice@example.com",
      assignedBy: "lead",
      assignedAt: "2026-12-29T00:00:00.000Z",
      action: "claim",
    };
    fs.writeFileSync(recordPath, JSON.stringify(record, null, 2) + "\n");

    const urls = [];
    const events = [];
    const fetch = async (url, init) => {
      urls.push(String(url));
      events.push(JSON.parse(JSON.parse(init.body).params.message.parts[0].text));
      return { ok: true, status: 200, text: async () => JSON.stringify({ result: { parts: [{ kind: "text", text: "received" }] } }) };
    };

    r = await runSprintCli([
      "run", "--id", "lifecycle-a2a", "--dir", store, "--capacity", "1", "--timeout-ms", "5000",
      "--no-auto-integrate", "--no-auto-land",
    ], {
      fetch,
      runChatTurn: async ({ packet }) => {
        fs.writeFileSync(path.join(packet.worktree, `${packet.id}.txt`), "lifecycle work\n");
        fillPacketDocuments(packet);
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nimplemented lifecycle", sessionId: "sid-" + packet.id } };
      },
      sleep: async () => {},
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.stats.byStatus.awaiting_integration, 1, JSON.stringify(r.out));
    assert.deepEqual(events.map((e) => e.event), ["packet_ready"]);
    assert.equal(urls[0], "http://owner-alice.local:19091/");
    assert.equal(events[0].owner, "alice@example.com");
    assert.equal(events[0].status, "awaiting_integration");
    let shown = await runSprintCli(["show", "--id", "lifecycle-a2a", "--dir", store]);
    let pkt = shown.out.packets[0];
    assert.equal(pkt.a2aNotification.event, "packet_ready");
    assert.equal(pkt.a2aNotification.routedBy, "owner");
    assert.equal(pkt.a2aNotification.owner, "alice@example.com");
    assert.equal(pkt.a2aLog.length, 1, JSON.stringify(pkt.a2aLog));
    assert.equal(pkt.a2aLog[0].event, "packet_ready");
    assert.equal(pkt.a2aLog[0].ok, true);
    assert.equal(pkt.a2aLog[0].attempt, 1);

    r = await runSprintCli(["integrate", "--id", "lifecycle-a2a", "--dir", store], { fetch });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.integrated, 1, JSON.stringify(r.out));
    assert.deepEqual(events.map((e) => e.event), ["packet_ready", "packet_integrated"]);
    assert.equal(urls[1], "http://owner-alice.local:19091/");
    assert.equal(events[1].owner, "alice@example.com");
    assert.equal(events[1].status, "integrated");
    assert.ok(events[1].integratedAt, JSON.stringify(events[1]));
    assert.ok(events[1].integrationBranch, JSON.stringify(events[1]));
    shown = await runSprintCli(["show", "--id", "lifecycle-a2a", "--dir", store]);
    pkt = shown.out.packets[0];
    assert.equal(pkt.status, "integrated");
    assert.equal(pkt.a2aNotification.event, "packet_integrated");
    assert.equal(pkt.a2aNotification.routedBy, "owner");
    assert.equal(pkt.a2aNotification.endpoint, "http://owner-alice.local:19091");
    assert.equal(pkt.a2aLog.length, 2, JSON.stringify(pkt.a2aLog));
    assert.deepEqual(pkt.a2aLog.map((entry) => entry.event), ["packet_ready", "packet_integrated"]);
    assert.equal(pkt.a2aLog[1].ok, true);

    // Manual resend records another audit entry and reuses the owner route.
    r = await runSprintCli(["notify", "--id", "lifecycle-a2a", "--packet", pkt.id, "--event", "packet_integrated", "--dir", store], { fetch });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.delivered, true);
    assert.equal(r.out.a2aLogCount, 3);
    assert.deepEqual(events.map((e) => e.event), ["packet_ready", "packet_integrated", "packet_integrated"]);
    shown = await runSprintCli(["show", "--id", "lifecycle-a2a", "--dir", store]);
    pkt = shown.out.packets[0];
    assert.equal(pkt.a2aLog.length, 3, JSON.stringify(pkt.a2aLog));
    assert.equal(pkt.a2aLog[2].event, "packet_integrated");
    assert.equal(pkt.a2aNotification.event, "packet_integrated");

    // Retryable failures are retried and the audit records transport attempts.
    let flakyCalls = 0;
    r = await runSprintCli(
      ["notify", "--id", "lifecycle-a2a", "--packet", pkt.id, "--event", "packet_ready", "--dir", store],
      {
        env: { ...process.env, FACET_A2A_RETRY_ATTEMPTS: "1", FACET_A2A_RETRY_DELAY_MS: "0" },
        fetch: async () => {
          flakyCalls += 1;
          if (flakyCalls === 1) return { ok: false, status: 503, text: async () => "busy" };
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              result: { parts: [{ text: JSON.stringify({ schema: "tide-a2a-receipt/1", ackId: "ack-1", status: "accepted", assignee: "alice@example.com" }) }] },
            }),
          };
        },
      },
    );
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.delivered, true);
    assert.equal(flakyCalls, 2);
    shown = await runSprintCli(["show", "--id", "lifecycle-a2a", "--dir", store]);
    pkt = shown.out.packets[0];
    assert.equal(pkt.a2aLog.length, 4, JSON.stringify(pkt.a2aLog));
    assert.equal(pkt.a2aLog[3].event, "packet_ready");
    assert.equal(pkt.a2aLog[3].transportAttempts, 2);
    assert.equal(pkt.a2aLog[3].ok, true);
    assert.equal(pkt.a2aLog[3].receipt.ackId, "ack-1");
    assert.equal(pkt.a2aLog[3].receipt.status, "accepted");

    // Exhausted delivery enters the persistent outbox; the next run cycle auto-compensates it.
    r = await runSprintCli(
      ["notify", "--id", "lifecycle-a2a", "--packet", pkt.id, "--event", "packet_ready", "--dir", store],
      {
        env: { ...process.env, FACET_A2A_RETRY_ATTEMPTS: "0", FACET_A2A_RETRY_DELAY_MS: "0" },
        fetch: async () => ({ ok: false, status: 503, text: async () => "busy" }),
      },
    );
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.delivered, false);
    assert.equal(r.out.a2aOutboxPending, 1);
    shown = await runSprintCli(["show", "--id", "lifecycle-a2a", "--dir", store]);
    pkt = shown.out.packets[0];
    assert.equal(pkt.a2aOutbox.length, 1, JSON.stringify(pkt.a2aOutbox));
    assert.equal(pkt.a2aOutbox[0].status, "pending");
    assert.equal(pkt.a2aOutbox[0].event, "packet_ready");
    assert.equal(pkt.a2aOutbox[0].attempts, 1);

    r = await runSprintCli(
      ["run", "--id", "lifecycle-a2a", "--dir", store, "--capacity", "1", "--no-auto-integrate", "--no-auto-land"],
      { env: { ...process.env, FACET_A2A_RETRY_ATTEMPTS: "0", FACET_A2A_RETRY_DELAY_MS: "0" }, fetch },
    );
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.a2aFlush.delivered, 1, JSON.stringify(r.out.a2aFlush));
    shown = await runSprintCli(["show", "--id", "lifecycle-a2a", "--dir", store]);
    pkt = shown.out.packets[0];
    assert.equal(pkt.a2aOutbox.length, 0, JSON.stringify(pkt.a2aOutbox));
    assert.equal(pkt.a2aLog.length, 6, JSON.stringify(pkt.a2aLog));
    assert.equal(pkt.a2aLog[5].source, "outbox");
    assert.equal(pkt.a2aLog[5].event, "packet_ready");
    assert.equal(pkt.a2aLog[5].ok, true);

    r = await runSprintCli(["notify", "--id", "lifecycle-a2a", "--packet", pkt.id, "--event", "not_an_event", "--dir", store]);
    assert.equal(r.code, 2);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("builtin mode stage playbooks are injected only for matching serial stages", () => {
  const cases = [
    ["tdd", "red", "TDD 红-绿-重构手册", "TDD 验证与交付手册"],
    ["bdd", "implement", "BDD 实现与验证手册", "BDD 场景编写手册"],
    ["ddd", "model", "DDD 领域建模手册", "DDD 实现与交付手册"],
    ["discovery", "decide", "Discovery 决策手册", "Discovery 证据与方案手册"],
    ["spec-driven", "specify", "Spec-Driven 规格与设计手册", "Spec-Driven 实现与交付手册"],
    ["hybrid", "implement", "Hybrid TDD 实现与交付手册", "Hybrid 探索-建模-行为规格手册"],
    ["solution-design", "review", "领域能力解决方案设计手册", null],
  ];
  for (const [modeId, stageId, expectedTitle, excludedTitle] of cases) {
    const modeSnapshot = loadDevModeSnapshot(modeId, { repoRoot: REPO_ROOT });
    const prompt = buildPacketPrompt({ id: "pkt-001", title: "演示工作包" }, { modeSnapshot, stage: { id: stageId } });
    assert.match(prompt, new RegExp(`当前阶段 ${stageId}`), modeId);
    assert.ok(prompt.includes(expectedTitle), `${modeId}@${stageId} includes ${expectedTitle}`);
    if (excludedTitle) assert.ok(!prompt.includes(excludedTitle), `${modeId}@${stageId} excludes ${excludedTitle}`);
  }
  const fast = loadDevModeSnapshot("fast-sprint", { repoRoot: REPO_ROOT });
  const fastPrompt = buildPacketPrompt({ id: "pkt-001", title: "演示工作包" }, { modeSnapshot: fast });
  for (const material of fast.materials) assert.ok(fastPrompt.includes(material.title), material.id);
});

test("development mode document scope defaults to packet and rejects invalid scope", () => {
  const base = loadDevModeSnapshot("fast-sprint", { repoRoot: REPO_ROOT });
  assert.equal(base.documents.every((d) => d.scope === "packet"), true);
  const solution = loadDevModeSnapshot("solution-design", { repoRoot: REPO_ROOT });
  assert.deepEqual(solution.documents.map((d) => [d.id, d.scope]), [["capability-solution", "domain"]]);
  const summary = summarizeDevMode(base);
  assert.equal(summary.documents.every((d) => d.scope === "packet"), true);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-mode-scope-"));
  try {
    const badDir = path.join(tmp, "bad-scope");
    fs.mkdirSync(badDir, { recursive: true });
    fs.writeFileSync(path.join(badDir, "mode.json"), JSON.stringify({
      schema: DEV_MODE_SCHEMA,
      id: "bad-scope",
      name: "Bad Scope",
      documents: [{
        id: "doc-a",
        title: "A",
        stage: "specify",
        required: true,
        scope: "sprint",
        template: {
          id: "doc-change-summary",
          version: "1.0.0",
          digest: base.documents[0].template.digest,
        },
      }],
    }));
    assert.throws(() => loadDevModeSnapshot("bad-scope", { repoRoot: REPO_ROOT, dir: tmp }), /scope must be one of domain\|packet\|run/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
