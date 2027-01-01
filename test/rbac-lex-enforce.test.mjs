// lex 管理面套餐写接口 enforce 契约（us-rbac-lex-enforce A1）：
// 清单必须保持 enforce + 可信身份 + 68 动作，viewer/operator/admin 核心 172 条策略模板可直接落库，
// 验收脚本锁定 8145/3179/3214 端口、shadow→enforce、套餐名证据、无凭证 401 与撤销恢复。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { validatePolicy } from "../lib/rbac-decision.js";
import {
  LEX_ACCEPTANCE_CHECKS,
  LEX_CORE_POLICY_COUNT,
  LEX_CORE_ROLES,
  LEX_DEFAULT_PORTS,
  LEX_OPERATOR_WRITE_POLICY_ID,
  LEX_VIEWER_POLICY_ID,
} from "../scripts/rbac-lex-acceptance.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/services/lex.json"), "utf8"));

test("lex 清单处于 enforce 且套餐读写动作按角色隔离", () => {
  assert.equal(manifest.schema, "rbac-service/v1");
  assert.equal(manifest.service, "lex");
  assert.equal(manifest.kind, "external");
  assert.equal(manifest.mode, "enforce");
  assert.equal(manifest.rollout.stage, "enforce");
  assert.equal(manifest.identity.require, true);
  assert.equal(manifest.identity.audience, "lex");
  assert.equal(manifest.guard.unmatched, "deny");
  assert.equal(manifest.actions.length, 68);
  const roles = new Map(manifest.roles.map((r) => [r.id, r.actions]));
  assert.ok(roles.get("viewer").includes("get-api-admin-plans"));
  assert.ok(!roles.get("viewer").includes("put-api-admin-plans-code"), "viewer 不应有套餐写权限");
  assert.ok(roles.get("operator").includes("get-api-admin-plans"));
  assert.ok(roles.get("operator").includes("put-api-admin-plans-code"));
  assert.deepEqual(roles.get("admin"), ["*"]);
  const planPut = manifest.actions.find((a) => a.name === "put-api-admin-plans-code");
  assert.deepEqual({ method: planPut.method, path: planPut.path, kind: planPut.kind }, { method: "PUT", path: "/api/admin/plans/{code}", kind: "update" });
});

test("lex 策略模板：viewer/operator/admin 核心 172 条可直接落库", () => {
  const out = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "plan", "--service", "lex", "--json"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  const plan = JSON.parse(out.stdout);
  assert.equal(plan.currentMode, "enforce");
  assert.equal(plan.actions.length, 68);
  const core = plan.policyTemplates.filter((t) => LEX_CORE_ROLES.includes(t.role));
  assert.equal(core.length, LEX_CORE_POLICY_COUNT);
  const byRole = {};
  for (const t of core) byRole[t.role] = (byRole[t.role] || 0) + 1;
  assert.deepEqual(byRole, { viewer: 39, operator: 65, admin: 68 });
  const coreIds = new Set(core.map((t) => t.id));
  assert.ok(coreIds.has(LEX_VIEWER_POLICY_ID));
  assert.ok(coreIds.has(LEX_OPERATOR_WRITE_POLICY_ID));
  assert.ok(!coreIds.has("lex-viewer-put-api-admin-plans-code"), "viewer 不应生成套餐写策略模板");
  for (const t of core) {
    assert.equal(t.effect, "allow");
    assert.equal(validatePolicy(t).ok, true, `${t.id} 必须可直接 POST /api/rbac/policies`);
  }
  // 真实业务角色模板同样保留（customer 37 / esign_operator 50 / account_manager 45 / billing_operator 46）。
  const businessCounts = {};
  for (const role of ["customer", "esign_operator", "account_manager", "billing_operator"]) {
    businessCounts[role] = plan.policyTemplates.filter((t) => t.role === role).length;
  }
  assert.deepEqual(businessCounts, { customer: 37, esign_operator: 50, account_manager: 45, billing_operator: 46 });
});

test("lex 验收脚本锁定 A1 端口、检查项与套餐名证据", () => {
  assert.deepEqual(LEX_DEFAULT_PORTS, { upstream: 8145, facet: 3179, proxy: 3214 });
  assert.equal(LEX_ACCEPTANCE_CHECKS.length, 14);
  assert.equal(LEX_CORE_POLICY_COUNT, 172);
  assert.equal(LEX_VIEWER_POLICY_ID, "lex-viewer-get-api-admin-plans");
  assert.equal(LEX_OPERATOR_WRITE_POLICY_ID, "lex-operator-put-api-admin-plans-code");
  const script = fs.readFileSync(path.join(ROOT, "scripts/rbac-lex-acceptance.mjs"), "utf8");
  for (const name of LEX_ACCEPTANCE_CHECKS) assert.ok(script.includes(name), `验收脚本缺少检查项：${name}`);
  assert.match(script, /fd_lex_api\.main:app/);
  assert.match(script, /INTERNAL_API_TOKEN/);
  assert.match(script, /x-admin-token/);
  assert.match(script, /--mode", "shadow"/);
  assert.match(script, /teamId/);
  assert.match(script, /CREATE SCHEMA/);
  assert.match(script, /Shadow Operator/);
  assert.match(script, /Enforce OK/);
  assert.match(script, /admin credentials required/);
  assert.match(script, /lex-viewer-get-api-admin-plans/);
  assert.match(script, /RBAC_IDENTITY_\(REQUIRED\|INVALID\)/);
});