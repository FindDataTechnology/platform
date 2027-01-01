// ── 内部系统按清单构建维护，漏写路由即红（us-rbac-service-manifest-guardrail）──────
//
// 验收（product-blueprints/agent-rbac.yaml）：
//   A1 rbac-onboarding check：清单与真实 FastAPI/Express 路由对齐时 exit 0；
//      未声明的 POST/PUT/PATCH/DELETE → exit 1 并点名 METHOD path 与源文件；补声明后转绿。
//   A2 createManifestBusinessGate：未授权写/条件不满足写 403 RBAC_DENIED，清单外写
//      403 RBAC_ROUTE_UNMAPPED，handler 不执行；shadow 只记不拦并带 x-rbac-mode=shadow；
//      缺/坏凭证 401 RBAC_IDENTITY_INVALID，不回退。
//   A3 ERP 供应链 app.py+faces.py+trade.py 154/154 全覆盖；agriculture/restaurant/hotel/
//      ecommerce 独立清单同仓覆盖、uncoveredWrites=[]、staleActions=[]。
//   A4 acp-chat（scan.repo=self）全路由覆盖（当前基线 46=28 写+18 读）；写路由在
//      lib/rbac-wire.js 的 resource/rbacAction 逐条等于清单映射（turn=update、
//      pty-open=call、workspace-entry-delete=delete）。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import express from "express";
import { createManifestBusinessGate } from "../lib/rbac-business-api.js";
import { evaluate } from "../lib/rbac-decision.js";
import { signIdentity } from "../lib/rbac-identity.js";
import { matchManifestRoute, normalizeServiceManifest } from "../lib/rbac-service-manifest.js";
import { checkManifestCoverage, scanRepoRoutes } from "../lib/rbac-route-scan.js";
import { matchBusinessRoute } from "../lib/rbac-wire.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "scripts/rbac-onboarding.mjs");
const SERVICES_DIR = path.join(ROOT, "rbac/services");

function runCli(args) {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function findReposRoot() {
  const candidates = [
    process.env.RBAC_REPOS_ROOT,
    path.resolve(ROOT, ".."),
    "/Users/chengsishi/finddata", // absolute-ok: local developer fallback to sibling repos; CI uses RBAC_REPOS_ROOT or ROOT/..
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(path.join(p, "fd-erp-vertical-api"))) ?? null;
}

function baseManifest({ service, title, kind, scan, actions }) {
  return {
    schema: "rbac-service/v1",
    service,
    title,
    domain: service,
    kind,
    owner: `${service}-team`,
    mode: "shadow",
    rollout: { stage: "shadow", since: "2026-12-25", target: "enforce" },
    identity: { require: true, audience: service },
    guard: { unmatched: "deny" },
    scan,
    actions,
    roles: [],
  };
}

// ── A1：check 对 FastAPI / Express 真实路由的通过与负向点名 ──────────────────────
test("A1：清单与 FastAPI/Express 真实路由对齐 exit 0，资源为 api:<service>/<action>；未声明写路由 exit 1 点名 METHOD path 与源文件，补声明转绿", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rbac-guardrail-a1-"));
  try {
    const repoRoot = path.join(tmp, "repos");
    const servicesDir = path.join(tmp, "services");
    const pyFile = "app/main.py";
    const jsFile = "src/index.js";
    fs.mkdirSync(path.join(repoRoot, "fake-py", "app"), { recursive: true });
    fs.mkdirSync(path.join(repoRoot, "fake-express", "src"), { recursive: true });
    fs.mkdirSync(servicesDir, { recursive: true });

    const pyBase = [
      '@app.get("/api/foo/items")',
      "def list_items(): pass",
      '@app.post("/api/foo/items")',
      "def create_item(): pass",
      '@app.put("/api/foo/items/{item_id}")',
      "def update_item(item_id): pass",
      '@app.patch("/api/foo/items/{item_id}")',
      "def patch_item(item_id): pass",
      '@app.delete("/api/foo/items/{item_id}")',
      "def delete_item(item_id): pass",
      "",
    ].join("\n");
    const pyExtra = [
      '@app.post("/api/foo/extra-post")',
      "def extra_post(): pass",
      '@app.put("/api/foo/extra-put/{item_id}")',
      "def extra_put(item_id): pass",
      '@app.patch("/api/foo/extra-patch/{item_id}")',
      "def extra_patch(item_id): pass",
      '@app.delete("/api/foo/extra-delete/{item_id}")',
      "def extra_delete(item_id): pass",
      "",
    ].join("\n");
    const pyPath = path.join(repoRoot, "fake-py", pyFile);
    fs.writeFileSync(pyPath, pyBase);

    const jsBase = [
      'app.get("/items", h);',
      'app.post("/items", h);',
      'app.put("/items/:id", h);',
      'app.patch("/items/:id/flag", h);',
      'app.delete("/items/:id", h);',
      "",
    ].join("\n");
    const jsExtra = [
      'app.post("/extra-post", h);',
      'app.put("/extra-put/:id", h);',
      'app.patch("/extra-patch/:id", h);',
      'app.delete("/extra-delete/:id", h);',
      "",
    ].join("\n");
    const jsPath = path.join(repoRoot, "fake-express", jsFile);
    fs.writeFileSync(jsPath, jsBase);

    const foo = baseManifest({
      service: "foo",
      title: "Foo FastAPI",
      kind: "internal",
      scan: { repo: "fake-py", files: [pyFile], framework: "fastapi", prefix: "/api/foo" },
      actions: [
        { name: "items-list", title: "列表", kind: "read", method: "GET", path: "/api/foo/items" },
        { name: "item-create", title: "创建", kind: "create", method: "POST", path: "/api/foo/items" },
        { name: "item-update", title: "更新", kind: "update", method: "PUT", path: "/api/foo/items/{item_id}" },
        { name: "item-patch", title: "修补", kind: "update", method: "PATCH", path: "/api/foo/items/{item_id}" },
        { name: "item-delete", title: "删除", kind: "delete", method: "DELETE", path: "/api/foo/items/{item_id}" },
      ],
    });
    const bar = baseManifest({
      service: "bar",
      title: "Bar Express",
      kind: "internal",
      scan: { repo: "fake-express", files: [jsFile], framework: "express", prefix: "/api/bar" },
      actions: [
        { name: "items-list", title: "列表", kind: "read", method: "GET", path: "/api/bar/items" },
        { name: "item-create", title: "创建", kind: "create", method: "POST", path: "/api/bar/items" },
        { name: "item-update", title: "更新", kind: "update", method: "PUT", path: "/api/bar/items/:id" },
        { name: "item-flag", title: "标记", kind: "update", method: "PATCH", path: "/api/bar/items/:id/flag" },
        { name: "item-delete", title: "删除", kind: "delete", method: "DELETE", path: "/api/bar/items/:id" },
      ],
    });
    const writeManifests = () => {
      fs.writeFileSync(path.join(servicesDir, "foo.json"), JSON.stringify(foo, null, 2));
      fs.writeFileSync(path.join(servicesDir, "bar.json"), JSON.stringify(bar, null, 2));
    };
    writeManifests();

    // 期望资源命名：api:<service>/<action>
    for (const raw of [foo, bar]) {
      for (const a of normalizeServiceManifest(raw).actions) {
        assert.equal(a.resource, `api:${raw.service}/${a.name}`);
      }
    }

    // 清单与真实路由对齐 → exit 0
    const ok = runCli(["check", "--json", "--services-dir", servicesDir, "--repos-root", repoRoot]);
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    const okOut = JSON.parse(ok.stdout);
    assert.equal(okOut.ok, true);
    assert.deepEqual(okOut.errors, []);
    for (const row of okOut.rows) {
      assert.equal(row.ok, true);
      assert.equal(row.scan.covered, row.scan.routes);
      assert.deepEqual(row.scan.uncoveredWrites, []);
      assert.deepEqual(row.scan.staleActions, []);
    }

    // 两个仓各新增未声明的 POST/PUT/PATCH/DELETE → exit 1，点名 METHOD path 与源文件
    fs.writeFileSync(pyPath, pyBase + pyExtra);
    fs.writeFileSync(jsPath, jsBase + jsExtra);
    const red = runCli(["check", "--json", "--services-dir", servicesDir, "--repos-root", repoRoot]);
    assert.equal(red.status, 1);
    const redOut = JSON.parse(red.stdout);
    assert.equal(redOut.ok, false);
    const expected = [
      ["foo", "POST", "/api/foo/extra-post", pyFile],
      ["foo", "PUT", "/api/foo/extra-put/{item_id}", pyFile],
      ["foo", "PATCH", "/api/foo/extra-patch/{item_id}", pyFile],
      ["foo", "DELETE", "/api/foo/extra-delete/{item_id}", pyFile],
      ["bar", "POST", "/api/bar/extra-post", jsFile],
      ["bar", "PUT", "/api/bar/extra-put/:id", jsFile],
      ["bar", "PATCH", "/api/bar/extra-patch/:id", jsFile],
      ["bar", "DELETE", "/api/bar/extra-delete/:id", jsFile],
    ];
    for (const [service, method, routePath, file] of expected) {
      const key = `${method} ${routePath}`;
      assert.ok(
        redOut.errors.some((e) => e.includes(key) && e.includes(file)),
        `${service} 漏报 ${key}（${file}）：${redOut.errors.join("\n")}`,
      );
      const row = redOut.rows.find((r) => r.service === service);
      assert.ok(row.scan.uncoveredWrites.includes(key), `${service} uncoveredWrites 缺 ${key}`);
    }

    // 负向对照：补声明后转绿
    foo.actions.push(
      { name: "extra-post", title: "补声明 POST", kind: "create", method: "POST", path: "/api/foo/extra-post" },
      { name: "extra-put", title: "补声明 PUT", kind: "update", method: "PUT", path: "/api/foo/extra-put/{item_id}" },
      { name: "extra-patch", title: "补声明 PATCH", kind: "update", method: "PATCH", path: "/api/foo/extra-patch/{item_id}" },
      { name: "extra-delete", title: "补声明 DELETE", kind: "delete", method: "DELETE", path: "/api/foo/extra-delete/{item_id}" },
    );
    bar.actions.push(
      { name: "extra-post", title: "补声明 POST", kind: "create", method: "POST", path: "/api/bar/extra-post" },
      { name: "extra-put", title: "补声明 PUT", kind: "update", method: "PUT", path: "/api/bar/extra-put/:id" },
      { name: "extra-patch", title: "补声明 PATCH", kind: "update", method: "PATCH", path: "/api/bar/extra-patch/:id" },
      { name: "extra-delete", title: "补声明 DELETE", kind: "delete", method: "DELETE", path: "/api/bar/extra-delete/:id" },
    );
    writeManifests();
    const green = runCli(["check", "--json", "--services-dir", servicesDir, "--repos-root", repoRoot]);
    assert.equal(green.status, 0, green.stdout + green.stderr);
    const greenOut = JSON.parse(green.stdout);
    assert.equal(greenOut.ok, true);
    assert.deepEqual(greenOut.errors, []);
    for (const row of greenOut.rows) {
      assert.deepEqual(row.scan.uncoveredWrites, []);
      assert.deepEqual(row.scan.staleActions, []);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ── A2：清单驱动业务闸（Express + 签名凭证）──────────────────────────────────
const SECRET = "guardrail-a2-secret-0123456789";
before(() => {
  process.env.RBAC_IDENTITY_SECRET = SECRET;
});
after(() => {
  delete process.env.RBAC_IDENTITY_SECRET;
  delete process.env.RBAC_IDENTITY_REQUIRE;
});

const GATE_MANIFEST = {
  schema: "rbac-service/v1",
  service: "erp",
  title: "ERP 闸验收",
  domain: "erp",
  kind: "external",
  owner: "erp",
  mode: "enforce",
  rollout: { stage: "enforce", since: "2026-12-25" },
  identity: { require: true, audience: "erp" },
  guard: { unmatched: "deny" },
  actions: [
    { name: "orders-list", title: "订单列表", kind: "read", method: "GET", path: "/erp/orders" },
    { name: "orders-create", title: "创建订单", kind: "create", method: "POST", path: "/erp/orders" },
    { name: "order-read", title: "订单详情", kind: "read", method: "GET", path: "/erp/orders/{order_id}" },
  ],
  roles: [],
};

const GATE_POLICIES = [
  { id: "viewer-read", principal: { kind: "role", id: "erp-viewer" }, resource: "api:erp/orders-list", actions: ["read"], effect: "allow", mode: "enforce" },
  { id: "order-read", principal: { kind: "role", id: "erp-viewer" }, resource: "api:erp/order-read", actions: ["read"], effect: "allow", mode: "enforce" },
  {
    id: "buyer-small-order",
    principal: { kind: "role", id: "erp-buyer" },
    resource: "api:erp/orders-create",
    actions: ["create"],
    effect: "allow",
    mode: "enforce",
    conditions: { field: "args.amount", op: "lte", value: 1000 },
  },
];

function gateApp({ modeOverride = null, onDecision = null, handlerTouch } = {}) {
  const app = express();
  app.use(express.json());
  app.use(
    createManifestBusinessGate({
      manifest: GATE_MANIFEST,
      modeOverride,
      onDecision,
      authorize: async (input) => {
        const r = evaluate({
          principal: input.principal,
          action: input.action,
          resource: input.resource,
          policies: GATE_POLICIES,
          defaultEffect: "deny",
          context: input.context,
        });
        return { decision: r.decision === true, verdict: r.verdict, policyId: r.policyId ?? null, reason: r.reason, enforced: r.enforced === true };
      },
    }),
  );
  app.get("/erp/orders", (_req, res) => {
    handlerTouch?.();
    res.json({ ok: true, orders: [] });
  });
  app.post("/erp/orders", (_req, res) => {
    handlerTouch?.();
    res.json({ ok: true, created: true });
  });
  app.get("/erp/orders/:order_id", (req, res) => {
    handlerTouch?.();
    res.json({ ok: true, id: req.params.order_id });
  });
  app.post("/erp/undeclared", (_req, res) => {
    handlerTouch?.();
    res.json({ ok: true, leaked: true });
  });
  return app;
}

async function withServer(app, fn) {
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    return await fn(async (method, p, { token, body, headers = {} } = {}) => {
      const h = { ...headers };
      if (token) h["x-rbac-identity"] = token;
      if (body !== undefined) h["content-type"] = "application/json";
      const res = await fetch(`${base}${p}`, {
        method,
        headers: h,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, headers: Object.fromEntries(res.headers.entries()), body: await res.json().catch(() => ({})) };
    });
  } finally {
    server.close();
  }
}

function signedFor(principal, { audience = "erp", ttlSec = 600, now = Date.now() } = {}) {
  return signIdentity(principal, { secret: SECRET, audience, ttlSec, now });
}

test("A2：未授权写与条件不满足写 403 RBAC_DENIED，清单外写 403 RBAC_ROUTE_UNMAPPED，handler 均不执行", async () => {
  let touched = 0;
  await withServer(gateApp({ handlerTouch: () => touched++ }), async (call) => {
    const viewer = signedFor({ kind: "agent", id: "erp-viewer-bot", roleId: "erp-viewer" });
    const denied = await call("POST", "/erp/orders", { token: viewer, body: { amount: 10 } });
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, "RBAC_DENIED");
    assert.equal(denied.body.resource, "api:erp/orders-create");
    assert.equal(denied.body.action, "create");
    assert.equal(touched, 0, "未授权写不得进入 handler");

    const buyer = signedFor({ kind: "agent", id: "erp-buyer-bot", roleId: "erp-buyer" });
    const condFail = await call("POST", "/erp/orders", { token: buyer, body: { amount: 5000 } });
    assert.equal(condFail.status, 403);
    assert.equal(condFail.body.code, "RBAC_DENIED");
    assert.equal(touched, 0, "条件不满足写不得进入 handler");

    const condAllow = await call("POST", "/erp/orders", { token: buyer, body: { amount: 500 } });
    assert.equal(condAllow.status, 200);
    assert.equal(touched, 1);

    const unmapped = await call("POST", "/erp/undeclared", { token: viewer, body: {} });
    assert.equal(unmapped.status, 403);
    assert.equal(unmapped.body.code, "RBAC_ROUTE_UNMAPPED");
    assert.equal(unmapped.body.service, "erp");
    assert.equal(unmapped.body.method, "POST");
    assert.equal(unmapped.body.path, "/erp/undeclared");
    assert.equal(touched, 1, "清单外写不得进入 handler");
  });
});

test("A2：shadow 档 unauthorised 写只记不拦，响应带 x-rbac-mode=shadow 且 handler 执行", async () => {
  const decisions = [];
  let touched = 0;
  const app = gateApp({
    modeOverride: "shadow",
    onDecision: ({ payload, out, mode }) => decisions.push({ payload, out, mode }),
    handlerTouch: () => touched++,
  });
  await withServer(app, async (call) => {
    const viewer = signedFor({ kind: "agent", id: "erp-viewer-bot", roleId: "erp-viewer" });
    const res = await call("POST", "/erp/orders", { token: viewer, body: { amount: 10 } });
    assert.equal(res.status, 200);
    assert.equal(touched, 1, "shadow 档只记不拦");
    assert.equal(res.headers["x-rbac-mode"], "shadow");
    assert.equal(res.headers["x-rbac-verdict"], "deny");
    assert.equal(decisions.length, 1);
    assert.equal(decisions[0].mode, "shadow");
    assert.equal(decisions[0].out.decision, false);
    assert.equal(decisions[0].payload.resource, "api:erp/orders-create");
  });
});

test("A2：缺/坏凭证 401 RBAC_IDENTITY_INVALID 不回退（带伪身份头也不放行），handler 不执行", async () => {
  let touched = 0;
  await withServer(gateApp({ handlerTouch: () => touched++ }), async (call) => {
    const missing = await call("POST", "/erp/orders", {
      body: { amount: 10 },
      headers: { "x-facet-agent-id": "erp-buyer-bot", "x-facet-role-id": "erp-buyer" },
    });
    assert.equal(missing.status, 401);
    assert.equal(missing.body.code, "RBAC_IDENTITY_INVALID");
    assert.equal(missing.body.reasonCode, "RBAC_IDENTITY_REQUIRED");

    const malformed = await call("GET", "/erp/orders", { token: "rbac1.bad.token" });
    assert.equal(malformed.status, 401);
    assert.equal(malformed.body.code, "RBAC_IDENTITY_INVALID");
    assert.ok(["MALFORMED", "BAD_SIGNATURE"].includes(malformed.body.reasonCode), `got ${malformed.body.reasonCode}`);

    const valid = signedFor({ kind: "agent", id: "erp-buyer-bot", roleId: "erp-buyer" });
    const [h, p, sig] = valid.split(".");
    const forged = [h, p, `${sig.slice(0, -1)}${sig.endsWith("A") ? "B" : "A"}`].join(".");
    const badSignature = await call("POST", "/erp/orders", { token: forged, body: { amount: 10 } });
    assert.equal(badSignature.status, 401);
    assert.equal(badSignature.body.code, "RBAC_IDENTITY_INVALID");
    assert.equal(badSignature.body.reasonCode, "BAD_SIGNATURE");

    const wrongAudience = signedFor({ kind: "agent", id: "erp-buyer-bot", roleId: "erp-buyer" }, { audience: "other-service" });
    const badAud = await call("POST", "/erp/orders", { token: wrongAudience, body: { amount: 10 } });
    assert.equal(badAud.status, 401);
    assert.equal(badAud.body.code, "RBAC_IDENTITY_INVALID");
    assert.equal(badAud.body.reasonCode, "BAD_AUDIENCE");

    assert.equal(touched, 0, "缺/坏凭证不得回退进 handler");
  });
});

// ── A3：ERP 垂直仓 FastAPI 扫描与清单对齐 ─────────────────────────────────────
test("A3：erp / agriculture / restaurant / hotel / ecommerce 独立清单齐备且动作数固定", () => {
  const expected = { erp: 154, agriculture: 18, restaurant: 24, hotel: 5, ecommerce: 74 };
  for (const [service, count] of Object.entries(expected)) {
    const file = path.join(SERVICES_DIR, `${service}.json`);
    assert.ok(fs.existsSync(file), `缺少独立清单：${service}.json`);
    const m = normalizeServiceManifest(JSON.parse(fs.readFileSync(file, "utf8")));
    assert.equal(m.service, service);
    assert.equal(m.actions.length, count, `${service} 动作数`);
    for (const a of m.actions) assert.equal(a.resource, `api:${service}/${a.name}`);
    assert.ok(m.scan, `${service} 应配置 scan 以便构建期核对写路由`);
    assert.equal(m.scan.framework, "fastapi");
    assert.equal(m.scan.repo, "fd-erp-vertical-api");
  }
  const erpRaw = JSON.parse(fs.readFileSync(path.join(SERVICES_DIR, "erp.json"), "utf8"));
  assert.deepEqual(erpRaw.scan.files, [
    "fd_erp_vertical_api/app.py",
    "fd_erp_vertical_api/faces.py",
    "fd_erp_vertical_api/trade.py",
  ]);
});

const REPOS_ROOT = findReposRoot();

test(
  "A3：ERP 供应链 app.py+faces.py+trade.py 154/154 全覆盖，uncoveredWrites=[]，staleActions=[]；三个垂直清单同仓全覆盖",
  { skip: REPOS_ROOT ? false : "sibling fd-erp-vertical-api not in checkout (public snapshot)" },
  () => {
    const repoPath = path.join(REPOS_ROOT, "fd-erp-vertical-api");
    const expectedRoutes = { erp: 154, agriculture: 18, restaurant: 24, hotel: 5, ecommerce: 74 };
    for (const [service, routes] of Object.entries(expectedRoutes)) {
      const raw = JSON.parse(fs.readFileSync(path.join(SERVICES_DIR, `${service}.json`), "utf8"));
      const m = normalizeServiceManifest(raw);
      const scanned = scanRepoRoutes(repoPath, m.scan);
      assert.deepEqual(scanned.missingFiles, [], `${service} 扫描文件缺失`);
      assert.equal(scanned.routes.length, routes, `${service} 扫描路由数`);
      const cov = checkManifestCoverage(m, scanned.routes);
      assert.equal(cov.ok, true, `${service}: ${cov.errors.join("；")}`);
      assert.equal(cov.covered, routes, `${service} 覆盖数`);
      assert.deepEqual(cov.uncoveredWrites, [], `${service} uncoveredWrites`);
      assert.deepEqual(cov.staleActions, [], `${service} staleActions`);
    }

    const checked = runCli(["check", "--json", "--service", "erp", "--repos-root", REPOS_ROOT]);
    assert.equal(checked.status, 0, checked.stdout + checked.stderr);
    const out = JSON.parse(checked.stdout);
    const erp = out.rows.find((r) => r.service === "erp");
    assert.ok(erp?.scan, "check 必须产出 erp scan 结果");
    assert.equal(erp.scan.covered, 154);
    assert.equal(erp.scan.routes, 154);
    assert.deepEqual(erp.scan.uncoveredWrites, []);
    assert.deepEqual(erp.scan.staleActions, []);
  },
);

// ── A4：Coding 工作区 acp-chat 清单 × Express 扫描 × 运行时 wire 表 ──────────────
test("A4：acp-chat（scan.repo=self）46/46 路由全覆盖（28 写+18 读），28 条写路由与 wire 表 resource/rbacAction 逐条相等", () => {
  const raw = JSON.parse(fs.readFileSync(path.join(SERVICES_DIR, "acp-chat.json"), "utf8"));
  const m = normalizeServiceManifest(raw);
  assert.equal(m.scan.repo, "self");
  assert.equal(m.scan.framework, "express");
  assert.equal(m.scan.prefix, "/api/acp-chat");
  assert.ok(m.scan.files.includes("facet/acp-chat.js"));

  const scanned = scanRepoRoutes(ROOT, m.scan);
  assert.deepEqual(scanned.missingFiles, []);
  assert.equal(scanned.routes.length, 46);
  assert.equal(m.actions.length, 46);

  const cov = checkManifestCoverage(m, scanned.routes);
  assert.equal(cov.ok, true, cov.errors.join("；"));
  assert.equal(cov.covered, 46);
  assert.deepEqual(cov.uncoveredWrites, []);
  assert.deepEqual(cov.staleActions, []);

  let writeRoutes = 0;
  let readRoutes = 0;
  const writeByAction = new Map();
  for (const r of scanned.routes) {
    const declared = matchManifestRoute(m, r.method, r.path);
    assert.ok(declared, `清单未声明 ${r.method} ${r.path}`);
    if (!["POST", "PUT", "PATCH", "DELETE"].includes(r.method)) {
      readRoutes += 1;
      continue;
    }
    writeRoutes += 1;
    const wire = matchBusinessRoute(r.method, r.path);
    assert.ok(wire, `wire 表缺写路由 ${r.method} ${r.path}`);
    assert.equal(wire.resource, declared.resource, `${r.method} ${r.path} resource 必须与清单一致`);
    assert.equal(wire.rbacAction, declared.rbacAction, `${r.method} ${r.path} rbacAction 必须与清单一致`);
    writeByAction.set(declared.name, { wire, declared });
  }
  assert.equal(writeRoutes, 28);
  assert.equal(readRoutes, 18);

  // 验收点名的语义映射
  assert.equal(writeByAction.get("turn").declared.rbacAction, "update");
  assert.equal(writeByAction.get("turn").wire.rbacAction, "update");
  assert.equal(writeByAction.get("pty-open").declared.rbacAction, "call");
  assert.equal(writeByAction.get("pty-open").wire.rbacAction, "call");
  assert.equal(writeByAction.get("workspace-entry-delete").declared.rbacAction, "delete");
  assert.equal(writeByAction.get("workspace-entry-delete").wire.rbacAction, "delete");
});

// A1/A4 负向对照跑在真实内部系统源码上：存量系统改路由（追加未声明写路由）必须即红，
// 补声明后转绿——而不是只对临时拼的玩具 Express 片段成立。
test("A1/A4：真实 facet/acp-chat.js 追加未声明写路由 → exit 1 点名 METHOD path 与源文件，补声明后转绿", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rbac-guardrail-acp-chat-"));
  try {
    const reposRoot = path.join(tmp, "repos");
    const servicesDir = path.join(tmp, "services");
    const repoDir = path.join(reposRoot, "acp-chat-copy");
    fs.mkdirSync(path.join(repoDir, "facet"), { recursive: true });
    fs.mkdirSync(servicesDir, { recursive: true });

    const realSource = fs.readFileSync(path.join(ROOT, "facet/acp-chat.js"), "utf8");
    const probePath = "/api/acp-chat/__guardrail-probe";
    fs.writeFileSync(
      path.join(repoDir, "facet/acp-chat.js"),
      `${realSource}\nrouter.post("${probePath}", (_req, res) => res.json({ ok: true }));\n`,
    );

    const manifest = JSON.parse(fs.readFileSync(path.join(SERVICES_DIR, "acp-chat.json"), "utf8"));
    manifest.scan = { ...manifest.scan, repo: "acp-chat-copy" };
    const writeManifest = () =>
      fs.writeFileSync(path.join(servicesDir, "acp-chat.json"), JSON.stringify(manifest, null, 2));
    writeManifest();

    const red = runCli(["check", "--json", "--services-dir", servicesDir, "--repos-root", reposRoot]);
    assert.equal(red.status, 1, red.stdout + red.stderr);
    const redOut = JSON.parse(red.stdout);
    assert.equal(redOut.ok, false);
    assert.ok(
      redOut.errors.some((e) => e.includes(`POST ${probePath}`) && e.includes("facet/acp-chat.js")),
      `必须点名 POST ${probePath} 与源文件 facet/acp-chat.js：${redOut.errors.join("\n")}`,
    );
    const redRow = redOut.rows.find((r) => r.service === "acp-chat");
    assert.equal(redRow.scan.routes, 47, "真实 46 条路由 + 1 条探针写路由");
    assert.equal(redRow.scan.covered, 46);
    assert.deepEqual(redRow.scan.uncoveredWrites, [`POST ${probePath}`]);

    // 负向对照：补声明后转绿
    manifest.actions.push({ name: "guardrail-probe", title: "护栏探针写路由", kind: "create", method: "POST", path: probePath });
    writeManifest();
    const green = runCli(["check", "--json", "--services-dir", servicesDir, "--repos-root", reposRoot]);
    assert.equal(green.status, 0, green.stdout + green.stderr);
    const greenOut = JSON.parse(green.stdout);
    assert.equal(greenOut.ok, true);
    const greenRow = greenOut.rows.find((r) => r.service === "acp-chat");
    assert.equal(greenRow.scan.routes, 47);
    assert.equal(greenRow.scan.covered, 47);
    assert.deepEqual(greenRow.scan.uncoveredWrites, []);
    assert.deepEqual(greenRow.scan.staleActions, []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});