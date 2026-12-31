// shilun 实论写作项目 enforce 契约（us-rbac-shilun-enforce A1/A2/A3）：
// 清单必须保持 enforce + 可信身份 + 16 动作，viewer/operator/admin 核心 39 条
// 策略模板可直接落库，验收脚本锁定 8117/3183/3199 端口、shadow→enforce、
// 写作项目落库证据（shadow-blocked-sl/shadow-allowed-sl/enforce-blocked-sl/enforce-allowed-sl）、
// 业务 Bearer 与 RBAC 身份正交、无凭证 401 与撤销恢复；onboarding check 全绿且
// enforce 覆盖 >= 9 个（含 shilun）。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { validatePolicy } from "../lib/rbac-decision.js";
import {
  SHILUN_ACCEPTANCE_CHECKS,
  SHILUN_CORE_POLICY_BY_ROLE,
  SHILUN_CORE_POLICY_COUNT,
  SHILUN_CORE_ROLES,
  SHILUN_DEFAULT_PORTS,
  SHILUN_OPERATOR_WRITE_POLICY_ID,
  SHILUN_VIEWER_POLICY_ID,
} from "../scripts/rbac-shilun-acceptance.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/services/shilun.json"), "utf8"));

test("shilun 清单处于 enforce 且 writing projects 读写按角色隔离", () => {
  assert.equal(manifest.schema, "rbac-service/v1");
  assert.equal(manifest.service, "shilun");
  assert.equal(manifest.kind, "external");
  assert.equal(manifest.mode, "enforce");
  assert.equal(manifest.rollout.stage, "enforce");
  assert.equal(manifest.identity.require, true);
  assert.equal(manifest.identity.audience, "shilun");
  assert.equal(manifest.guard.unmatched, "deny");
  assert.equal(manifest.upstream.baseUrlEnv, "SHILUN_API_URL");
  assert.equal(manifest.upstream.repo, "fd-shilun");
  assert.equal(manifest.actions.length, 16);
  const roles = new Map(manifest.roles.map((r) => [r.id, r.actions]));
  assert.equal(roles.get("viewer").length, 7);
  assert.equal(roles.get("operator").length, 16);
  assert.ok(roles.get("viewer").includes("get-api-v1-gov-doctypes"));
  assert.ok(!roles.get("viewer").includes("post-api-v1-writing-projects"), "viewer 不应有写作项目写权限");
  assert.ok(roles.get("operator").includes("get-api-v1-gov-doctypes"));
  assert.ok(roles.get("operator").includes("post-api-v1-writing-projects"));
  assert.deepEqual(roles.get("admin"), ["*"]);
  const doctypesGet = manifest.actions.find((a) => a.name === "get-api-v1-gov-doctypes");
  assert.deepEqual({ method: doctypesGet.method, path: doctypesGet.path, kind: doctypesGet.kind }, { method: "GET", path: "/api/v1/gov/doctypes", kind: "read" });
  const projectsGet = manifest.actions.find((a) => a.name === "get-api-v1-writing-projects");
  assert.deepEqual({ method: projectsGet.method, path: projectsGet.path, kind: projectsGet.kind }, { method: "GET", path: "/api/v1/writing/projects", kind: "read" });
  const projectsPost = manifest.actions.find((a) => a.name === "post-api-v1-writing-projects");
  assert.deepEqual({ method: projectsPost.method, path: projectsPost.path, kind: projectsPost.kind }, { method: "POST", path: "/api/v1/writing/projects", kind: "create" });
});

test("shilun 策略模板：viewer/operator/admin 核心 39 条可直接落库，真实业务角色模板保留", () => {
  const out = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "plan", "--service", "shilun", "--json"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  const plan = JSON.parse(out.stdout);
  assert.equal(plan.currentMode, "enforce");
  assert.equal(plan.actions.length, 16);
  const core = plan.policyTemplates.filter((t) => SHILUN_CORE_ROLES.includes(t.role));
  assert.equal(core.length, SHILUN_CORE_POLICY_COUNT);
  const byRole = {};
  for (const t of core) byRole[t.role] = (byRole[t.role] || 0) + 1;
  assert.deepEqual(byRole, SHILUN_CORE_POLICY_BY_ROLE);
  const coreIds = new Set(core.map((t) => t.id));
  assert.ok(coreIds.has(SHILUN_VIEWER_POLICY_ID));
  assert.ok(coreIds.has(SHILUN_OPERATOR_WRITE_POLICY_ID));
  assert.ok(!coreIds.has("shilun-viewer-post-api-v1-writing-projects"), "viewer 不应生成写作项目写策略模板");
  for (const t of core) {
    assert.equal(t.effect, "allow");
    assert.equal(validatePolicy(t).ok, true, `${t.id} 必须可直接 POST /api/rbac/policies`);
  }
  // 真实业务角色模板同样保留（writer 10 / document_officer 10 / proofreader 8）。
  const businessCounts = {};
  for (const role of ["writer", "document_officer", "proofreader"]) {
    businessCounts[role] = plan.policyTemplates.filter((t) => t.role === role).length;
  }
  assert.deepEqual(businessCounts, { writer: 10, document_officer: 10, proofreader: 8 });
});

test("shilun 验收脚本锁定 A1/A2 端口、检查项与业务鉴权正交", () => {
  assert.deepEqual(SHILUN_DEFAULT_PORTS, { upstream: 8117, facet: 3183, proxy: 3199 });
  assert.equal(SHILUN_CORE_POLICY_COUNT, 39);
  assert.deepEqual(SHILUN_CORE_POLICY_BY_ROLE, { viewer: 7, operator: 16, admin: 16 });
  assert.equal(SHILUN_ACCEPTANCE_CHECKS.length, 13);
  assert.equal(SHILUN_VIEWER_POLICY_ID, "shilun-viewer-get-api-v1-gov-doctypes");
  assert.equal(SHILUN_OPERATOR_WRITE_POLICY_ID, "shilun-operator-post-api-v1-writing-projects");
  const script = fs.readFileSync(path.join(ROOT, "scripts/rbac-shilun-acceptance.mjs"), "utf8");
  for (const name of SHILUN_ACCEPTANCE_CHECKS) assert.ok(script.includes(name), `验收脚本缺少检查项：${name}`);
  assert.match(script, /fd_shilun_api\.main:app/);
  assert.match(script, /fd-shilun/);
  assert.match(script, /FD_SHILUN_DB/);
  assert.match(script, /FD_SHILUN_AUTH_DEV_TOKENS/);
  assert.match(script, /\/api\/v1\/gov\/doctypes/);
  assert.match(script, /\/api\/v1\/writing\/projects/);
  assert.match(script, /--mode", "shadow"/);
  assert.match(script, /teamId/);
  assert.match(script, /CREATE SCHEMA/);
  assert.match(script, /shadow-blocked-sl/);
  assert.match(script, /shadow-allowed-sl/);
  assert.match(script, /enforce-blocked-sl/);
  assert.match(script, /enforce-allowed-sl/);
  assert.match(script, /shilun-viewer-get-api-v1-gov-doctypes/);
  assert.match(script, /RBAC_IDENTITY_REQUIRED/);
  assert.match(script, /businessToken/);
  assert.match(script, /SHILUN_ENFORCE_ACCEPTANCE/);
});

test("A3：onboarding check 全绿且 enforce 覆盖 >= 9（含 shilun）", () => {
  const fdRoot = process.env.FD_REPOS_ROOT || (fs.existsSync("/Users/chengsishi/finddata") ? "/Users/chengsishi/finddata" : path.resolve(ROOT, "..")); // absolute-ok: local developer fallback to sibling repos; CI uses FD_REPOS_ROOT
  const hasShilunRepo = fs.existsSync(path.join(fdRoot, "fd-shilun"));
  const r = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "check", "--json", "--repos-root", fdRoot], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const out = JSON.parse(r.stdout);
  assert.equal(out.ok, true);
  assert.deepEqual(out.errors, []);
  assert.ok(out.services >= 20, `services=${out.services}`);
  assert.ok(out.totalActions >= 1016, `totalActions=${out.totalActions}`);
  const nonMissingShilunWarnings = out.warnings.filter((w) => w.startsWith("shilun.json:") && !/扫描仓库不存在|内部系统未配 scan/.test(w));
  assert.deepEqual(nonMissingShilunWarnings, []);
  const sl = out.rows.find((x) => x.service === "shilun");
  assert.ok(sl, "check 结果应包含 shilun");
  assert.equal(sl.ok, true);
  assert.equal(sl.mode, "enforce");
  assert.equal(sl.actions, 16);
  assert.deepEqual(sl.warnings.filter((w) => !/扫描仓库不存在|内部系统未配 scan/.test(String(w))), []);
  if (hasShilunRepo) {
    assert.equal(sl.scan.covered, 16);
    assert.equal(sl.scan.routes, 16);
    assert.deepEqual(sl.scan.uncoveredWrites, []);
    assert.deepEqual(sl.scan.staleActions, []);
  }

  // 全量清单（当前 22 份，>= 蓝图基线 20 份）中 enforce 覆盖至少 9 个且包含 shilun。
  const dir = path.join(ROOT, "rbac/services");
  const manifests = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
  const enforced = manifests.filter((m) => m.mode === "enforce" && m.rollout?.stage === "enforce" && m.identity?.require === true).map((m) => m.service);
  assert.ok(manifests.length >= 20, `manifests=${manifests.length}`);
  assert.ok(enforced.length >= 9, `enforce=${enforced.length}`);
  assert.ok(enforced.includes("shilun"), `enforce 覆盖缺少 shilun：${enforced.join(",")}`);
});