// wire 公开联系表单写接口 enforce 契约（us-rbac-wire-enforce A1）：
// 清单必须保持 enforce + 可信身份 + 285 动作，viewer/operator/admin 核心 670 条
// 策略模板可直接落库，验收脚本锁定 8146/3180/3215 端口、shadow→enforce、
// contact_messages 落库证据（SHADOW-BLK/SHADOW-OK/ENF-BLK/ENF-OK）、无凭证 401 与撤销恢复。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { validatePolicy } from "../lib/rbac-decision.js";
import {
  WIRE_ACCEPTANCE_CHECKS,
  WIRE_CORE_POLICY_COUNT,
  WIRE_CORE_ROLES,
  WIRE_DEFAULT_PORTS,
  WIRE_OPERATOR_WRITE_POLICY_ID,
  WIRE_VIEWER_POLICY_ID,
} from "../scripts/rbac-wire-acceptance.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/services/wire.json"), "utf8"));

test("wire 清单处于 enforce 且 plans 读与联系表单写按角色隔离", () => {
  assert.equal(manifest.schema, "rbac-service/v1");
  assert.equal(manifest.service, "wire");
  assert.equal(manifest.kind, "external");
  assert.equal(manifest.mode, "enforce");
  assert.equal(manifest.rollout.stage, "enforce");
  assert.equal(manifest.identity.require, true);
  assert.equal(manifest.identity.audience, "wire");
  assert.equal(manifest.guard.unmatched, "deny");
  assert.equal(manifest.actions.length, 285);
  const roles = new Map(manifest.roles.map((r) => [r.id, r.actions]));
  assert.ok(roles.get("viewer").includes("get-api-v1-plans"));
  assert.ok(!roles.get("viewer").includes("post-api-v1-contact"), "viewer 不应有联系表单写权限");
  assert.ok(roles.get("operator").includes("get-api-v1-plans"));
  assert.ok(roles.get("operator").includes("post-api-v1-contact"));
  assert.deepEqual(roles.get("admin"), ["*"]);
  const plans = manifest.actions.find((a) => a.name === "get-api-v1-plans");
  assert.deepEqual({ method: plans.method, path: plans.path, kind: plans.kind }, { method: "GET", path: "/api/v1/plans", kind: "read" });
  const contact = manifest.actions.find((a) => a.name === "post-api-v1-contact");
  assert.deepEqual({ method: contact.method, path: contact.path, kind: contact.kind }, { method: "POST", path: "/api/v1/contact", kind: "create" });
});

test("wire 策略模板：viewer/operator/admin 核心 670 条可直接落库", () => {
  const out = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "plan", "--service", "wire", "--json"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  const plan = JSON.parse(out.stdout);
  assert.equal(plan.currentMode, "enforce");
  assert.equal(plan.actions.length, 285);
  const core = plan.policyTemplates.filter((t) => WIRE_CORE_ROLES.includes(t.role));
  assert.equal(core.length, WIRE_CORE_POLICY_COUNT);
  const byRole = {};
  for (const t of core) byRole[t.role] = (byRole[t.role] || 0) + 1;
  assert.deepEqual(byRole, { viewer: 123, operator: 262, admin: 285 });
  const coreIds = new Set(core.map((t) => t.id));
  assert.ok(coreIds.has(WIRE_VIEWER_POLICY_ID));
  assert.ok(coreIds.has(WIRE_OPERATOR_WRITE_POLICY_ID));
  assert.ok(!coreIds.has("wire-viewer-post-api-v1-contact"), "viewer 不应生成联系表单写策略模板");
  for (const t of core) {
    assert.equal(t.effect, "allow");
    assert.equal(validatePolicy(t).ok, true, `${t.id} 必须可直接 POST /api/rbac/policies`);
  }
  // 真实业务角色模板同样保留（workspace_admin 150 / data_engineer 128 / data_analyst 127 /
  // market_publisher 47 / connector_operator 43，共 495 条）。
  const businessCounts = {};
  for (const role of ["workspace_admin", "data_engineer", "data_analyst", "market_publisher", "connector_operator"]) {
    businessCounts[role] = plan.policyTemplates.filter((t) => t.role === role).length;
  }
  assert.deepEqual(businessCounts, { workspace_admin: 150, data_engineer: 128, data_analyst: 127, market_publisher: 47, connector_operator: 43 });
});

test("wire 验收脚本锁定 A1 端口、检查项与 contact_messages 落库证据", () => {
  assert.deepEqual(WIRE_DEFAULT_PORTS, { upstream: 8146, facet: 3180, proxy: 3215 });
  assert.equal(WIRE_ACCEPTANCE_CHECKS.length, 12);
  assert.equal(WIRE_CORE_POLICY_COUNT, 670);
  assert.equal(WIRE_VIEWER_POLICY_ID, "wire-viewer-get-api-v1-plans");
  assert.equal(WIRE_OPERATOR_WRITE_POLICY_ID, "wire-operator-post-api-v1-contact");
  const script = fs.readFileSync(path.join(ROOT, "scripts/rbac-wire-acceptance.mjs"), "utf8");
  for (const name of WIRE_ACCEPTANCE_CHECKS) assert.ok(script.includes(name), `验收脚本缺少检查项：${name}`);
  assert.match(script, /fd_wire_api\.app:app/);
  assert.match(script, /fd-wire/);
  assert.match(script, /--mode", "shadow"/);
  assert.match(script, /teamId/);
  assert.match(script, /CREATE SCHEMA/);
  assert.match(script, /SHADOW-BLK/);
  assert.match(script, /SHADOW-OK/);
  assert.match(script, /ENF-BLK/);
  assert.match(script, /ENF-OK/);
  assert.match(script, /contact_messages/);
  assert.match(script, /wire-viewer-get-api-v1-plans/);
  assert.match(script, /RBAC_IDENTITY_\(REQUIRED\|INVALID\)/);
});