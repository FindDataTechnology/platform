// paper-trading 账户接口 enforce 契约（us-rbac-paper-trading-enforce A1）：
// 清单必须保持 enforce + 可信身份 + 43 动作，viewer/operator/admin 核心 102 条
// 策略模板可直接落库，验收脚本锁定 8144/3178/3213 端口、alembic 迁移 + pilot JWT、
// 隔离 schema + 团队授权、shadow→enforce、enf-blk/enf-ok 落库证据、JWT 鉴权正交与撤销恢复。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { validatePolicy } from "../lib/rbac-decision.js";
import {
  PAPER_TRADING_ACCEPTANCE_CHECKS,
  PAPER_TRADING_CORE_POLICY_COUNT,
  PAPER_TRADING_CORE_ROLES,
  PAPER_TRADING_DEFAULT_PORTS,
  PAPER_TRADING_OPERATOR_WRITE_POLICY_ID,
  PAPER_TRADING_TEAM_GRANT_POLICY_ID,
  PAPER_TRADING_TEAM_ID,
  PAPER_TRADING_VIEWER_POLICY_ID,
} from "../scripts/rbac-paper-trading-acceptance.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/services/paper-trading.json"), "utf8"));

test("paper-trading 清单处于 enforce 且账户读写动作按角色隔离", () => {
  assert.equal(manifest.schema, "rbac-service/v1");
  assert.equal(manifest.service, "paper-trading");
  assert.equal(manifest.kind, "external");
  assert.equal(manifest.mode, "enforce");
  assert.equal(manifest.rollout.stage, "enforce");
  assert.equal(manifest.identity.require, true);
  assert.equal(manifest.identity.audience, "paper-trading");
  assert.equal(manifest.guard.unmatched, "deny");
  assert.equal(manifest.actions.length, 43);
  const roles = new Map(manifest.roles.map((r) => [r.id, r.actions]));
  assert.ok(roles.get("viewer").includes("get-api-v1-accounts"));
  assert.ok(!roles.get("viewer").includes("post-api-v1-accounts"), "viewer 不应有建账户权限");
  assert.ok(roles.get("operator").includes("get-api-v1-accounts"));
  assert.ok(roles.get("operator").includes("post-api-v1-accounts"));
  assert.deepEqual(roles.get("admin"), ["*"]);
  const getAccounts = manifest.actions.find((a) => a.name === "get-api-v1-accounts");
  assert.deepEqual({ method: getAccounts.method, path: getAccounts.path, kind: getAccounts.kind }, { method: "GET", path: "/api/v1/accounts", kind: "read" });
  const postAccounts = manifest.actions.find((a) => a.name === "post-api-v1-accounts");
  assert.deepEqual({ method: postAccounts.method, path: postAccounts.path, kind: postAccounts.kind }, { method: "POST", path: "/api/v1/accounts", kind: "create" });
});

test("paper-trading 策略模板：viewer/operator/admin 核心 102 条可直接落库", () => {
  const out = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "plan", "--service", "paper-trading", "--json"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  const plan = JSON.parse(out.stdout);
  assert.equal(plan.currentMode, "enforce");
  assert.equal(plan.actions.length, 43);
  const core = plan.policyTemplates.filter((t) => PAPER_TRADING_CORE_ROLES.includes(t.role));
  assert.equal(core.length, PAPER_TRADING_CORE_POLICY_COUNT);
  const byRole = {};
  for (const t of core) byRole[t.role] = (byRole[t.role] || 0) + 1;
  assert.deepEqual(byRole, { viewer: 21, operator: 38, admin: 43 });
  const coreIds = new Set(core.map((t) => t.id));
  assert.ok(coreIds.has(PAPER_TRADING_VIEWER_POLICY_ID));
  assert.ok(coreIds.has(PAPER_TRADING_OPERATOR_WRITE_POLICY_ID));
  assert.ok(!coreIds.has("paper-trading-viewer-post-api-v1-accounts"), "viewer 不应生成建账户策略模板");
  assert.ok(!coreIds.has("paper-trading-operator-delete-api-v1-orders-order-id"), "operator 不应生成删除订单策略模板");
  for (const t of core) {
    assert.equal(t.effect, "allow");
    assert.equal(validatePolicy(t).ok, true, `${t.id} 必须可直接 POST /api/rbac/policies`);
  }
  // 真实业务角色模板同样保留（trader 34 / strategy_researcher 29 / account_admin 29）。
  const businessCounts = {};
  for (const role of ["trader", "strategy_researcher", "account_admin"]) {
    businessCounts[role] = plan.policyTemplates.filter((t) => t.role === role).length;
  }
  assert.deepEqual(businessCounts, { trader: 34, strategy_researcher: 29, account_admin: 29 });
});

test("paper-trading 验收脚本锁定 A1 端口、检查项与 JWT 鉴权正交证据", () => {
  assert.deepEqual(PAPER_TRADING_DEFAULT_PORTS, { upstream: 8144, facet: 3178, proxy: 3213 });
  assert.equal(PAPER_TRADING_ACCEPTANCE_CHECKS.length, 15);
  assert.equal(PAPER_TRADING_CORE_POLICY_COUNT, 102);
  assert.equal(PAPER_TRADING_TEAM_ID, "paper-trading-acceptance");
  assert.equal(PAPER_TRADING_TEAM_GRANT_POLICY_ID, "paper-trading-acceptance-team-grant");
  assert.equal(PAPER_TRADING_VIEWER_POLICY_ID, "paper-trading-viewer-get-api-v1-accounts");
  assert.equal(PAPER_TRADING_OPERATOR_WRITE_POLICY_ID, "paper-trading-operator-post-api-v1-accounts");
  const script = fs.readFileSync(path.join(ROOT, "scripts/rbac-paper-trading-acceptance.mjs"), "utf8");
  for (const name of PAPER_TRADING_ACCEPTANCE_CHECKS) assert.ok(script.includes(name), `验收脚本缺少检查项：${name}`);
  assert.match(script, /fd_paper_trading\.main:app/);
  assert.match(script, /fd-paper-trading/);
  assert.match(script, /alembic/);
  assert.match(script, /\/api\/v1\/auth\/register/);
  assert.match(script, /\/api\/v1\/auth\/login/);
  assert.match(script, /--mode", "shadow"/);
  assert.match(script, /shadow-blk/);
  assert.match(script, /enf-blk/);
  assert.match(script, /enf-ok/);
  assert.match(script, /paper-trading-viewer-get-api-v1-accounts/);
  assert.match(script, /"code":"unauthorized"/);
  assert.match(script, /RBAC_IDENTITY_\(REQUIRED\|INVALID\)/);
  // 当前 main 的岗位继承约束：隔离 schema 不污染共享策略，岗位声明与身份令牌都带团队。
  assert.match(script, /paper_trading_acceptance/);
  assert.match(script, /upsertTeamGrant/);
  assert.match(script, /teamId: RBAC_TEAM/);
  assert.match(script, /DROP SCHEMA IF EXISTS/);
});