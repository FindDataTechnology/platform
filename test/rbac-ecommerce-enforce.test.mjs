// 电商店面 storefront enforce 契约（us-rbac-ecommerce-enforce A1/A2/A3）：
// 清单必须保持 enforce + 可信身份 + 74 动作，viewer/operator/admin 核心 173 条
// 策略模板可直接落库，验收脚本锁定 8130/3174/3209 端口、storefront 商家令牌二次鉴权、
// shadow→enforce、SHADOWBLK/ENFBLK/ENFOK 券落库证据、两层鉴权正交与撤销恢复，
// 以及全部服务清单 onboarding check。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { validatePolicy } from "../lib/rbac-decision.js";
import {
  ECOMMERCE_ACCEPTANCE_CHECKS,
  ECOMMERCE_CORE_POLICY_BY_ROLE,
  ECOMMERCE_CORE_POLICY_COUNT,
  ECOMMERCE_CORE_ROLES,
  ECOMMERCE_DEFAULT_PORTS,
  ECOMMERCE_OPERATOR_WRITE_POLICY_ID,
  ECOMMERCE_VIEWER_POLICY_ID,
} from "../scripts/rbac-ecommerce-acceptance.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/services/ecommerce.json"), "utf8"));

test("ecommerce 清单处于 enforce 且券读写动作按角色隔离", () => {
  assert.equal(manifest.schema, "rbac-service/v1");
  assert.equal(manifest.service, "ecommerce");
  assert.equal(manifest.kind, "external");
  assert.equal(manifest.mode, "enforce");
  assert.equal(manifest.rollout.stage, "enforce");
  assert.equal(manifest.identity.require, true);
  assert.equal(manifest.identity.audience, "ecommerce");
  assert.equal(manifest.upstream.repo, "fd-erp-vertical-api");
  assert.equal(manifest.guard.unmatched, "deny");
  assert.equal(manifest.actions.length, 74);
  const roles = new Map(manifest.roles.map((r) => [r.id, r.actions]));
  assert.ok(roles.get("viewer").includes("get-shop-tenant-products"));
  assert.ok(roles.get("viewer").includes("get-shop-tenant-merchant-coupons"));
  assert.ok(!roles.get("viewer").includes("post-shop-tenant-merchant-coupons"), "viewer 不应有建券权限");
  assert.ok(roles.get("operator").includes("get-shop-tenant-products"));
  assert.ok(roles.get("operator").includes("post-shop-tenant-merchant-coupons"));
  assert.deepEqual(roles.get("admin"), ["*"]);
  const getProducts = manifest.actions.find((a) => a.name === "get-shop-tenant-products");
  assert.deepEqual({ method: getProducts.method, path: getProducts.path, kind: getProducts.kind }, { method: "GET", path: "/shop/{tenant}/products", kind: "read" });
  const postCoupons = manifest.actions.find((a) => a.name === "post-shop-tenant-merchant-coupons");
  assert.deepEqual({ method: postCoupons.method, path: postCoupons.path, kind: postCoupons.kind }, { method: "POST", path: "/shop/{tenant}/merchant/coupons", kind: "create" });
});

test("ecommerce 策略模板：viewer/operator/admin 核心 173 条可直接落库", () => {
  const out = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "plan", "--service", "ecommerce", "--json"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  const plan = JSON.parse(out.stdout);
  assert.equal(plan.currentMode, "enforce");
  assert.equal(plan.actions.length, 74);
  const core = plan.policyTemplates.filter((t) => ECOMMERCE_CORE_ROLES.includes(t.role));
  assert.equal(core.length, ECOMMERCE_CORE_POLICY_COUNT);
  const byRole = {};
  for (const t of core) byRole[t.role] = (byRole[t.role] || 0) + 1;
  assert.deepEqual(byRole, ECOMMERCE_CORE_POLICY_BY_ROLE);
  const coreIds = new Set(core.map((t) => t.id));
  assert.ok(coreIds.has(ECOMMERCE_VIEWER_POLICY_ID));
  assert.ok(coreIds.has(ECOMMERCE_OPERATOR_WRITE_POLICY_ID));
  assert.ok(!coreIds.has("ecommerce-viewer-post-shop-tenant-merchant-coupons"), "viewer 不应生成建券策略模板");
  for (const t of core) {
    assert.equal(t.effect, "allow");
    assert.equal(validatePolicy(t).ok, true, `${t.id} 必须可直接 POST /api/rbac/policies`);
  }
  // 真实业务角色模板同样保留（shopper / customer_service / warehouse_clerk / store_manager）。
  const businessCounts = {};
  for (const role of ["shopper", "customer_service", "warehouse_clerk", "store_manager"]) {
    businessCounts[role] = plan.policyTemplates.filter((t) => t.role === role).length;
  }
  assert.ok(businessCounts.shopper > 0 && businessCounts.customer_service > 0 && businessCounts.warehouse_clerk > 0 && businessCounts.store_manager > 0);
});

test("ecommerce 验收脚本锁定 A1/A2 端口、检查项与商家令牌正交证据", () => {
  assert.deepEqual(ECOMMERCE_DEFAULT_PORTS, { upstream: 8130, facet: 3174, proxy: 3209 });
  assert.equal(ECOMMERCE_ACCEPTANCE_CHECKS.length, 18);
  assert.equal(ECOMMERCE_CORE_POLICY_COUNT, 173);
  assert.equal(ECOMMERCE_VIEWER_POLICY_ID, "ecommerce-viewer-get-shop-tenant-products");
  assert.equal(ECOMMERCE_OPERATOR_WRITE_POLICY_ID, "ecommerce-operator-post-shop-tenant-merchant-coupons");
  const script = fs.readFileSync(path.join(ROOT, "scripts/rbac-ecommerce-acceptance.mjs"), "utf8");
  for (const name of ECOMMERCE_ACCEPTANCE_CHECKS) assert.ok(script.includes(name), `验收脚本缺少检查项：${name}`);
  assert.match(script, /fd-erp-vertical-api/);
  assert.match(script, /erp_rbac_pilot/);
  assert.match(script, /ERP_RETAIL_CHANNEL/);
  assert.match(script, /storefront/);
  assert.match(script, /ERP_MERCHANT_TOKEN/);
  assert.match(script, /X-ERP-Merchant-Token/i);
  assert.match(script, /--mode", "shadow"/);
  assert.match(script, /SHADOWBLK/);
  assert.match(script, /ENFBLK/);
  assert.match(script, /ENFOK/);
  assert.match(script, /ecommerce-viewer-get-shop-tenant-products/);
  assert.match(script, /RBAC_DENIED/);
  assert.match(script, /RBAC_IDENTITY_\(REQUIRED\|INVALID\)/);
  assert.match(script, /AUTH_REQUIRED/);
  assert.match(script, /RBAC_ONBOARDING_CHECK|rbac-onboarding\.mjs/);
  assert.match(script, /--manifest", "rbac\/services\/ecommerce\.json"/);
  // 岗位声明保存期对拍要求归属团队：验收脚本必须带 teamId 与团队授权，否则策略落库 400。
  assert.match(script, /body\.teamId = TEAM_ID/);
  assert.match(script, /TEAM_GRANT_POLICY_ID/);
  assert.match(script, /teamId: TEAM_ID/);
  // 策略面落 tide 库独立 schema，避免污染共享策略并可并发复跑。
  assert.match(script, /ecommerce_acceptance/);
  assert.match(script, /schemaPgUrl/);
  assert.match(script, /DROP SCHEMA IF EXISTS/);
});

test("A3：全部服务清单 onboarding check 通过且 enforce 覆盖含 ecommerce", () => {
  const out = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "check", "--json"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  const summary = JSON.parse(out.stdout);
  assert.equal(summary.ok, true);
  assert.ok(summary.services >= 20, `services=${summary.services}`);
  assert.ok(summary.totalActions >= 1016, `actions=${summary.totalActions}`);
  assert.deepEqual(summary.errors, []);
  // 允许两类环境性告警：本机未检出的扫描仓、内部系统未配 scan（facet-host 由 wire-gen 守护，见 rbac-host-wire.test.mjs）。
  const nonMissingWarnings = (summary.warnings || []).filter((w) => !/扫描仓库不存在|内部系统未配 scan/.test(String(w)));
  assert.deepEqual(nonMissingWarnings, [], "除环境性告警（缺兄弟仓扫描、内部系统未配 scan）外的告警必须为 0");
  const enforce = (summary.rows || []).filter((r) => r.mode === "enforce").map((r) => r.service);
  assert.ok(enforce.length >= 11, `enforce=${enforce.length}`);
  assert.ok(enforce.includes("ecommerce"), "enforce 覆盖必须含 ecommerce");
  const ecommerceRow = summary.rows.find((r) => r.service === "ecommerce");
  assert.equal(ecommerceRow.mode, "enforce");
  assert.equal(ecommerceRow.actions, 74);
  assert.equal(ecommerceRow.ok, true);
});