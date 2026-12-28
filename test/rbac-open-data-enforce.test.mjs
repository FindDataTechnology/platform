// open-data 控制面 scope 接口 enforce 契约（us-rbac-open-data-control-enforce A1）：
// 清单必须保持 enforce + 可信身份 + 9 条 scope/edge 动作，viewer/operator/admin 核心 18 条
// 策略模板可直接落库，验收脚本锁定 8141/3175/3210 端口、shadow→enforce、挂载落库证据、
// SCOPE_API_TOKEN 业务 Bearer 正交与撤销恢复，并按岗位继承约束使用隔离 schema + 团队授权。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { validatePolicy } from "../lib/rbac-decision.js";
import {
  OPEN_DATA_ACCEPTANCE_CHECKS,
  OPEN_DATA_CORE_POLICY_COUNT,
  OPEN_DATA_CORE_ROLES,
  OPEN_DATA_DEFAULT_PORTS,
  OPEN_DATA_OPERATOR_WRITE_POLICY_ID,
  OPEN_DATA_VIEWER_POLICY_ID,
} from "../scripts/rbac-open-data-acceptance.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/services/open-data-control.json"), "utf8"));

test("open-data-control 清单处于 enforce 且 scope 读写动作按角色隔离", () => {
  assert.equal(manifest.schema, "rbac-service/v1");
  assert.equal(manifest.service, "open-data-control");
  assert.equal(manifest.kind, "external");
  assert.equal(manifest.mode, "enforce");
  assert.equal(manifest.rollout.stage, "enforce");
  assert.equal(manifest.identity.require, true);
  assert.equal(manifest.identity.audience, "open-data-control");
  assert.equal(manifest.guard.unmatched, "deny");
  assert.equal(manifest.actions.length, 9);
  const roles = new Map(manifest.roles.map((r) => [r.id, r.actions]));
  assert.deepEqual(roles.get("viewer"), ["get-scopes"]);
  assert.ok(roles.get("operator").includes("get-scopes"));
  assert.ok(roles.get("operator").includes("post-scopes"));
  assert.ok(!roles.get("operator").includes("delete-scopes-name"), "operator 不应有删除权限");
  assert.deepEqual(roles.get("admin"), ["*"]);
  const postScopes = manifest.actions.find((a) => a.name === "post-scopes");
  assert.deepEqual({ method: postScopes.method, path: postScopes.path, kind: postScopes.kind }, { method: "POST", path: "/scopes", kind: "create" });
  const getScopes = manifest.actions.find((a) => a.name === "get-scopes");
  assert.deepEqual({ method: getScopes.method, path: getScopes.path, kind: getScopes.kind }, { method: "GET", path: "/scopes", kind: "read" });
});

test("open-data-control 策略模板：viewer/operator/admin 核心 18 条可直接落库", () => {
  const out = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "plan", "--service", "open-data-control", "--json"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  const plan = JSON.parse(out.stdout);
  assert.equal(plan.currentMode, "enforce");
  assert.equal(plan.actions.length, 9);
  const core = plan.policyTemplates.filter((t) => OPEN_DATA_CORE_ROLES.includes(t.role));
  assert.equal(core.length, OPEN_DATA_CORE_POLICY_COUNT);
  const byRole = {};
  for (const t of core) byRole[t.role] = (byRole[t.role] || 0) + 1;
  assert.deepEqual(byRole, { viewer: 1, operator: 8, admin: 9 });
  const coreIds = new Set(core.map((t) => t.id));
  assert.ok(coreIds.has(OPEN_DATA_VIEWER_POLICY_ID));
  assert.ok(coreIds.has(OPEN_DATA_OPERATOR_WRITE_POLICY_ID));
  assert.ok(!coreIds.has("open-data-control-viewer-post-scopes"), "viewer 不应生成建 scope 策略模板");
  for (const t of core) {
    assert.equal(t.effect, "allow");
    assert.equal(validatePolicy(t).ok, true, `${t.id} 必须可直接 POST /api/rbac/policies`);
  }
  // 真实业务角色模板同样保留（scope_manager 4 / indicator_publisher 3 / edge_operator 4）。
  const businessCounts = {};
  for (const role of ["scope_manager", "indicator_publisher", "edge_operator"]) {
    businessCounts[role] = plan.policyTemplates.filter((t) => t.role === role).length;
  }
  assert.deepEqual(businessCounts, { scope_manager: 4, indicator_publisher: 3, edge_operator: 4 });
});

test("open-data 验收脚本锁定 A1 端口、检查项与 SCOPE_API_TOKEN 正交证据", () => {
  assert.deepEqual(OPEN_DATA_DEFAULT_PORTS, { upstream: 8141, facet: 3175, proxy: 3210 });
  assert.equal(OPEN_DATA_ACCEPTANCE_CHECKS.length, 15);
  assert.equal(OPEN_DATA_CORE_POLICY_COUNT, 18);
  assert.equal(OPEN_DATA_VIEWER_POLICY_ID, "open-data-control-viewer-get-scopes");
  assert.equal(OPEN_DATA_OPERATOR_WRITE_POLICY_ID, "open-data-control-operator-post-scopes");
  const script = fs.readFileSync(path.join(ROOT, "scripts/rbac-open-data-acceptance.mjs"), "utf8");
  for (const name of OPEN_DATA_ACCEPTANCE_CHECKS) assert.ok(script.includes(name), `验收脚本缺少检查项：${name}`);
  assert.match(script, /fd-open-data-mcp/);
  assert.match(script, /SCOPE_API_TOKEN/);
  assert.match(script, /--mode", "shadow"/);
  assert.match(script, /shadow-blk/);
  assert.match(script, /enf-blk/);
  assert.match(script, /enf-ok/);
  assert.match(script, /open-data-control-viewer-get-scopes/);
  assert.match(script, /OPEN_DATA_OPERATOR_WRITE_POLICY_ID/);
  assert.match(script, /"error":"unauthorized"/);
  assert.match(script, /TEST_IND/);
  assert.match(OPEN_DATA_ACCEPTANCE_CHECKS[13], /operator/);
  assert.match(OPEN_DATA_ACCEPTANCE_CHECKS[14], /operator/);
  // 岗位声明必须落在团队授权内（us-rbac-role-inheritance A2）：脚本落团队授权、
  // 策略带 teamId 归一化、签发凭证带 teamId，并将策略隔离到独立 schema 结束后 drop。
  assert.match(script, /RBAC_TEAM/);
  assert.match(script, /teamId/);
  assert.match(script, /CREATE SCHEMA/);
  assert.match(script, /DROP SCHEMA IF EXISTS/);
  assert.match(script, /open_data_acceptance/);
});