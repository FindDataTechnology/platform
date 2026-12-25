// 宿主路由入清单盘点脚本（scripts/rbac-host-inventory.mjs）的契约测试：
// 扫描必须能识别宿主真实路由规模，且已入清单的 acp-chat/packs 写路由应全部算作已映射。
import assert from "node:assert/strict";
import { test } from "node:test";
import { groupRoutes, scanHost } from "../scripts/rbac-host-inventory.mjs";

test("宿主扫描覆盖 facet/server 路由且有读写规模", () => {
  const routes = scanHost();
  assert.ok(routes.length >= 500, `路由数过少：${routes.length}`);
  assert.ok(routes.some((r) => r.method === "POST" && r.path.startsWith("/api/")));
  assert.ok(routes.some((r) => r.method === "GET" && r.path.startsWith("/api/")));
});

test("已入清单的 acp-chat 与 packs 写路由全部识别为已映射", () => {
  const routes = scanHost();
  const groups = new Map(groupRoutes(routes).map((g) => [g.service, g]));
  const acp = groups.get("/api/acp-chat");
  assert.ok(acp, "缺少 /api/acp-chat 分组");
  assert.equal(acp.writes, 24);
  assert.equal(acp.unmappedWrites, 0);
  const packs = groups.get("/api/packs");
  assert.ok(packs, "缺少 /api/packs 分组");
  assert.ok(packs.mappedWrites >= 1);
});
