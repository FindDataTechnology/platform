import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { matchBusinessRoute, businessRouteCatalog } from "../lib/rbac-wire.js";
import { scanHost } from "../scripts/rbac-host-inventory.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("宿主 /api/* 写路由自动收编表与 facet-host 清单和源码一致", () => {
  const out = execFileSync(process.execPath, [path.join(ROOT, "scripts/rbac-host-wire-gen.mjs"), "--check"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.match(out, /HOST_WIRE_CHECK OK/);
});

test("facet-host 清单覆盖绝大多数宿主写路由，剩余未映射只应是 /api/rbac 控制面", () => {
  const host = JSON.parse(fs.readFileSync(path.join(ROOT, "rbac", "services", "facet-host.json"), "utf8"));
  assert.equal(host.service, "facet-host");
  assert.equal(host.mode, "enforce");
  assert.equal(host.rollout?.stage, "enforce");
  assert.equal(host.identity?.require, true);
  assert.ok(host.actions.length > 500);
  const writes = host.actions.filter((a) => a.kind !== "read");
  assert.ok(writes.length > 300);
  const viewer = host.roles.find((r) => r.id === "viewer");
  const admin = host.roles.find((r) => r.id === "admin");
  assert.ok(viewer.actions.every((name) => host.actions.find((a) => a.name === name)?.kind === "read"));
  assert.deepEqual(admin.actions, ["*"]);

  const unmapped = scanHost().filter(
    (r) => ["POST", "PUT", "PATCH", "DELETE"].includes(r.method) && !matchBusinessRoute(r.method, r.path.replace(/\{[^}]+\}/g, "x")),
  );
  // The /api/rbac control plane is exempt from business-action mapping and
  // grows with RBAC features (12 write routes as of 2026-12-30); what matters
  // is that NO non-RBAC host write escapes the catalog.
  assert.ok(unmapped.length <= 20, `unmapped host writes: ${unmapped.map((r) => `${r.method} ${r.path}`).join(", ")}`);
  assert.ok(unmapped.every((r) => r.path.startsWith("/api/rbac")), "未映射写路由应只剩 /api/rbac 控制面");
});

test("代表性宿主写路由命中规范动作 api:facet-host/<action>（不再回退带实例 id 的 raw path）", () => {
  const cases = [
    ["POST", "/api/fleets/fleet_123/console/publish", "create"],
    ["DELETE", "/api/fleets/fleet_123/members/member_456", "delete"],
    ["PATCH", "/api/fleets/fleet_123", "update"],
    ["POST", "/api/memory/promotions/accept", "create"],
    ["POST", "/api/fleet-architect/draft", "create"],
    ["POST", "/api/steward/remember", "create"],
    ["POST", "/api/bots/relay/send", "create"],
    ["DELETE", "/api/blueprints/bp_1/trial-signoff", "delete"],
    ["POST", "/api/expose/machines/machine_1/rotate-token", "create"],
  ];
  for (const [method, runtimePath, kind] of cases) {
    const wire = matchBusinessRoute(method, runtimePath);
    assert.ok(wire, `${method} ${runtimePath} 应命中规范动作`);
    assert.equal(wire.service, "facet-host");
    assert.equal(wire.kind, kind);
    assert.match(wire.resource, /^api:facet-host\/[a-z][a-z0-9-]{1,38}$/);
    assert.equal(wire.resource, `api:facet-host/${wire.name}`);
  }
  assert.equal(
    matchBusinessRoute("POST", "/api/expose/machines/machine_a/rotate-token")?.resource,
    "api:facet-host/expose-machines-id-rotate-token",
    "expose 机器令牌轮换必须收编为独立规范动作（不得回退 raw path）",
  );
  // 同一动作不同实例 → 同一个资源
  assert.equal(
    matchBusinessRoute("POST", "/api/fleets/fleet_a/console/publish").resource,
    matchBusinessRoute("POST", "/api/fleets/fleet_b/console/publish").resource,
  );
  // 控制面不走业务动作目录（rbacMiddleware 自己豁免，不重复登记）
  assert.equal(matchBusinessRoute("POST", "/api/rbac/check"), null);
  assert.equal(matchBusinessRoute("POST", "/api/unknown/thing"), null);
});

test("规范动作目录无重复资源，且全部仍为 api: 前缀", () => {
  const catalog = businessRouteCatalog();
  assert.ok(catalog.length >= 320);
  const resources = catalog.map((r) => r.resource);
  assert.equal(new Set(resources).size, resources.length);
  assert.ok(resources.every((r) => r.startsWith("api:")));
});