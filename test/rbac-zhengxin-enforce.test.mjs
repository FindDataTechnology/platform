// zhengxin 政心个人层状态写接口 enforce 契约（us-rbac-zhengxin-enforce A1/A2/A3）：
// 清单必须保持 enforce + 可信身份 + 21 动作（含 solution-ops/v1 运维只读面），
// viewer 10 / operator 20 / admin 21 共 51 条
// 核心策略模板可直接落库（viewer 无 judgment/prefs 写权限，operator 有），验收脚本锁定
// 8106/3182/3197 端口、shadow→enforce、个人层 SQLite 偏好真实落库证据
// （shadow viewer/operator 写生效、enforce viewer 403 且偏好不变、operator 200 且偏好更新）、
// 业务 Bearer 与 RBAC 身份正交、无凭证 401 与撤销恢复；onboarding check 全绿且
// enforce 覆盖 >= 8 个（含 zhengxin）。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { validatePolicy } from "../lib/rbac-decision.js";
import {
  ZHENGXIN_ACCEPTANCE_CHECKS,
  ZHENGXIN_CORE_POLICY_BY_ROLE,
  ZHENGXIN_CORE_POLICY_COUNT,
  ZHENGXIN_CORE_ROLES,
  ZHENGXIN_DEFAULT_PORTS,
  ZHENGXIN_OPERATOR_WRITE_POLICY_ID,
  ZHENGXIN_VIEWER_READ_POLICY_ID,
} from "../scripts/rbac-zhengxin-acceptance.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/services/zhengxin.json"), "utf8"));

test("zhengxin 清单处于 enforce 且 judgment prefs 写接口仅 operator/admin 可用", () => {
  assert.equal(manifest.schema, "rbac-service/v1");
  assert.equal(manifest.service, "zhengxin");
  assert.equal(manifest.kind, "external");
  assert.equal(manifest.mode, "enforce");
  assert.equal(manifest.rollout.stage, "enforce");
  assert.equal(manifest.identity.require, true);
  assert.equal(manifest.identity.audience, "zhengxin");
  assert.equal(manifest.guard.unmatched, "deny");
  assert.equal(manifest.upstream.baseUrlEnv, "ZHENGXIN_API_URL");
  assert.equal(manifest.upstream.repo, "fd-zhengxin");
  assert.equal(manifest.actions.length, 21);
  const roles = new Map(manifest.roles.map((r) => [r.id, r.actions]));
  assert.equal(roles.get("viewer").length, 10);
  assert.equal(roles.get("operator").length, 20);
  assert.deepEqual(roles.get("admin"), ["*"]);
  assert.equal(roles.get("researcher").length, 18);
  assert.equal(roles.get("card_editor").length, 11);
  assert.equal(roles.get("card_reviewer").length, 12);
  assert.ok(roles.get("viewer").includes("get-api-v1-me"), "viewer 应可读 /api/v1/me");
  assert.ok(roles.get("viewer").includes("get-api-v1-judgment-prefs"), "viewer 应可读 judgment/prefs");
  assert.ok(roles.get("viewer").includes("get-api-solution-gov-politics-ops"), "viewer 应可读 solution-ops 运维只读面");
  assert.ok(!roles.get("viewer").includes("put-api-v1-judgment-prefs"), "viewer 不应有 preference 写权限");
  assert.ok(roles.get("operator").includes("get-api-v1-judgment-prefs"));
  assert.ok(roles.get("operator").includes("put-api-v1-judgment-prefs"), "operator 应有 preference 写权限");
  assert.ok(roles.get("operator").includes("get-api-solution-gov-politics-ops"), "operator 应继承 solution-ops 只读面");
  const meGet = manifest.actions.find((a) => a.name === "get-api-v1-me");
  assert.deepEqual({ method: meGet.method, path: meGet.path, kind: meGet.kind }, { method: "GET", path: "/api/v1/me", kind: "read" });
  const prefsGet = manifest.actions.find((a) => a.name === "get-api-v1-judgment-prefs");
  assert.deepEqual({ method: prefsGet.method, path: prefsGet.path, kind: prefsGet.kind }, { method: "GET", path: "/api/v1/judgment/prefs", kind: "read" });
  const prefsPut = manifest.actions.find((a) => a.name === "put-api-v1-judgment-prefs");
  assert.deepEqual({ method: prefsPut.method, path: prefsPut.path, kind: prefsPut.kind }, { method: "PUT", path: "/api/v1/judgment/prefs", kind: "update" });
  const solutionOps = manifest.actions.find((a) => a.name === "get-api-solution-gov-politics-ops");
  assert.deepEqual({ method: solutionOps.method, path: solutionOps.path, kind: solutionOps.kind }, { method: "GET", path: "/api/solution/gov-politics/ops", kind: "read" });
});

test("zhengxin 策略模板：viewer/operator/admin 核心 51 条可直接落库，真实业务角色模板保留", () => {
  const out = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "plan", "--service", "zhengxin", "--json"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  const plan = JSON.parse(out.stdout);
  assert.equal(plan.currentMode, "enforce");
  assert.equal(plan.actions.length, 21);
  const core = plan.policyTemplates.filter((t) => ZHENGXIN_CORE_ROLES.includes(t.role));
  assert.equal(core.length, ZHENGXIN_CORE_POLICY_COUNT);
  const byRole = {};
  for (const t of core) byRole[t.role] = (byRole[t.role] || 0) + 1;
  assert.deepEqual(byRole, ZHENGXIN_CORE_POLICY_BY_ROLE);
  const coreIds = new Set(core.map((t) => t.id));
  assert.ok(coreIds.has(ZHENGXIN_VIEWER_READ_POLICY_ID));
  assert.ok(coreIds.has(ZHENGXIN_OPERATOR_WRITE_POLICY_ID));
  assert.ok(!coreIds.has("zhengxin-viewer-put-api-v1-judgment-prefs"), "viewer 不应生成 preference 写策略模板");
  for (const t of core) {
    assert.equal(t.effect, "allow");
    assert.equal(validatePolicy(t).ok, true, `${t.id} 必须可直接 POST /api/rbac/policies`);
  }
  // 真实业务角色模板同样保留（researcher 18 / card_editor 11 / card_reviewer 12）。
  const businessCounts = {};
  for (const role of ["researcher", "card_editor", "card_reviewer"]) {
    businessCounts[role] = plan.policyTemplates.filter((t) => t.role === role).length;
  }
  assert.deepEqual(businessCounts, { researcher: 18, card_editor: 11, card_reviewer: 12 });
});

test("zhengxin 验收脚本锁定 A1/A2 端口、检查项与业务鉴权正交", () => {
  assert.deepEqual(ZHENGXIN_DEFAULT_PORTS, { upstream: 8106, facet: 3182, proxy: 3197 });
  assert.equal(ZHENGXIN_CORE_POLICY_COUNT, 51);
  assert.deepEqual(ZHENGXIN_CORE_POLICY_BY_ROLE, { viewer: 10, operator: 20, admin: 21 });
  assert.equal(ZHENGXIN_ACCEPTANCE_CHECKS.length, 13);
  assert.equal(ZHENGXIN_VIEWER_READ_POLICY_ID, "zhengxin-viewer-get-api-v1-me");
  assert.equal(ZHENGXIN_OPERATOR_WRITE_POLICY_ID, "zhengxin-operator-put-api-v1-judgment-prefs");
  const script = fs.readFileSync(path.join(ROOT, "scripts/rbac-zhengxin-acceptance.mjs"), "utf8");
  for (const name of ZHENGXIN_ACCEPTANCE_CHECKS) assert.ok(script.includes(name), `验收脚本缺少检查项：${name}`);
  assert.match(script, /fd_zhengxin_api\.main:app/);
  assert.match(script, /fd-zhengxin/);
  assert.match(script, /FDZX__AUTH_DEV_TOKENS/);
  assert.match(script, /FDZX__DB/);
  assert.match(script, /\/api\/v1\/judgment\/prefs/);
  assert.match(script, /--mode", "shadow"/);
  assert.match(script, /teamId/);
  assert.match(script, /CREATE SCHEMA/);
  assert.match(script, /zhengxin-viewer-get-api-v1-me/);
  assert.match(script, /RBAC_IDENTITY_REQUIRED/);
  assert.match(script, /RBAC_DENIED/);
  assert.match(script, /businessToken/);
  assert.match(script, /ZHENGXIN_ENFORCE_ACCEPTANCE/);
});

test("A3：onboarding check 全绿且 enforce 覆盖 >= 8（含 zhengxin）", () => {
  const fdRoot = process.env.FD_REPOS_ROOT || path.resolve(ROOT, "..");
  const hasZhengxinRepo = fs.existsSync(path.join(fdRoot, "fd-zhengxin"));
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
  const zx = out.rows.find((x) => x.service === "zhengxin");
  assert.ok(zx, "check 结果应包含 zhengxin");
  assert.equal(zx.ok, true);
  assert.equal(zx.mode, "enforce");
  assert.equal(zx.actions, 21);
  if (hasZhengxinRepo) {
    assert.equal(zx.scan.covered, 21);
    assert.equal(zx.scan.routes, 21);
    assert.deepEqual(zx.scan.uncoveredWrites, []);
    assert.deepEqual(zx.scan.staleActions, []);
    assert.deepEqual(zx.warnings, []);
  }

  // 全量清单（当前 22 份，>= 蓝图基线 20 份）中 enforce 覆盖至少 8 个且包含 zhengxin。
  const dir = path.join(ROOT, "rbac/services");
  const manifests = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
  const enforced = manifests.filter((m) => m.mode === "enforce" && m.rollout?.stage === "enforce" && m.identity?.require === true).map((m) => m.service);
  assert.ok(manifests.length >= 20, `manifests=${manifests.length}`);
  assert.ok(enforced.length >= 8, `enforce=${enforced.length}`);
  assert.ok(enforced.includes("zhengxin"), `enforce 覆盖缺少 zhengxin：${enforced.join(",")}`);
});