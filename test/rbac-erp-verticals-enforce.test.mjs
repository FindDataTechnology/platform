// 农业/餐饮/酒店三垂直领域复用 ERP 机制切 enforce 契约（us-rbac-erp-verticals-enforce A1/A2/A3）：
// 三份独立清单共用同一真实上游 fd-erp-vertical-api、已切 enforce + 可信身份；plan 生成 117 条核心角色策略
// （agriculture 46 / restaurant 59 / hotel 12）可直接落库；验收脚本锁定 8150/3184/3219-3221 端口、
// shadow → enforce 22 项检查与 business-api:<service> 审计通道；onboarding check 三服务全覆盖且全量盘点含四 enforce。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { validatePolicy } from "../lib/rbac-decision.js";
import {
  ERP_VERTICALS,
  ERP_VERTICALS_ACCEPTANCE_CHECKS,
  ERP_VERTICALS_ACTIONS,
  ERP_VERTICALS_CORE_POLICY_BY_ROLE,
  ERP_VERTICALS_CORE_POLICY_COUNT,
  ERP_VERTICALS_CORE_POLICY_COUNT_BY_SERVICE,
  ERP_VERTICALS_CORE_ROLES,
  ERP_VERTICALS_DEFAULT_PORTS,
  ERP_VERTICALS_ONBOARDING_MIN_ACTIONS,
  ERP_VERTICALS_ONBOARDING_MIN_SERVICES,
  ERP_VERTICALS_OPERATOR_WRITE_POLICY_IDS,
  ERP_VERTICALS_TENANT,
  ERP_VERTICALS_VIEWER_READ_POLICY_IDS,
  ERP_VERTICAL_TARGETS,
} from "../scripts/rbac-erp-verticals-acceptance.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readManifest = (service) => JSON.parse(fs.readFileSync(path.join(ROOT, `rbac/services/${service}.json`), "utf8"));
const FD_ROOT = process.env.FD_REPOS_ROOT || (fs.existsSync("/Users/chengsishi/finddata") ? "/Users/chengsishi/finddata" : path.resolve(ROOT, "..")); // absolute-ok: local developer fallback to sibling repos; CI uses FD_REPOS_ROOT or ROOT/..
const ERP_REPO_PRESENT = fs.existsSync(path.join(FD_ROOT, "fd-erp-vertical-api/fd_erp_vertical_api/app.py"));

const READ_ACTION = Object.freeze({
  agriculture: "get-erp-agriculture-v1-master-kind",
  restaurant: "get-erp-restaurant-v1-members",
  hotel: "get-erp-hotel-v1-availability",
});
const WRITE_ACTION = Object.freeze({
  agriculture: "post-erp-agriculture-v1-master-kind",
  restaurant: "post-erp-restaurant-v1-members",
  hotel: "post-erp-hotel-v1-availability",
});
const BUSINESS_ROLE_COUNTS = Object.freeze({
  agriculture: Object.freeze({ field_operator: 11, master_data_clerk: 5, farm_manager: 15 }),
  restaurant: Object.freeze({ cashier: 13, kitchen_lead: 9, scheduler: 12, store_manager: 24 }),
  hotel: Object.freeze({ front_desk: 4, night_auditor: 3, revenue_manager: 3 }),
});

test("三份垂直清单独立、共用真实上游 fd-erp-vertical-api 且处于 enforce", () => {
  for (const service of ERP_VERTICALS) {
    const m = readManifest(service);
    assert.equal(m.schema, "rbac-service/v1");
    assert.equal(m.service, service);
    assert.equal(m.domain, "erp");
    assert.equal(m.kind, "external");
    assert.equal(m.mode, "enforce", `${service} 应为 enforce`);
    assert.equal(m.rollout.stage, "enforce", `${service} rollout.stage 应同步`);
    assert.equal(m.identity.require, true, `${service} 应要求可信身份`);
    assert.equal(m.identity.audience, service);
    assert.equal(m.upstream.repo, "fd-erp-vertical-api");
    assert.equal(m.upstream.baseUrlEnv, "ERP_VERTICAL_API_URL");
    assert.equal(m.guard.unmatched, "deny");
    assert.equal(m.scan.repo, "fd-erp-vertical-api");
    assert.deepEqual(m.scan.files, [`fd_erp_vertical_api/${service}_face.py`]);
    assert.equal(m.scan.prefix, `/erp/${service}/v1`);
    assert.equal(m.actions.length, ERP_VERTICALS_ACTIONS[service]);
    const roles = new Map(m.roles.map((r) => [r.id, r.actions]));
    assert.ok(roles.get("viewer").includes(READ_ACTION[service]));
    assert.ok(!roles.get("viewer").includes(WRITE_ACTION[service]), `${service} viewer 不应有写权限`);
    assert.ok(roles.get("operator").includes(READ_ACTION[service]));
    assert.ok(roles.get("operator").includes(WRITE_ACTION[service]));
    assert.deepEqual(roles.get("admin"), ["*"]);
    for (const [role, count] of Object.entries(BUSINESS_ROLE_COUNTS[service])) {
      assert.equal(roles.get(role).length, count, `${service} 业务角色 ${role} 的动作数`);
    }
    const view = m.actions.find((a) => a.name === READ_ACTION[service]);
    assert.equal(view.kind, "read");
    const write = m.actions.find((a) => a.name === WRITE_ACTION[service]);
    assert.equal(write.kind, "create");
  }
});

test("plan：三服务 117 条核心角色策略模板（46/59/12）可直接落库", () => {
  let coreTotal = 0;
  for (const service of ERP_VERTICALS) {
    const out = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "plan", "--service", service, "--json"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    assert.equal(out.status, 0, out.stderr || out.stdout);
    const plan = JSON.parse(out.stdout);
    assert.equal(plan.currentMode, "enforce");
    assert.equal(plan.actions.length, ERP_VERTICALS_ACTIONS[service]);
    const core = plan.policyTemplates.filter((t) => ERP_VERTICALS_CORE_ROLES.includes(t.role));
    assert.equal(core.length, ERP_VERTICALS_CORE_POLICY_COUNT_BY_SERVICE[service]);
    const byRole = {};
    for (const t of core) byRole[t.role] = (byRole[t.role] || 0) + 1;
    assert.deepEqual(byRole, { ...ERP_VERTICALS_CORE_POLICY_BY_ROLE[service] });
    const coreIds = new Set(core.map((t) => t.id));
    assert.ok(coreIds.has(ERP_VERTICALS_VIEWER_READ_POLICY_IDS[service]));
    assert.ok(coreIds.has(ERP_VERTICALS_OPERATOR_WRITE_POLICY_IDS[service]));
    assert.ok(!coreIds.has(`${service}-viewer-${WRITE_ACTION[service]}`), "viewer 不应生成写策略模板");
    for (const t of core) {
      assert.equal(t.effect, "allow");
      assert.equal(validatePolicy(t).ok, true, `${t.id} 必须可直接 POST /api/rbac/policies`);
    }
    const business = {};
    for (const role of Object.keys(BUSINESS_ROLE_COUNTS[service])) {
      business[role] = plan.policyTemplates.filter((t) => t.role === role).length;
    }
    assert.deepEqual(business, { ...BUSINESS_ROLE_COUNTS[service] });
    coreTotal += core.length;
  }
  assert.equal(coreTotal, ERP_VERTICALS_CORE_POLICY_COUNT);
  assert.equal(ERP_VERTICALS_CORE_POLICY_COUNT, 117);
});

test("验收脚本锁定 A1/A2/A3 端口、22 项检查与 shadow→enforce 证据串", () => {
  assert.deepEqual(ERP_VERTICALS_DEFAULT_PORTS, {
    upstream: 8150,
    facet: 3184,
    proxy: { agriculture: 3219, restaurant: 3220, hotel: 3221 },
  });
  assert.equal(ERP_VERTICALS_ACCEPTANCE_CHECKS.length, 22);
  assert.equal(ERP_VERTICALS_ONBOARDING_MIN_SERVICES, 20);
  assert.equal(ERP_VERTICALS_ONBOARDING_MIN_ACTIONS, 1016);
  assert.equal(ERP_VERTICALS_TENANT, "erp_verticals_rbac");
  assert.equal(ERP_VERTICALS_VIEWER_READ_POLICY_IDS.agriculture, "agriculture-viewer-get-erp-agriculture-v1-master-kind");
  assert.equal(ERP_VERTICALS_VIEWER_READ_POLICY_IDS.restaurant, "restaurant-viewer-get-erp-restaurant-v1-members");
  assert.equal(ERP_VERTICALS_VIEWER_READ_POLICY_IDS.hotel, "hotel-viewer-get-erp-hotel-v1-availability");
  assert.equal(ERP_VERTICALS_OPERATOR_WRITE_POLICY_IDS.agriculture, "agriculture-operator-post-erp-agriculture-v1-master-kind");
  assert.equal(ERP_VERTICALS_OPERATOR_WRITE_POLICY_IDS.restaurant, "restaurant-operator-post-erp-restaurant-v1-members");
  assert.equal(ERP_VERTICALS_OPERATOR_WRITE_POLICY_IDS.hotel, "hotel-operator-post-erp-hotel-v1-availability");
  assert.deepEqual(ERP_VERTICAL_TARGETS.agriculture.read, { method: "GET", path: "/erp/agriculture/v1/master/base" });
  assert.deepEqual(ERP_VERTICAL_TARGETS.restaurant.write, { method: "POST", path: "/erp/restaurant/v1/members" });
  assert.equal(ERP_VERTICAL_TARGETS.hotel.write.path, "/erp/hotel/v1/availability");
  const script = fs.readFileSync(path.join(ROOT, "scripts/rbac-erp-verticals-acceptance.mjs"), "utf8");
  for (const name of ERP_VERTICALS_ACCEPTANCE_CHECKS) assert.ok(script.includes(name), `验收脚本缺少检查项：${name}`);
  assert.match(script, /--fleet/);
  assert.match(script, /args\.push\("--mode", mode\)/);
  assert.match(script, /startFleet\("shadow"\)/);
  assert.match(script, /business-api:/);
  assert.match(script, /SHDW-V-/);
  assert.match(script, /SHDW-OP-/);
  assert.match(script, /ENF-BLK-/);
  assert.match(script, /ENF-OK-/);
  assert.match(script, /RBAC_DENIED/);
  assert.match(script, /x-rbac-verdict/);
  assert.match(script, /x-rbac-mode/);
  assert.match(script, /erp_rbac_pilot/);
  assert.match(script, /"tenant", "create"/);
  assert.match(script, /"tenant", "drop"/);
  assert.match(script, /CREATE SCHEMA/);
  assert.match(script, /DROP SCHEMA/);
  assert.match(script, /BLOCKED\(needs-environment\)/);
  assert.match(script, /fd-erp-vertical-api/);
});

test(
  "onboarding check：三垂直服务全覆盖，全量盘点 errors=0 且 enforce 含 erp/agriculture/restaurant/hotel（A3）",
  { skip: ERP_REPO_PRESENT ? false : "sibling fd-erp-vertical-api not in checkout (public snapshot)" },
  () => {
    const runCheck = (args) => {
      const r = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "check", ...args, "--json", "--repos-root", FD_ROOT], {
        cwd: ROOT,
        encoding: "utf8",
      });
      assert.equal(r.status, 0, r.stderr || r.stdout);
      return JSON.parse(r.stdout);
    };
    for (const service of ERP_VERTICALS) {
      const out = runCheck(["--service", service]);
      assert.equal(out.ok, true);
      assert.equal(out.totalActions, ERP_VERTICALS_ACTIONS[service]);
      assert.deepEqual(out.errors, []);
      assert.deepEqual(out.warnings, []);
      const row = out.rows[0];
      assert.equal(row.service, service);
      assert.equal(row.mode, "enforce");
      assert.equal(row.scan.routes, ERP_VERTICALS_ACTIONS[service]);
      assert.equal(row.scan.covered, ERP_VERTICALS_ACTIONS[service]);
      assert.deepEqual(row.scan.uncoveredWrites, []);
      assert.deepEqual(row.scan.staleActions, []);
    }
    // 全量 check 在蓝图成文时为 20 份清单 / 1016 动作 / 0 警告；当前 main 已扩面（facet-host / acp-chat 等），
    // 且本机缺 zhiyantai-internal 扫描仓会产生 1 条环境 warn —— 断言 errors=0 且服务/动作数不低于成文基线。
    const full = runCheck([]);
    assert.equal(full.ok, true);
    assert.deepEqual(full.errors, []);
    assert.ok(full.services >= ERP_VERTICALS_ONBOARDING_MIN_SERVICES, `services=${full.services}`);
    assert.ok(full.totalActions >= ERP_VERTICALS_ONBOARDING_MIN_ACTIONS, `actions=${full.totalActions}`);
    const enforced = new Set(full.rows.filter((r) => r.mode === "enforce").map((r) => r.service));
    for (const service of ["erp", ...ERP_VERTICALS]) assert.ok(enforced.has(service), `enforce 应含 ${service}`);
  },
);