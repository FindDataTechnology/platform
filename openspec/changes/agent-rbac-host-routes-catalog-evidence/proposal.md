---
lane: fix
stories:
  - us-rbac-host-routes-catalog
---

# Change: agent-rbac-host-routes-catalog-evidence

## Why

`us-rbac-host-routes-catalog` 的实现已经落地在 `scripts/rbac-host-wire-gen.mjs`、`scripts/rbac-host-inventory.mjs`、`lib/rbac-host-routes.js`、`rbac/services/facet-host.json` 与 `test/rbac-host-wire.test.mjs` / `test/rbac-host-inventory.test.mjs`（2026-12-25 首轮收编，2026-12-26 随 `facet-host` 清单切 enforce），但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop 的实时缺口扫描因此持续把它列为 story gap。

同时，后续工作包新增了 `/api/agent/monitoring/*` 与 `/api/marketing/*` 宿主路由后没有重新运行生成器，`node scripts/rbac-host-wire-gen.mjs --check` 在 2026-12-28 基线上报 `STALE lib/rbac-host-routes.js` / `STALE rbac/services/facet-host.json`（2 处过期），`HOST_INVENTORY` 仍有 15 条未映射写路由（含 6 条 `/api/marketing` 与 1 条 `/api/agent/monitoring/events`，不只是 `/api/rbac` 控制面）。本 change 只做验收收口：按确定性生成器重生成两份生成物、补盘点器展开能力的可执行契约测试、建立 story-evidence change 并登记 `links.changes`，不改变生成规则与 RBAC 运行时行为，也不把故事状态手改为 verified。

## Stories

- `us-rbac-host-routes-catalog` — 宿主 `/api/*` 写路由自动收编为 `api:facet-host/<action>` 规范动作并配套可校验清单（r-builder / r-owner / r-agent）。

## What Changes

1. 重跑确定性生成器 `node scripts/rbac-host-wire-gen.mjs`：
   - `lib/rbac-host-routes.js` 补入 7 条写路由（`POST /api/agent/monitoring/events` 与 `/api/marketing` 的 campaigns / inquiries / leads / public inquiries 6 条），`rbac/services/facet-host.json` 同步从 429 写 + 457 读（886 动作）更新为 436 写 + 468 读（904 动作），生成器 `--check` 恢复通过；
   - 未映射写路由从 15 条（含 `/api/marketing` 6 条、`/api/agent` 1 条）收敛为 8 条且全部是 `/api/rbac` 控制面。
2. `test/rbac-host-inventory.test.mjs` 新增第 5 条契约测试：用临时 fixture 锁定盘点器对工厂默认挂载 `{ mount = "/api/demo" }`、同文件字符串常量 `${RELAY_PREFIX}` 与 `for (const gesture of ["accept", "ignore"])` 模板路由的展开结果。
3. 新增 `acceptance.yaml`：以 `command-succeeds` 绑定蓝图 A1 的 when 命令链（inventory + wire-gen `--check` + onboarding check `--service facet-host` + RBAC 契约测试套件），声明覆盖 `us-rbac-host-routes-catalog.A1`。
4. 新增 `specs/rbac-host-routes/spec.md` 规格增量并同步 `openspec/specs/rbac-host-routes/spec.md`。
5. `product-blueprints/agent-rbac.yaml`：
   - 为 `us-rbac-host-routes-catalog` 登记 `links.changes: [agent-rbac-host-routes-catalog-evidence]`（`status: ready` 保持不改）；
   - 把 A1 `then` 的 2026-12-25 旧快照同步为 2026-12-28 实测口径（904 动作 / 959 盘点 / 129 tests / `facet-host` `mode=enforce`，并保留「未映射仅 `/api/rbac` 控制面」判据）；
   - 追加 history v43 记录本次收口。

## 判据口径

- `node scripts/rbac-host-inventory.mjs` → `HOST_INVENTORY total=959 reads=484 writes=475 mappedWrites=467 unmappedWrites=8`，未映射仅 `/api/rbac` 控制面。
- `node scripts/rbac-host-wire-gen.mjs --check` → `HOST_WIRE_CHECK OK HOST_WIRE actions=904 writes=436 reads=468`。
- `node scripts/rbac-onboarding.mjs check --service facet-host` → `RBAC_ONBOARDING_CHECK OK services=1 actions=904 errors=0 warnings=0`（`facet-host [internal/enforce] roles=3 scan=off`）。
- `node --test test/rbac-host-wire.test.mjs test/rbac-host-inventory.test.mjs test/rbac-*.test.mjs test/team-rbac-build.test.mjs` → `tests 129 / pass 128 / fail 0 / skipped 1`（新增默认挂载/常量/for-of 展开契约测试）。
- `facet-host` 清单自 2026-12-26 起 `mode=enforce` / `rollout.stage=enforce`（`identity.require=true`），原 A1 文本的 `mode=shadow` 与 656 动作是 2026-12-25 历史快照，本次只同步实测口径，不改故事正文语义与 status。

## Non-goals

- 不改 `scripts/rbac-host-wire-gen.mjs` 的生成规则、动作命名或 `lib/rbac-wire.js` 的显式映射表；
- 不改 `facet/`、`server/` 的任何业务路由，不改 `rbac/services/facet-host.json` 的 mode/rollout/identity；
- 不改 `product-blueprints/agent-rbac.yaml` 的故事 `status`（保持 `ready`，verified 由 Tide gate/verdict 按证据判定）；
- 不改历史归档 change，不在本轮重新发布生产。

## Impact

- 生成物：`lib/rbac-host-routes.js`、`rbac/services/facet-host.json`（由生成器重写）。
- 测试：`test/rbac-host-inventory.test.mjs`（+1 条展开契约测试）。
- 文档/规格：`openspec/changes/agent-rbac-host-routes-catalog-evidence/*`、`openspec/specs/rbac-host-routes/spec.md`、`product-blueprints/agent-rbac.yaml`（links + A1 实测快照 + history v43）。