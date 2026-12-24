// ── 服务接入清单：校验 / 路由匹配 / 角色策略模板 / 仓内路由扫描 ────────────────
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  manifestPolicyTemplates,
  matchManifestRoute,
  normalizeServiceManifest,
  resolveRoleGrants,
  validateServiceManifest,
} from "../lib/rbac-service-manifest.js";
import { checkManifestCoverage, scanExpressSource, scanFastapiSource, scanRepoRoutes } from "../lib/rbac-route-scan.js";
import { evaluate } from "../lib/rbac-decision.js";
import { matchBusinessRoute } from "../lib/rbac-wire.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SERVICES_DIR = path.join(ROOT, "rbac/services");

function load(service) {
  return JSON.parse(fs.readFileSync(path.join(SERVICES_DIR, `${service}.json`), "utf8"));
}

function smallManifest(overrides = {}) {
  return {
    schema: "rbac-service/v1",
    service: "demo",
    title: "演示 API",
    domain: "demo",
    kind: "external",
    owner: "demo-team",
    mode: "shadow",
    rollout: { stage: "shadow", since: "2026-12-25", target: "enforce" },
    identity: { require: true, audience: "demo" },
    guard: { unmatched: "deny" },
    actions: [
      { name: "item-read", title: "读", kind: "read", method: "GET", path: "/api/items/{id}" },
      { name: "item-create", title: "建", kind: "create", method: "POST", path: "/api/items" },
      { name: "item-delete", title: "删", kind: "delete", method: "DELETE", path: "/api/items/{id}" },
    ],
    roles: [
      { id: "viewer", title: "只读", actions: ["item-read"] },
      { id: "operator", title: "操作员", actions: ["item-read", "item-create"] },
      { id: "admin", title: "管理员", actions: ["*"] },
    ],
    ...overrides,
  };
}

test("库内三份清单（ERP / 投研 / Coding）全部合法且资源命名规范", () => {
  const files = fs.readdirSync(SERVICES_DIR).filter((f) => f.endsWith(".json"));
  assert.ok(files.length >= 3);
  let actionTotal = 0;
  for (const f of files) {
    const raw = JSON.parse(fs.readFileSync(path.join(SERVICES_DIR, f), "utf8"));
    const v = validateServiceManifest(raw);
    assert.equal(v.ok, true, `${f}: ${v.errors.join("；")}`);
    const normalized = normalizeServiceManifest(raw);
    actionTotal += normalized.actions.length;
    for (const a of normalized.actions) {
      assert.equal(a.resource, `api:${raw.service}/${a.name}`);
      assert.ok(["read", "create", "update", "delete", "call"].includes(a.rbacAction));
      assert.equal(a.compiled.regex instanceof RegExp, true);
    }
  }
  assert.ok(actionTotal >= 40, `期望至少 40 个业务动作，实际 ${actionTotal}`);
});

test("清单校验：重复动作/重复路由/非法 kind/未知角色引用/通配路径/版本不一致全部报错", () => {
  const bad = smallManifest({
    schema: "rbac-service/v0",
    mode: "enforce",
    rollout: { stage: "shadow" },
    actions: [
      { name: "a", title: "A", kind: "read", method: "GET", path: "/api/a/{id}" },
      { name: "a", title: "dup", kind: "write", method: "POST", path: "/api/a/{id}" },
      { name: "b", title: "B", kind: "mutate", method: "GET", path: "/api/*" },
      { name: "c", title: "C", kind: "create", method: "POST", path: "/api/a/:x" },
    ],
    roles: [{ id: "r1", actions: ["nope"] }],
  });
  const v = validateServiceManifest(bad);
  assert.equal(v.ok, false);
  const joined = v.errors.join("\n");
  assert.match(joined, /schema/);
  assert.match(joined, /rollout\.stage\(shadow\) 必须与 mode\(enforce\) 一致/);
  assert.match(joined, /name 重复：a/);
  assert.match(joined, /kind 必须是/);
  assert.match(joined, /无通配符/);
  assert.match(joined, /只差参数名/);
  assert.match(joined, /未声明动作：nope/);
});

test("路由匹配：路径参数提取、POST 读动作映射 read、未声明路由不匹配", () => {
  const m = normalizeServiceManifest(smallManifest({
    actions: [
      { name: "item-read", title: "读", kind: "read", method: "GET", path: "/api/items/{id}" },
      { name: "price-preview", title: "预览", kind: "read", method: "POST", path: "/api/items/price-preview" },
      { name: "item-create", title: "建", kind: "create", method: "POST", path: "/api/items" },
    ],
  }));
  const read = matchManifestRoute(m, "GET", "/api/items/42?x=1");
  assert.equal(read.resource, "api:demo/item-read");
  assert.equal(read.rbacAction, "read");
  assert.deepEqual(read.params, { id: "42" });
  const preview = matchManifestRoute(m, "post", "/api/items/price-preview");
  assert.equal(preview.rbacAction, "read", "POST 但 kind=read 的动作按 read 裁决");
  assert.equal(matchManifestRoute(m, "DELETE", "/api/items/42"), null, "未声明路由返回 null");
  assert.equal(matchManifestRoute(m, "POST", "/api/items/42"), null);
});

test("角色模板：展开 *、生成可裁决策略；viewer 读放行写拒绝，operator 可建禁删", () => {
  const m = normalizeServiceManifest(smallManifest());
  const templates = manifestPolicyTemplates(m, { mode: "enforce" });
  // viewer 1 条 + operator 2 条 + admin 3 条（每个 resource 一条扁平策略，可直接写 /api/rbac/policies）
  assert.equal(templates.length, 6);
  const admin = templates.filter((t) => t.role === "admin");
  assert.equal(admin.length, 3);
  assert.deepEqual(admin.map((t) => `${t.id}|${t.resource}|${t.actions.join(",")}`).sort(), [
    "demo-admin-item-create|api:demo/item-create|create",
    "demo-admin-item-delete|api:demo/item-delete|delete",
    "demo-admin-item-read|api:demo/item-read|read",
  ]);
  const viewer = templates.filter((t) => t.role === "viewer");
  assert.equal(viewer.length, 1);
  assert.equal(viewer[0].id, "demo-viewer-item-read");
  assert.equal(viewer[0].resource, "api:demo/item-read");
  assert.deepEqual(viewer[0].actions, ["read"]);
  assert.equal(viewer[0].principal.kind, "role");
  assert.deepEqual(resolveRoleGrants(m, m.roles.find((r) => r.id === "operator")).map((g) => `${g.action}:${g.resource}`).sort(), [
    "create:api:demo/item-create",
    "read:api:demo/item-read",
  ]);

  const policies = templates;
  const viewerBot = { kind: "agent", id: "bot-1", roleId: "viewer" };
  assert.equal(evaluate({ principal: viewerBot, action: "read", resource: "api:demo/item-read", policies, defaultEffect: "deny" }).decision, true);
  assert.equal(evaluate({ principal: viewerBot, action: "delete", resource: "api:demo/item-delete", policies, defaultEffect: "deny" }).decision, false);
  const opBot = { kind: "agent", id: "bot-2", roleId: "operator" };
  assert.equal(evaluate({ principal: opBot, action: "create", resource: "api:demo/item-create", policies, defaultEffect: "deny" }).decision, true);
  assert.equal(evaluate({ principal: opBot, action: "delete", resource: "api:demo/item-delete", policies, defaultEffect: "deny" }).decision, false);
});

test("FastAPI / Express 路由扫描：识别写方法并忽略 app.use", () => {
  const py = `
@app.get("/erp/a")
def a(): pass
@router.post("/erp/b/{id}")
def b(id): pass
@app.api_route("/erp/c", methods=["POST", "DELETE"])
def c(): pass
`;
  assert.deepEqual(scanFastapiSource(py), [
    { method: "GET", path: "/erp/a" },
    { method: "POST", path: "/erp/b/{id}" },
    { method: "POST", path: "/erp/c" },
    { method: "DELETE", path: "/erp/c" },
  ]);
  const js = `
app.get("/api/x", h);
router.post("/api/y/:id", h);
app.use("/api/z", mw);
app.delete(\`/api/w/:id\`, h);
`;
  assert.deepEqual(scanExpressSource(js), [
    { method: "GET", path: "/api/x" },
    { method: "POST", path: "/api/y/:id" },
    { method: "DELETE", path: "/api/w/:id" },
  ]);
});

test("覆盖检查：清单外写路由报错；清单动作在源码找不到报 stale 警告", () => {
  const m = normalizeServiceManifest(smallManifest());
  const routes = [
    { method: "GET", path: "/api/items/{id}" },
    { method: "POST", path: "/api/items" },
    { method: "POST", path: "/api/items/{id}/refund" },
    { method: "GET", path: "/api/items" },
  ];
  const cov = checkManifestCoverage(m, routes);
  assert.equal(cov.ok, false);
  assert.deepEqual(cov.uncoveredWrites, ["POST /api/items/{id}/refund"]);
  assert.deepEqual(cov.uncoveredReads, ["GET /api/items"]);
  assert.ok(cov.staleActions.includes("DELETE /api/items/{id} (item-delete)"));
  assert.equal(cov.covered, 2);
});

test("ERP 仓真实路由扫描：23 个动作全覆盖（仓缺失时跳过扫描）", () => {
  const repo = path.resolve(ROOT, "..", "fd-erp-vertical-api");
  if (!fs.existsSync(repo)) return;
  const m = normalizeServiceManifest(load("erp"));
  const scanned = scanRepoRoutes(repo, m.scan);
  assert.equal(scanned.missingFiles.length, 0);
  assert.equal(scanned.routes.length, 23);
  const cov = checkManifestCoverage(m, scanned.routes);
  assert.equal(cov.ok, true, cov.errors.join("；"));
  assert.deepEqual(cov.uncoveredWrites, []);
  assert.deepEqual(cov.staleActions, []);
  assert.equal(cov.covered, 23);
});

test("acp-chat 内部系统：清单 40 动作与 Express 扫描 40 路由一致，24 写路由与运行时 wire 表同资源同动作", () => {
  const m = normalizeServiceManifest(load("acp-chat"));
  const scanned = scanRepoRoutes(ROOT, m.scan);
  assert.equal(scanned.missingFiles.length, 0);
  assert.equal(scanned.routes.length, 40);
  const cov = checkManifestCoverage(m, scanned.routes);
  assert.equal(cov.ok, true, cov.errors.join("；"));
  assert.deepEqual(cov.uncoveredWrites, []);
  assert.equal(cov.staleActions.length, 0);
  let writeRoutes = 0;
  for (const r of scanned.routes) {
    const declared = matchManifestRoute(m, r.method, r.path);
    assert.ok(declared, `清单未声明 ${r.method} ${r.path}`);
    const wire = matchBusinessRoute(r.method, r.path);
    if (!["POST", "PUT", "PATCH", "DELETE"].includes(r.method)) continue;
    writeRoutes += 1;
    assert.ok(wire, `wire 表缺写路由 ${r.method} ${r.path}`);
    assert.equal(wire.resource, declared.resource);
    assert.equal(wire.rbacAction, declared.rbacAction, `${r.method} ${r.path} 动作须与清单一致`);
  }
  assert.equal(writeRoutes, 24);
});
