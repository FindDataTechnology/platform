---
lane: fix
stories:
  - us-rbac-host-routes-inventory
---

# Change: agent-rbac-host-routes-inventory-evidence

## Why

`us-rbac-host-routes-inventory` 的实现与判据已落地在基线 `4bd46500a9`：`scripts/rbac-host-inventory.mjs` 以只读静态扫描盘点 `facet/` 与 `server/` 的 Express 路由（解析同文件 `app.use` 前缀、工厂默认挂载 `{ mount = "/api/x" }`、同文件字符串常量 `${NAME}` 与 `for (const x of [...])` 模板展开），按服务汇总读/写并对照 `lib/rbac-wire.js` 标出已映射/未映射写路由；`test/rbac-host-inventory.test.mjs` 锁定扫描可重复、去重、`/api/acp-chat` 与 `/api/packs` 写路由全映射、CLI 汇总行与扫描统计自洽及 `--service`/`--json` 输出。

但蓝图故事 `us-rbac-host-routes-inventory` 没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描（`lib/goal-loop-scanner.js` 的 no-carrier 判定）因而持续把它列为 story gap，证据链无法闭合。

同时 A1 的 `then` 仍写着 2026-12-25 首次盘点快照（total=711 reads=331 writes=380 mappedWrites=25 unmappedWrites=355、acp-chat 24 写）；当前基线上后续路由新增与 `facet-host` 收编（生成物 436 写 + 468 读）已让实测口径变为 `HOST_INVENTORY total=961 reads=484 writes=477 mappedWrites=469 unmappedWrites=8`，未映射写路由仅剩 `/api/rbac` 控制面 8 条，`/api/acp-chat` 28 条写与 `/api/packs` 1 条写全部已映射。本 change 只做验收收口：核对当前行为、声明可复跑判据、建立 story-evidence change 并登记 `links.changes`，同步 A1 实测快照，不改盘点器/映射运行时行为，不手改故事 `status: verified`。

## Stories

- `us-rbac-host-routes-inventory` — 作为 r-builder，用只读脚本盘清 facet/server 的 Express 路由规模并按服务列出已映射/未映射写路由，逐服务入清单有可重复基线，不再靠 grep 估数。

## What Changes

1. 新增 `openspec/changes/agent-rbac-host-routes-inventory-evidence/acceptance.yaml`：以 `command-succeeds` 把 `us-rbac-host-routes-inventory.A1` 绑定到 `node scripts/rbac-host-inventory.mjs && node --test test/rbac-host-inventory.test.mjs`（命令自包含，不依赖数据库或外部服务）。
2. 新增 `specs/rbac-host-routes/spec.md` 规格增量并同步 `openspec/specs/rbac-host-routes/spec.md`：锁住只读盘点口径（total = reads + writes、writes = mappedWrites + unmappedWrites、同 method+path 去重、重复扫描一致）、按服务分组与 `--service`/`--json` 查询、`/api/acp-chat` 与 `/api/packs` 写路由全映射，以及 CLI 输出与扫描统计一致。
3. 在 `product-blueprints/agent-rbac.yaml`：
   - 为 `us-rbac-host-routes-inventory` 登记 `links.changes: [agent-rbac-host-routes-inventory-evidence]`（`status: ready` 保持不改，verified 由 Tide gate/verdict 按证据判定）；
   - 把 A1 `then` 的 2026-12-25 旧快照同步为当前 2026-12-29 实测口径（保留 `/api/acp-chat` ≥24 写与 `/api/packs` 1 写全部识别已映射的判据）；
   - 蓝图 `version: 51 → 52`，`updated: 2026-12-29`，追加 `history` v52。
4. 补全工作包文档交付物 `docs/tide/sprints/sprint-20261229-000715/pkt-001-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）。

## 判据口径

- `node scripts/rbac-host-inventory.mjs` → `HOST_INVENTORY total=961 reads=484 writes=477 mappedWrites=469 unmappedWrites=8`；未映射写路由 8 条全部以 `/api/rbac` 开头（控制面）。
- `node scripts/rbac-host-inventory.mjs --service /api/acp-chat` → `HOST_INVENTORY total=45 reads=17 writes=28 mappedWrites=28 unmappedWrites=0`（≥24 写全部已映射）。
- `node scripts/rbac-host-inventory.mjs --service /api/packs` → `HOST_INVENTORY total=2 reads=1 writes=1 mappedWrites=1 unmappedWrites=0`。
- `node --test test/rbac-host-inventory.test.mjs` → `tests 5 / pass 5 / fail 0`，覆盖扫描可重复/去重、acp-chat 与 packs 写路由全映射、CLI 汇总行与扫描统计一致、默认挂载/常量/for-of 模板展开、`--service`/`--json` 输出。
- 原 A1 的 `711/331/380/25/355` 与 `acp-chat 24 写` 为 2026-12-25 首次盘点快照（当时 `facet-host` 未收编），本次只同步实测口径，不改故事正文语义与 `status: ready`。

## Non-goals

- 不改 `scripts/rbac-host-inventory.mjs` 的扫描/映射规则，不改 `lib/rbac-wire.js` / `lib/rbac-host-routes.js` / `rbac/services/facet-host.json`；
- 不改 `facet/`、`server/` 的任何业务路由；
- 不改 `product-blueprints/agent-rbac.yaml` 的故事 `status`（保持 `ready`，不手改 verified）；
- 不改历史归档 change，不重跑生产发布。

## Impact

- 文档/规格：`product-blueprints/agent-rbac.yaml`（links + A1 实测快照 + version 52 + history v52）、`openspec/changes/agent-rbac-host-routes-inventory-evidence/*`、`openspec/specs/rbac-host-routes/spec.md`、`docs/tide/sprints/sprint-20261229-000715/pkt-001-change-summary/instance.json`。
- 代码/测试：复用既有 `scripts/rbac-host-inventory.mjs` 与 `test/rbac-host-inventory.test.mjs`（判据全绿，不新增依赖）。