// ── 领域服务真实业务角色契约：每个外部/领域清单都要有岗位化角色（不只是 viewer/operator/admin）──
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeServiceManifest, validateServiceManifest, manifestPolicyTemplates } from "../lib/rbac-service-manifest.js";
import { validatePolicy } from "../lib/rbac-decision.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIR = path.join(ROOT, "rbac/services");
const GENERIC = new Set(["viewer", "operator", "admin"]);

const manifests = fs
  .readdirSync(DIR)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => ({ file: f, raw: JSON.parse(fs.readFileSync(path.join(DIR, f), "utf8")) }));

test("23 份服务清单全部通过校验，且每个领域都有非泛化的业务角色", () => {
  assert.equal(manifests.length, 23);
  for (const { file, raw } of manifests) {
    const check = validateServiceManifest(raw);
    assert.equal(check.ok, true, `${file}: ${check.errors.join("；")}`);
    const roles = raw.roles ?? [];
    const roleIds = new Set(roles.map((r) => r.id));
    assert.ok(roleIds.has("viewer") && roleIds.has("admin"), `${file} 应保留 viewer/admin 基线角色`);
    const business = roles.filter((r) => !GENERIC.has(r.id));
    // facet-host 是宿主 /api/* 跨领域总表（656 动作），不按业务岗位拆分；其余各服务都要有业务角色。
    if (raw.service === "facet-host") continue;
    assert.ok(business.length >= 2, `${file} 需要至少 2 个真实业务角色，当前 ${business.map((r) => r.id).join(",")}`);
    for (const role of business) {
      assert.ok(Array.isArray(role.actions) && role.actions.length > 0, `${file}/${role.id} 无动作`);
      assert.ok(!role.actions.includes("*"), `${file}/${role.id} 不允许通配 *`);
      const actions = role.actions.map((name) => raw.actions.find((a) => a.name === name));
      assert.ok(actions.every(Boolean), `${file}/${role.id} 引用了未声明动作`);
      assert.ok(actions.some((a) => a.method !== "GET"), `${file}/${role.id} 必须含写动作（不是只读别名）`);
      const reads = actions.filter((a) => a.method === "GET" || a.kind === "call").length;
      assert.ok(reads > 0, `${file}/${role.id} 应包含岗位所需读动作`);
    }
  }
});

test("关键领域具备明确岗位切分（不是同一组动作换名字）", () => {
  const byService = Object.fromEntries(manifests.map((m) => [m.raw.service, m.raw]));
  const expected = {
    erp: ["sales", "procurement", "warehouse", "finance"],
    agriculture: ["field_operator", "master_data_clerk", "farm_manager"],
    restaurant: ["cashier", "kitchen_lead", "scheduler", "store_manager"],
    hotel: ["front_desk", "night_auditor", "revenue_manager"],
    ecommerce: ["shopper", "customer_service", "warehouse_clerk", "store_manager"],
    juchuang: ["screenwriter", "storyboard_artist", "quality_reviewer", "director"],
    knowledge: ["knowledge_editor", "reviewer", "feed_operator", "publisher"],
    lex: ["customer", "esign_operator", "account_manager", "billing_operator"],
    "open-data-control": ["scope_manager", "indicator_publisher", "edge_operator"],
    "file-service": ["uploader", "file_manager", "maintenance_operator"],
    shilun: ["writer", "document_officer", "proofreader"],
    zhengxin: ["researcher", "card_editor", "card_reviewer"],
    zhesi: ["debater", "synthesis_editor", "grant_operator"],
    "edu-lti": ["instructor", "learner", "content_author"],
    "shop-directory": ["merchant", "directory_moderator"],
    "paper-trading": ["trader", "strategy_researcher", "account_admin"],
    wanxing: ["console_member", "deployment_operator", "agent_builder", "plan_admin"],
    wire: ["data_analyst", "data_engineer", "connector_operator", "market_publisher", "workspace_admin"],
    research: ["alert_operator", "dashboard_editor", "analyst"],
    "acp-chat": ["reviewer", "coder"],
  };
  for (const [service, ids] of Object.entries(expected)) {
    const m = byService[service];
    assert.ok(m, `缺少服务 ${service}`);
    const roleIds = new Set((m.roles ?? []).map((r) => r.id));
    for (const id of ids) assert.ok(roleIds.has(id), `${service} 缺少业务角色 ${id}`);
  }
  // 角色之间必须有实际权限差（不能所有业务角色完全相同）
  for (const service of ["ecommerce", "juchuang", "wire", "lex", "wanxing", "paper-trading"]) {
    const m = byService[service];
    const business = m.roles.filter((r) => !GENERIC.has(r.id)).map((r) => [...r.actions].sort().join(","));
    assert.ok(new Set(business).size === business.length, `${service} 的业务角色权限完全重叠`);
  }
});

test("每个业务角色的策略模板可直接通过 validatePolicy", () => {
  for (const { file, raw } of manifests) {
    const m = normalizeServiceManifest(raw);
    const templates = manifestPolicyTemplates(m, { mode: "enforce" });
    const businessIds = new Set((raw.roles ?? []).filter((r) => !GENERIC.has(r.id)).map((r) => r.id));
    for (const id of businessIds) {
      const tpls = templates.filter((t) => t.role === id);
      assert.ok(tpls.length > 0, `${file}/${id} 未生成角色策略模板`);
      for (const t of tpls) assert.equal(validatePolicy(t).ok, true, `${file}/${id}/${t.id} 策略不合法`);
    }
  }
});