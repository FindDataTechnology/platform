// wanxing Express facade enforce 契约（us-rbac-wanxing-enforce A1）：
// 清单必须保持 enforce + 可信身份 + 86 动作，viewer/operator/admin 核心 212 条策略模板可直接落库，
// 验收脚本锁定 8143/3177/3212 端口、shadow→enforce、上游身份闸 403、两层鉴权正交与撤销恢复。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { validatePolicy } from "../lib/rbac-decision.js";
import {
  WANXING_ACCEPTANCE_CHECKS,
  WANXING_CORE_POLICY_BY_ROLE,
  WANXING_CORE_POLICY_COUNT,
  WANXING_CORE_ROLES,
  WANXING_DEFAULT_PORTS,
  WANXING_OPERATOR_WRITE_POLICY_ID,
  WANXING_VIEWER_POLICY_ID,
} from "../scripts/rbac-wanxing-acceptance.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/services/wanxing.json"), "utf8"));

test("wanxing 清单处于 enforce 且 status 读 / console 写动作按角色隔离", () => {
  assert.equal(manifest.schema, "rbac-service/v1");
  assert.equal(manifest.service, "wanxing");
  assert.equal(manifest.kind, "external");
  assert.equal(manifest.mode, "enforce");
  assert.equal(manifest.rollout.stage, "enforce");
  assert.equal(manifest.identity.require, true);
  assert.equal(manifest.identity.audience, "wanxing");
  assert.equal(manifest.guard.unmatched, "deny");
  assert.equal(manifest.upstream.baseUrlEnv, "WANXING_API_URL");
  assert.equal(manifest.actions.length, 86);
  assert.deepEqual(
    manifest.roles.map((r) => r.id),
    ["viewer", "operator", "admin", "console_member", "deployment_operator", "agent_builder", "plan_admin"],
  );
  const roles = new Map(manifest.roles.map((r) => [r.id, r.actions]));
  assert.equal(roles.get("viewer").length, 45);
  assert.equal(roles.get("operator").length, 81);
  assert.ok(roles.get("viewer").includes("get-api-wanxing-v1-status"));
  assert.ok(roles.get("viewer").includes("get-api-wanxing-v1-console-collections"));
  assert.ok(!roles.get("viewer").includes("post-api-wanxing-v1-console-collections"), "viewer 不应有控制台集合写权限");
  assert.ok(roles.get("operator").includes("get-api-wanxing-v1-status"));
  assert.ok(roles.get("operator").includes("post-api-wanxing-v1-console-collections"));
  assert.deepEqual(roles.get("admin"), ["*"]);
  const statusGet = manifest.actions.find((a) => a.name === "get-api-wanxing-v1-status");
  assert.deepEqual({ method: statusGet.method, path: statusGet.path, kind: statusGet.kind }, { method: "GET", path: "/api/wanxing/v1/status", kind: "read" });
  const collectionsPost = manifest.actions.find((a) => a.name === "post-api-wanxing-v1-console-collections");
  assert.deepEqual({ method: collectionsPost.method, path: collectionsPost.path, kind: collectionsPost.kind }, { method: "POST", path: "/api/wanxing/v1/console/collections", kind: "create" });
});

test("wanxing 策略模板：viewer/operator/admin 核心 212 条可直接落库，真实业务角色模板保留", () => {
  const out = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "plan", "--service", "wanxing", "--json"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  const plan = JSON.parse(out.stdout);
  assert.equal(plan.currentMode, "enforce");
  assert.equal(plan.actions.length, 86);
  const core = plan.policyTemplates.filter((t) => WANXING_CORE_ROLES.includes(t.role));
  assert.equal(core.length, WANXING_CORE_POLICY_COUNT);
  const byRole = {};
  for (const t of core) byRole[t.role] = (byRole[t.role] || 0) + 1;
  assert.deepEqual(byRole, WANXING_CORE_POLICY_BY_ROLE);
  const coreIds = new Set(core.map((t) => t.id));
  assert.ok(coreIds.has(WANXING_VIEWER_POLICY_ID));
  assert.ok(coreIds.has(WANXING_OPERATOR_WRITE_POLICY_ID));
  assert.ok(!coreIds.has("wanxing-viewer-post-api-wanxing-v1-console-collections"), "viewer 不应生成控制台写策略模板");
  for (const t of core) {
    assert.equal(t.effect, "allow");
    assert.equal(validatePolicy(t).ok, true, `${t.id} 必须可直接 POST /api/rbac/policies`);
  }
  // 真实业务角色模板同样保留（console_member 67 / deployment_operator 66 / agent_builder 61 / plan_admin 51）。
  const businessCounts = {};
  for (const role of ["console_member", "deployment_operator", "agent_builder", "plan_admin"]) {
    businessCounts[role] = plan.policyTemplates.filter((t) => t.role === role).length;
  }
  assert.deepEqual(businessCounts, { console_member: 67, deployment_operator: 66, agent_builder: 61, plan_admin: 51 });
});

test("wanxing 验收脚本锁定 A1 端口、检查项与上游身份闸边界", () => {
  assert.deepEqual(WANXING_DEFAULT_PORTS, { upstream: 8143, facet: 3177, proxy: 3212 });
  assert.equal(WANXING_CORE_POLICY_COUNT, 212);
  assert.deepEqual(WANXING_CORE_POLICY_BY_ROLE, { viewer: 45, operator: 81, admin: 86 });
  assert.equal(WANXING_ACCEPTANCE_CHECKS.length, 11);
  assert.equal(WANXING_VIEWER_POLICY_ID, "wanxing-viewer-get-api-wanxing-v1-status");
  assert.equal(WANXING_OPERATOR_WRITE_POLICY_ID, "wanxing-operator-post-api-wanxing-v1-console-collections");
  const script = fs.readFileSync(path.join(ROOT, "scripts/rbac-wanxing-acceptance.mjs"), "utf8");
  for (const name of WANXING_ACCEPTANCE_CHECKS) assert.ok(script.includes(name), `验收脚本缺少检查项：${name}`);
  assert.match(script, /services\/wanxing-facade\/index\.js/);
  assert.match(script, /WANXING_CONSOLE_TOKEN/);
  assert.match(script, /WANXING_PORT/);
  assert.match(script, /--mode", "shadow"/);
  assert.match(script, /the ops token carries no identity/);
  assert.match(script, /console credential or verified identity required/);
  assert.match(script, /BLOCKED\(needs-environment\)/);
  assert.match(script, /wanxing-viewer-get-api-wanxing-v1-status/);
  assert.match(script, /WANXING_ENFORCE_ACCEPTANCE/);
});