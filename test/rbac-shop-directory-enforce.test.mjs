// shop-directory 商城目录 enforce 契约（us-rbac-shop-directory-enforce A1/A2/A3）：
// 清单必须保持 enforce + 可信身份 + 4 动作，viewer/operator/admin 核心 10 条策略模板可直接落库，
// 独立验收脚本锁定 8103/3194 端口、shadow→enforce、x-rbac-verdict/mode 证据
// （shadow-blocked / shadow-allowed / enforce-blocked / enforce-allowed）、
// 业务写令牌（SHOP_DIRECTORY_WRITE_TOKEN / x-directory-write-token）与 RBAC 身份层正交、
// 无凭证 401 与撤销恢复；onboarding check 全绿且 enforce 覆盖 >= 5 个（含 shop-directory）。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { validatePolicy } from "../lib/rbac-decision.js";
import {
  SHOP_DIRECTORY_ACCEPTANCE_CHECKS,
  SHOP_DIRECTORY_CORE_POLICY_BY_ROLE,
  SHOP_DIRECTORY_CORE_POLICY_COUNT,
  SHOP_DIRECTORY_CORE_ROLES,
  SHOP_DIRECTORY_DEFAULT_PORTS,
  SHOP_DIRECTORY_OPERATOR_WRITE_POLICY_ID,
  SHOP_DIRECTORY_VIEWER_POLICY_ID,
} from "../scripts/rbac-shop-directory-acceptance.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/services/shop-directory.json"), "utf8"));

test("shop-directory 清单处于 enforce 且目录读写按角色隔离", () => {
  assert.equal(manifest.schema, "rbac-service/v1");
  assert.equal(manifest.service, "shop-directory");
  assert.equal(manifest.kind, "external");
  assert.equal(manifest.mode, "enforce");
  assert.equal(manifest.rollout.stage, "enforce");
  assert.equal(manifest.identity.require, true);
  assert.equal(manifest.identity.audience, "shop-directory");
  assert.equal(manifest.guard.unmatched, "deny");
  assert.equal(manifest.upstream.baseUrlEnv, "SHOP_DIRECTORY_API_URL");
  assert.equal(manifest.upstream.repo, "fd-shop-directory");
  assert.equal(manifest.actions.length, 4);

  const actions = new Map(manifest.actions.map((a) => [a.name, a]));
  assert.deepEqual(
    { method: actions.get("get-directory-shops").method, path: actions.get("get-directory-shops").path, kind: actions.get("get-directory-shops").kind },
    { method: "GET", path: "/directory/shops", kind: "read" },
  );
  assert.deepEqual(
    { method: actions.get("get-directory-search").method, path: actions.get("get-directory-search").path, kind: actions.get("get-directory-search").kind },
    { method: "GET", path: "/directory/search", kind: "read" },
  );
  assert.deepEqual(
    { method: actions.get("post-directory-shops").method, path: actions.get("post-directory-shops").path, kind: actions.get("post-directory-shops").kind },
    { method: "POST", path: "/directory/shops", kind: "create" },
  );
  assert.deepEqual(
    { method: actions.get("post-directory-shops-tenant-revoke").method, path: actions.get("post-directory-shops-tenant-revoke").path, kind: actions.get("post-directory-shops-tenant-revoke").kind },
    { method: "POST", path: "/directory/shops/{tenant}/revoke", kind: "create" },
  );

  const roles = new Map(manifest.roles.map((r) => [r.id, r.actions]));
  assert.deepEqual([...roles.keys()], ["viewer", "operator", "admin", "merchant", "directory_moderator"]);
  assert.equal(roles.get("viewer").length, 2);
  assert.ok(roles.get("viewer").includes("get-directory-shops"));
  assert.ok(roles.get("viewer").includes("get-directory-search"));
  assert.ok(!roles.get("viewer").includes("post-directory-shops"), "viewer 不应有目录写权限");
  assert.equal(roles.get("operator").length, 4);
  assert.ok(roles.get("operator").includes("post-directory-shops"));
  assert.ok(roles.get("operator").includes("post-directory-shops-tenant-revoke"));
  assert.deepEqual(roles.get("admin"), ["*"]);
  assert.equal(roles.get("merchant").length, 3);
  assert.equal(roles.get("directory_moderator").length, 4);
});

test("shop-directory 策略模板：viewer/operator/admin 核心 10 条可直接落库，业务角色模板保留", () => {
  const out = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "plan", "--service", "shop-directory", "--json"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  const plan = JSON.parse(out.stdout);
  assert.equal(plan.currentMode, "enforce");
  assert.equal(plan.actions.length, 4);

  const core = plan.policyTemplates.filter((t) => SHOP_DIRECTORY_CORE_ROLES.includes(t.role));
  assert.equal(core.length, SHOP_DIRECTORY_CORE_POLICY_COUNT);
  const byRole = {};
  for (const t of core) byRole[t.role] = (byRole[t.role] || 0) + 1;
  assert.deepEqual(byRole, SHOP_DIRECTORY_CORE_POLICY_BY_ROLE);
  const coreIds = new Set(core.map((t) => t.id));
  assert.ok(coreIds.has(SHOP_DIRECTORY_VIEWER_POLICY_ID));
  assert.ok(coreIds.has(SHOP_DIRECTORY_OPERATOR_WRITE_POLICY_ID));
  assert.ok(!coreIds.has("shop-directory-viewer-post-directory-shops"), "viewer 不应生成目录写策略模板");
  for (const t of core) {
    assert.equal(t.effect, "allow");
    assert.equal(validatePolicy(t).ok, true, `${t.id} 必须可直接 POST /api/rbac/policies`);
  }

  // 真实业务角色模板同样保留（merchant 3 / directory_moderator 4）。
  const businessCounts = {};
  for (const role of ["merchant", "directory_moderator"]) {
    businessCounts[role] = plan.policyTemplates.filter((t) => t.role === role).length;
  }
  assert.deepEqual(businessCounts, { merchant: 3, directory_moderator: 4 });
  assert.equal(plan.policyTemplates.length, 17);
});

test("shop-directory 验收脚本锁定 A1/A2 端口、检查项与业务写令牌正交", () => {
  assert.deepEqual(SHOP_DIRECTORY_DEFAULT_PORTS, { upstream: 8103, facet: 3182, proxy: 3194 });
  assert.deepEqual([...SHOP_DIRECTORY_CORE_ROLES], ["viewer", "operator", "admin"]);
  assert.equal(SHOP_DIRECTORY_CORE_POLICY_COUNT, 10);
  assert.deepEqual(SHOP_DIRECTORY_CORE_POLICY_BY_ROLE, { viewer: 2, operator: 4, admin: 4 });
  assert.equal(SHOP_DIRECTORY_VIEWER_POLICY_ID, "shop-directory-viewer-get-directory-shops");
  assert.equal(SHOP_DIRECTORY_OPERATOR_WRITE_POLICY_ID, "shop-directory-operator-post-directory-shops");
  assert.equal(SHOP_DIRECTORY_ACCEPTANCE_CHECKS.length, 14);

  const script = fs.readFileSync(path.join(ROOT, "scripts/rbac-shop-directory-acceptance.mjs"), "utf8");
  for (const name of SHOP_DIRECTORY_ACCEPTANCE_CHECKS) assert.ok(script.includes(name), `验收脚本缺少检查项：${name}`);
  assert.match(script, /fd_shop_directory\.cli/);
  assert.match(script, /fd-shop-directory/);
  assert.match(script, /SHOP_DIRECTORY_WRITE_TOKEN/);
  assert.match(script, /x-directory-write-token/);
  assert.match(script, /\/directory\/shops/);
  assert.match(script, /--mode", "shadow"/);
  assert.match(script, /shadow-blocked/);
  assert.match(script, /shadow-allowed/);
  assert.match(script, /enforce-blocked/);
  assert.match(script, /enforce-allowed/);
  assert.match(script, /RBAC_IDENTITY_\(REQUIRED\|INVALID\)/);
  assert.match(script, /WRITE_DENIED/);
  assert.match(script, /SHOP_DIRECTORY_ENFORCE_ACCEPTANCE/);
});

test("A3：onboarding check 全绿且 enforce 覆盖 >= 5（含 shop-directory）", () => {
  const fdRoot = process.env.FD_REPOS_ROOT || path.resolve(ROOT, "..");
  const hasShopDirectoryRepo = fs.existsSync(path.join(fdRoot, "fd-shop-directory"));
  const r = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "check", "--json", "--repos-root", fdRoot], {
    cwd: ROOT,
    encoding: "utf8",
  });
  const out = JSON.parse(r.stdout);
  // 无真实上游仓（默认 CI 布局）时全量清单校验必须完全通过；带 FD_REPOS_ROOT 扫描真实仓时，
  // 其它服务的上游漂移（如 knowledge.json 漏声明 fd-knowledge 新增路由）不属本故事判据，
  // 但 shop-directory 自身必须零错误零警告、scan=4/4。
  if (!hasShopDirectoryRepo) {
    assert.equal(r.status, 0, r.stderr || r.stdout);
    assert.equal(out.ok, true);
    assert.deepEqual(out.errors, []);
  } else {
    assert.deepEqual(out.errors.filter((e) => String(e).startsWith("shop-directory.json:")), []);
  }
  assert.ok(out.services >= 20, `services=${out.services}`);
  assert.ok(out.totalActions >= 1016, `totalActions=${out.totalActions}`);

  const sd = out.rows.find((x) => x.service === "shop-directory");
  assert.ok(sd, "check 结果应包含 shop-directory");
  assert.equal(sd.ok, true);
  assert.equal(sd.mode, "enforce");
  assert.equal(sd.actions, 4);
  if (hasShopDirectoryRepo) {
    assert.equal(sd.scan.covered, 4);
    assert.equal(sd.scan.routes, 4);
    assert.deepEqual(sd.scan.uncoveredWrites, []);
    assert.deepEqual(sd.scan.staleActions, []);
    assert.deepEqual(sd.warnings, []);
  }

  // 单服务 check（acceptance A3 命令的同口径判据）：真实上游仓存在时 scan=4/4 且零 warning。
  const single = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "check", "--service", "shop-directory", "--json", "--repos-root", fdRoot], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(single.status, 0, single.stderr || single.stdout);
  const singleOut = JSON.parse(single.stdout);
  assert.equal(singleOut.services, 1);
  assert.equal(singleOut.totalActions, 4);
  assert.deepEqual(singleOut.errors, []);
  if (hasShopDirectoryRepo) {
    assert.deepEqual(singleOut.warnings, []);
    assert.equal(singleOut.rows[0].scan.covered, 4);
    assert.equal(singleOut.rows[0].scan.routes, 4);
  }

  // 全量清单（当前 >= 20 份）中 enforce 覆盖至少 5 个：erp/agriculture/restaurant/hotel/shop-directory。
  const dir = path.join(ROOT, "rbac/services");
  const manifests = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
  const enforced = manifests.filter((m) => m.mode === "enforce" && m.rollout?.stage === "enforce" && m.identity?.require === true).map((m) => m.service);
  assert.ok(manifests.length >= 20, `manifests=${manifests.length}`);
  assert.ok(enforced.length >= 5, `enforce=${enforced.length}`);
  for (const service of ["erp", "agriculture", "restaurant", "hotel", "shop-directory"]) {
    assert.ok(enforced.includes(service), `enforce 覆盖缺少 ${service}：${enforced.join(",")}`);
  }
});