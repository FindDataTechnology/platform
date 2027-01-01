// ── rbac-onboarding 模式 / Tide 七岗接入与切档：文档 + 技能 + CLI 契约 ─────────
//
// 验收（product-blueprints/agent-rbac.yaml us-rbac-onboarding-mode）：
//   A1 tide-guide pack 声明并包含 rbac-onboarding 技能（test-skills.test.mjs 锁 frontmatter/version）
//   A2 docs/rbac-service-onboarding.md 与 SKILL.md 写清 scaffold → check → plan → 入口（清单闸/代理）
//      → shadow → enforce、Tide 七岗职责与领域 DoD；CLI 不自动写策略库、不自动切 enforce
//   A3 首批三份清单 erp / research / acp-chat：list/check 合法、check 0 errors；
//      ERP 154/154、acp-chat 全路由覆盖、research 9 动作 scan=off
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { validateServiceManifest } from "../lib/rbac-service-manifest.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "scripts/rbac-onboarding.mjs");
const DOC = path.join(ROOT, "docs/rbac-service-onboarding.md");
const SKILL = path.join(ROOT, "packs/tide-guide/skills/rbac-onboarding/SKILL.md");
const PACK_MANIFEST = path.join(ROOT, "packs/tide-guide/manifest.json");
const SERVICES_DIR = path.join(ROOT, "rbac/services");

const SEVEN_ROLES = ["planner", "implementer", "reviewer", "verifier", "steward", "proposer", "dispatcher"];

function run(args, opts = {}) {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: "utf8", ...opts });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function parseFrontmatter(content) {
  const m = /^---\n([\s\S]*?)\n---/.exec(content);
  if (!m) return null;
  const fm = {};
  for (const line of m[1].split("\n")) {
    const kv = /^(\w[\w-]*):\s*(.*)$/.exec(line);
    if (kv) fm[kv[1]] = kv[2];
    else if (fm.metadata !== undefined && line.startsWith("  ")) {
      const sub = /^  (\w[\w-]*):\s*(.*)$/.exec(line);
      if (sub) {
        fm.metadata = fm.metadata || {};
        fm.metadata[sub[1]] = sub[2];
      }
    }
  }
  return fm;
}

/** 找带 fd-erp-vertical-api 的 repos root（本地 finddata / 环境变量 / 公开快照 sibling）。 */
function findReposRoot() {
  const candidates = [
    process.env.RBAC_REPOS_ROOT,
    "/Users/chengsishi/finddata", // absolute-ok: local developer fallback to sibling repos; CI uses RBAC_REPOS_ROOT or ROOT/..
    path.resolve(ROOT, ".."),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(path.join(p, "fd-erp-vertical-api"))) ?? null;
}

test("A1：tide-guide manifest 声明 rbac-onboarding 技能，SKILL.md 与 manifest 声明一致", () => {
  const manifest = JSON.parse(fs.readFileSync(PACK_MANIFEST, "utf8"));
  const skill = manifest.skills.find((s) => s.name === "rbac-onboarding");
  assert.ok(skill, "tide-guide manifest 缺少 rbac-onboarding 技能声明");
  assert.ok(fs.existsSync(SKILL), `缺少 SKILL.md：${SKILL}`);
  const fm = parseFrontmatter(fs.readFileSync(SKILL, "utf8"));
  assert.ok(fm, "rbac-onboarding SKILL.md 缺少合法 frontmatter");
  assert.equal(fm.name, "rbac-onboarding");
  assert.equal(fm.description, skill.description, "SKILL.md description 必须与 manifest 声明一致");
  assert.equal((fm.metadata?.version || "").replace(/^"|"$/g, ""), manifest.version, "SKILL.md version 必须与 manifest.version 一致");
  assert.ok(fm.license, "新技能必须声明 license");
  const readme = fs.readFileSync(path.join(ROOT, "packs/tide-guide/README.md"), "utf8");
  assert.ok(readme.includes("rbac-onboarding"), "tide-guide README 未列出 rbac-onboarding");
});

test("A2：文档与 rbac-onboarding 技能写清接入链、七岗职责、领域 DoD 与 CLI 边界", { skip: !fs.existsSync(DOC) && "docs/rbac-service-onboarding.md excluded from public snapshot" }, () => {
  const doc = fs.readFileSync(DOC, "utf8");
  const skill = fs.readFileSync(SKILL, "utf8");

  // A2 链路：scaffold → check → plan → 入口（清单闸/代理）→ shadow → enforce
  for (const token of ["scaffold", "check", "plan", "createManifestBusinessGate", "rbac-proxy", "shadow", "enforce"]) {
    assert.ok(doc.includes(token), `docs/rbac-service-onboarding.md 缺少接入链关键字：${token}`);
    assert.ok(skill.includes(token), `rbac-onboarding SKILL.md 缺少接入链关键字：${token}`);
  }
  assert.match(doc, /### 5\.3 领域接入完成定义（DoD）/);
  assert.match(doc, /不自动写策略库/);
  assert.match(doc, /不自动把清单 .?mode.? 切 .?enforce.?|不自动切 enforce/);

  // Tide 七岗（复用既有岗位，不新设）
  assert.match(doc, /### 5\.2 复用 Tide 七岗（不新增岗位）/);
  for (const role of SEVEN_ROLES) {
    assert.ok(doc.includes(`| ${role} |`), `文档七岗表缺少 ${role}`);
    assert.ok(skill.includes(`**${role}**`), `技能岗位分工缺少 ${role}`);
  }

  // 技能场景面与 guardrail（不自动落库 / 不自动切 enforce）
  for (const scenario of ["新业务要接权限", "维护存量清单", "外部系统接入", "切 enforce"]) {
    assert.ok(skill.includes(scenario), `SKILL.md 缺少场景：${scenario}`);
  }
  assert.ok(skill.includes("不自动把清单切 enforce、不自动写策略库"), "SKILL.md 缺少 CLI 不自动落库/切档 guardrail");
  assert.ok(doc.includes("packs/tide-guide/skills/rbac-onboarding/SKILL.md"), "文档未指向 rbac-onboarding 技能正本");
});

test("A2：CLI 只读边界——list/check/plan 不改清单、不落策略库、不自动切 enforce", () => {
  const source = fs.readFileSync(CLI, "utf8");
  // 不发起网络请求（不调 /api/rbac/policies 写库）；唯一写盘是 scaffold 创建新骨架。
  assert.doesNotMatch(source, /\bfetch\s*\(/, "rbac-onboarding CLI 不应发起网络请求");
  assert.doesNotMatch(source, /node:https?|from\s+["']https?["']/, "rbac-onboarding CLI 不应依赖 HTTP 客户端");
  assert.equal((source.match(/writeFileSync\s*\(/g) || []).length, 1, "rbac-onboarding CLI 只允许 scaffold 写一个骨架文件");
  assert.match(source, /mode:\s*"shadow"/, "scaffold 默认必须以 shadow 起步");

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rbac-onboarding-workflow-"));
  try {
    const scaffolded = run(["scaffold", "--service", "billing", "--domain", "finance", "--kind", "external", "--owner", "finance", "--services-dir", tmp]);
    assert.equal(scaffolded.status, 0, scaffolded.stderr || scaffolded.stdout);
    const manifestFile = path.join(tmp, "billing.json");
    const before = fs.readFileSync(manifestFile, "utf8");
    const created = JSON.parse(before);
    assert.equal(created.mode, "shadow");
    assert.equal(created.rollout.stage, "shadow");

    const listed = run(["list", "--json", "--services-dir", tmp]);
    assert.equal(listed.status, 0, listed.stderr);
    const listedOut = JSON.parse(listed.stdout);
    assert.equal(listedOut.errors.length, 0);
    assert.equal(listedOut.services[0].mode, "shadow");

    const checked = run(["check", "--json", "--services-dir", tmp, "--repos-root", tmp]);
    assert.equal(checked.status, 0, checked.stdout + checked.stderr);
    assert.equal(JSON.parse(checked.stdout).ok, true);

    const planned = run(["plan", "--service", "billing", "--json", "--services-dir", tmp]);
    assert.equal(planned.status, 0, planned.stderr);
    const plan = JSON.parse(planned.stdout);
    assert.equal(plan.currentMode, "shadow");
    assert.ok(plan.policyTemplates.length > 0, "plan 应输出策略骨架");
    assert.ok(plan.rollout.some((s) => s.includes("未自动落库")), "plan 必须声明策略只是骨架、未自动落库");
    assert.ok(plan.rollout.some((s) => s.includes("mode=shadow")), "plan 必须保留 shadow 观察步骤");

    // list/check/plan 全程不得改清单（不自动写策略库、不自动切 enforce）
    assert.equal(fs.readFileSync(manifestFile, "utf8"), before, "list/check/plan 不得改写服务清单");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("A3：首批 erp / research / acp-chat 清单合法，check 0 errors 且覆盖可核对", () => {
  const listed = run(["list", "--json"]);
  assert.equal(listed.status, 0, listed.stderr);
  const listOut = JSON.parse(listed.stdout);
  assert.deepEqual(listOut.errors, []);
  const names = new Set(listOut.services.map((s) => s.service));
  for (const service of ["erp", "research", "acp-chat"]) {
    assert.ok(names.has(service), `list 缺少首批清单：${service}`);
  }

  const manifests = {};
  for (const service of ["erp", "research", "acp-chat"]) {
    const raw = JSON.parse(fs.readFileSync(path.join(SERVICES_DIR, `${service}.json`), "utf8"));
    const v = validateServiceManifest(raw);
    assert.equal(v.ok, true, `${service} 清单不合法：${v.errors.join("；")}`);
    assert.equal(raw.mode, raw.rollout.stage, `${service} mode 与 rollout.stage 必须一致`);
    manifests[service] = raw;
  }
  // 首批清单在 2026-12-25 scaffold 时均以 shadow 起步（scaffold 默认见 A2）；
  // 当前档位已由后续各领域 enforce 试点 story 推进，这里锁定的是当前合法状态。
  assert.equal(manifests.erp.actions.length, 154, "erp 供应链清单 154 动作");
  assert.equal(manifests.research.actions.length, 9, "research 9 动作");
  assert.equal(manifests.research.scan, undefined, "research scan=off（无本机 REST 源码仓）");
  const acpWrites = manifests["acp-chat"].actions.filter((a) => a.kind !== "read").length;
  const acpReads = manifests["acp-chat"].actions.filter((a) => a.kind === "read").length;
  assert.equal(acpWrites + acpReads, manifests["acp-chat"].actions.length);
  assert.ok(acpReads >= 16 && acpWrites >= 24, `acp-chat 读写动作不足：读 ${acpReads} / 写 ${acpWrites}`);
  assert.equal(manifests["acp-chat"].scan?.repo, "self", "acp-chat 必须扫描当前仓自身");

  const reposRoot = findReposRoot();
  const checked = run(["check", "--json", "--repos-root", reposRoot ?? path.resolve(ROOT, "..")]);
  assert.equal(checked.status, 0, checked.stdout + checked.stderr);
  const out = JSON.parse(checked.stdout);
  assert.equal(out.ok, true);
  assert.deepEqual(out.errors, []);
  assert.ok(out.services >= 20, `services=${out.services}`);
  assert.ok(out.totalActions >= 1016, `totalActions=${out.totalActions}`);
  assert.ok(out.rows.every((r) => r.ok), "所有清单行都应合法");
  // 允许两类环境性告警：本机未检出的扫描仓、内部系统未配 scan（facet-host 由 wire-gen 守护）；
  // 其余警告（uncovered/stale/未声明等）一律不允许。
  const unexpectedWarnings = out.warnings.filter((w) => !/扫描仓库不存在|内部系统未配 scan/.test(w));
  assert.deepEqual(unexpectedWarnings, [], out.warnings.join("\n"));
  assert.ok(!out.warnings.some((w) => /uncovered|stale|未声明|找不到/.test(w)), out.warnings.join("\n"));

  const acp = out.rows.find((r) => r.service === "acp-chat");
  assert.ok(acp.scan, "acp-chat 必须产出扫描结果");
  assert.equal(acp.scan.covered, acp.scan.routes, `acp-chat scan ${acp.scan.covered}/${acp.scan.routes}`);
  assert.equal(acp.scan.routes, manifests["acp-chat"].actions.length, "acp-chat 扫描路由数应等于清单动作数");
  assert.deepEqual(acp.scan.uncoveredWrites, []);
  assert.deepEqual(acp.scan.staleActions, []);

  const research = out.rows.find((r) => r.service === "research");
  assert.equal(research.scan, null, "research scan=off");
  assert.equal(research.actions, 9);

  if (reposRoot) {
    const erp = out.rows.find((r) => r.service === "erp");
    assert.ok(erp.scan, "erp 应产出扫描结果");
    assert.equal(erp.scan.covered, 154);
    assert.equal(erp.scan.routes, 154);
    assert.deepEqual(erp.scan.uncoveredWrites, []);
    assert.deepEqual(erp.scan.staleActions, []);
  }
});