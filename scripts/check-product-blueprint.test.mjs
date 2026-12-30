// check-product-blueprint CLI tests (openspec: story-driven-blueprint 2.x/3.x).
// Run: node --test scripts/check-product-blueprint.test.mjs
//
// These exercise the DISK edge (YAML parse, directory walk, git baseline,
// exit codes) on a throwaway repo — the pure rules are pinned in
// lib/blueprint-rules.test.js, so a failure here means the edge, not a rule.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "check-product-blueprint.mjs");
const dirs = [];

function makeRepo({ blueprints = {}, changes = {}, sources = true } = {}) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "bp-check-"));
  dirs.push(repo);
  if (sources) {
    fs.mkdirSync(path.join(repo, "web", "public"), { recursive: true });
    fs.writeFileSync(path.join(repo, "web", "public", "domains.json"), JSON.stringify({ domains: [{ id: "serious-text" }, { id: "yizuo-platform" }] }));
    fs.mkdirSync(path.join(repo, "site-plaza"), { recursive: true });
    fs.writeFileSync(path.join(repo, "site-plaza", "capability-domains.json"), JSON.stringify({ domains: [{ slug: "legal-text" }, { slug: "yizuo-cluster" }] }));
    fs.mkdirSync(path.join(repo, "packages", "facet-components", "src"), { recursive: true });
    fs.writeFileSync(
      path.join(repo, "packages", "facet-components", "src", "index.ts"),
      'export { DataTable } from "./data-table/index";\nexport { KPIRow } from "./dashboard-grid/index";\n',
    );
  }
  fs.mkdirSync(path.join(repo, "product-blueprints"), { recursive: true });
  for (const [name, body] of Object.entries(blueprints)) {
    fs.writeFileSync(path.join(repo, "product-blueprints", name), body);
  }
  fs.mkdirSync(path.join(repo, "openspec", "changes"), { recursive: true });
  for (const [id, spec] of Object.entries(changes)) {
    const dir = path.join(repo, "openspec", "changes", id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "proposal.md"), spec.proposal);
    if (spec.acceptance) fs.writeFileSync(path.join(dir, "acceptance.yaml"), spec.acceptance);
    fs.writeFileSync(path.join(dir, ".openspec.yaml"), `schema: spec-driven\ncreated: ${spec.created ?? "2026-12-12"}\n`);
  }
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  git("init", "-q");
  git("config", "user.email", "tide@example.test");
  git("config", "user.name", "tide");
  git("add", "-A");
  git("commit", "-qm", "base");
  return repo;
}

function run(repo, ...args) {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT, "--root", repo, ...args], { encoding: "utf8" });
    return { code: 0, stdout };
  } catch (err) {
    return { code: err.status ?? 1, stdout: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  }
}

function blueprint(overrides = "") {
  return `schema: product-blueprint/v1
version: 1
vision: 开庭前 10 分钟拿出完整时间线
problem: 案卷散在邮箱与网盘
outcomes:
  - 生成时间线
roles:
  - id: R-lawyer
    name: 律所合伙人
    wants: 开庭前拿到完整时间线
out_of_scope:
  - 不做胜诉率预测
uses:
  domains: [serious-text]
  capabilities: [legal-text]
  components: [DataTable]
user_stories:
  - id: S-timeline
    as_a: 律所合伙人
    i_want: 时间线自动整理
    so_that: 开庭前 10 分钟能拿出完整时间线
    status: ready
    links:
      changes: [case-timeline]
    acceptance:
      - id: A1
        given: 案卷已导入
        when: 点整理
        then: 输出按日期排序的事件列表
${overrides}`;
}

const PROPOSAL = (stories) => `---\n${stories}\n---\n\n# Proposal\n\n## Why\n\n因为.\n\n## Stories\n\n- \`S-timeline\` — 时间线\n`;

test.after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

test("2.1 示例蓝图过 strict（磁盘 + YAML 真实解析）", () => {
  const repo = makeRepo({ blueprints: { "x.yaml": blueprint() }, changes: { "case-timeline": { proposal: PROPOSAL("stories: [S-timeline]") } } });
  const r = run(repo, "--strict");
  assert.equal(r.code, 0, r.stdout);
  assert.match(r.stdout, /x\.yaml: OK/);
});

test("2.2 缺 out_of_scope：退出 1 并指名字段", () => {
  const repo = makeRepo({ blueprints: { "x.yaml": blueprint().replace(/out_of_scope:\n {2}- 不做胜诉率预测\n/, "") } });
  const r = run(repo, "--strict");
  assert.equal(r.code, 1);
  assert.match(r.stdout, /out_of_scope/);
});

test("2.3 引用不存在的领域：点名该 id", () => {
  const repo = makeRepo({ blueprints: { "x.yaml": blueprint().replace("domains: [serious-text]", "domains: [serious-txt]") } });
  const r = run(repo);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /serious-txt/);
  assert.match(r.stdout, /USES_DOMAIN_UNKNOWN/);
});

test("2.4 version 未递增而内容变化：非 strict 警告、strict 红", () => {
  const repo = makeRepo({ blueprints: { "x.yaml": blueprint() } });
  // Second version: content edited, version left at 1, committed on top.
  fs.writeFileSync(path.join(repo, "product-blueprints", "x.yaml"), blueprint().replace("开庭前 10 分钟拿出完整时间线", "换了一句更狠的愿景"));
  const loose = run(repo);
  assert.equal(loose.code, 0, loose.stdout);
  assert.match(loose.stdout, /VERSION_NOT_BUMPED/);
  const strict = run(repo, "--strict");
  assert.equal(strict.code, 1);
  assert.match(strict.stdout, /STRICT_WARN_VERSION_NOT_BUMPED/);
});

const ACCEPT_A1 = `scenarios:\n  - story: S-timeline\n    scenario: A1\n    kind: command-succeeds\n    target: "node --test scripts/x.test.mjs"\n    expect: "pass"\n`;

test("3.1 三类 change 夹具：有 stories 过 / 有豁免过 / 皆无红", () => {
  const repo = makeRepo({
    blueprints: { "x.yaml": blueprint() },
    changes: {
      "case-timeline": { proposal: PROPOSAL("stories: [S-timeline]"), acceptance: ACCEPT_A1 },
      "infra-only": { proposal: "---\nstory: none\nstory_exempt_reason: 纯基础设施\n---\n\n# Proposal\n" },
    },
  });
  assert.equal(run(repo, "changes", "--strict").code, 0);

  const repo2 = makeRepo({
    blueprints: { "x.yaml": blueprint() },
    changes: { "no-story": { proposal: "# Proposal\n\n## Why\n\n因为.\n" } },
  });
  const r = run(repo2, "changes");
  assert.equal(r.code, 1);
  assert.match(r.stdout, /STORY_DECLARATION_MISSING/);
});

test("3.2 单侧登记：红并指名两侧", () => {
  const repo = makeRepo({
    blueprints: { "x.yaml": blueprint() }, // S-timeline links case-timeline
    changes: { other: { proposal: PROPOSAL("stories: [S-timeline]") } }, // but this change claims it
  });
  const r = run(repo, "changes");
  assert.equal(r.code, 1);
  assert.match(r.stdout, /RELATION_ONE_SIDED/);
  assert.match(r.stdout, /other/);
  assert.match(r.stdout, /S-timeline/);
});

test("3.3 豁免审计列出全部豁免与理由（不隐藏）", () => {
  const repo = makeRepo({
    // No relation claim: this fixture is about the exemption view, and a
    // dangling link would make the run red for an unrelated reason.
    blueprints: { "x.yaml": blueprint().replace("changes: [case-timeline]", "changes: []") },
    changes: {
      "infra-a": { proposal: "---\nstory: none\nstory_exempt_reason: 纯工具链\n---\n\n# Proposal\n" },
      "infra-b": { proposal: "---\nstory: none\nstory_exempt_reason: 发布流水线\n---\n\n# Proposal\n" },
    },
  });
  const r = run(repo, "audit");
  assert.equal(r.code, 0, r.stdout);
  assert.match(r.stdout, /infra-a .*纯工具链/);
  assert.match(r.stdout, /infra-b .*发布流水线/);
});

test("legacy change（cutoff 之前）不判红——历史 change 不被追溯判死", () => {
  const repo = makeRepo({
    blueprints: { "x.yaml": blueprint().replace("changes: [case-timeline]", "changes: []") },
    changes: { legacy: { created: "2026-12-01", proposal: "# Proposal\n" } },
  });
  const r = run(repo, "changes", "--strict");
  assert.equal(r.code, 0, r.stdout);
  assert.match(r.stdout, /WARN/);
});

test("3.4 open change 声明故事但缺 acceptance.yaml：覆盖门禁红（SCENARIO_NOT_DECLARED）", () => {
  const repo = makeRepo({
    blueprints: { "x.yaml": blueprint() },
    changes: { "case-timeline": { proposal: PROPOSAL("stories: [S-timeline]") } },
  });
  const r = run(repo, "changes");
  assert.equal(r.code, 1, r.stdout);
  assert.match(r.stdout, /SCENARIO_NOT_DECLARED/);
  assert.match(r.stdout, /S-timeline/);
  assert.match(r.stdout, /A1/);
});

test("3.5 open change 的 acceptance.yaml 只声明部分场景：缺的 A2 红，全声明才过", () => {
  const twoScen = blueprint().replace(
    "      - id: A1\n        given: 案卷已导入\n        when: 点整理\n        then: 输出按日期排序的事件列表\n",
    "      - id: A1\n        given: 案卷已导入\n        when: 点整理\n        then: 输出按日期排序的事件列表\n      - id: A2\n        given: 案卷缺失\n        when: 点整理\n        then: 明确提示缺少材料\n",
  );
  const partial = makeRepo({
    blueprints: { "x.yaml": twoScen },
    changes: { "case-timeline": { proposal: PROPOSAL("stories: [S-timeline]"), acceptance: ACCEPT_A1 } },
  });
  const red = run(partial, "changes", "--strict");
  assert.equal(red.code, 1, red.stdout);
  assert.match(red.stdout, /SCENARIO_NOT_DECLARED/);
  assert.match(red.stdout, /A2/);

  const fullAccept = ACCEPT_A1 + "  - story: S-timeline\n    scenario: A2\n    kind: command-succeeds\n    target: \"node --test scripts/y.test.mjs\"\n    expect: \"pass\"\n";
  const okRepo = makeRepo({
    blueprints: { "x.yaml": twoScen },
    changes: { "case-timeline": { proposal: PROPOSAL("stories: [S-timeline]"), acceptance: fullAccept } },
  });
  const green = run(okRepo, "changes", "--strict");
  assert.equal(green.code, 0, green.stdout);
});
