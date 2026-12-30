---
stories:
  - us-wx-listing-review
---

# Change: wanxing-listing-review-evidence

## Why

`product-blueprints/wanxing.yaml` 的 `us-wx-listing-review`（服务上架有审核闸，未过审不进目录）已是 ready，但 `links.changes` 为空，也没有承载它的 change 与 `acceptance.yaml`，两条验收场景 `acc-wx-lr-1` / `acc-wx-lr-2` 没有可复跑的 proven producer。

上架审核闸与公开目录实现已经落在兄弟仓 `fd-wanxing`（`services/fleet-observer/workload-plane.js` / `observer.js`，公开目录面在 `services/wanxing-facade/console.js`）：

- `POST /api/fleet/v1/workloads/:id/listing/submit` 提交上架后 `listing.status=pending`；
- `POST /api/fleet/v1/workloads/:id/listing/reject` 驳回后 `listing.status=rejected`，`rejection_reason` 写入账本并在提供者侧 workload 视图与 `GET /api/fleet/v1/listings?status=rejected` 可见；
- 公开目录 `GET /api/fleet/v1/catalog/workloads*`（observer）与匿名公开面 `GET /api/wanxing/v1/catalog/workloads*`（wanxing-facade）只列 `listing_status=approved && status=online` 的服务，pending/rejected 均不可见（目录详情返回 404 `CATALOG_WORKLOAD_NOT_FOUND`）；
- 审核通过后目录行带 `pricing`（来自声明 `unit_price_usd`）、`calling_method`、`description`、`category` 等字段，与提交一致。

本 change 只补故事证据载体与真跑判据，不改已经生效的上架/目录行为，不改故事正文与 ready 状态（不把故事标成 verified）。本轮基于当前 main 重新落地，不触碰 `lib/rbac-host-routes.js` / `rbac/services/facet-host.json` / `server.js` 等并发冲突文件。

## What Changes

1. 新增 `scripts/wanxing-listing-review-probe.mjs`：直接加载兄弟仓 `fd-wanxing` 的 fleet-observer 与 wanxing-facade 公开目录路由（真实 Express 应用 + 真实 SQLite 账本 + 真实回环 HTTP 上游，不触网、不读本机凭据），真跑两条场景：
   - `acc-wx-lr-1`：声明一份待上架服务（含定价 `unit_price_usd=0.015` 与调用方式 `calling_method` 等提交字段）→ 提交上架进入 `pending`（observer 与匿名公开目录均不可见）→ 审核驳回 `rejected` → 公开目录列表（observer 与匿名公开面）无该服务、目录详情 404 `CATALOG_WORKLOAD_NOT_FOUND`；提供者侧 `GET /api/fleet/v1/workloads/:id` 与 `GET /api/fleet/v1/listings?status=rejected` 均可见 `rejection_reason`，`listed=false`。
   - `acc-wx-lr-2`：同一服务驳回后重新提交上架并审核通过 `approved` → 再查公开目录（observer 列表/详情与匿名公开面列表/详情），服务出现且 `pricing`、`calling_method`、`description`、`category`、`display_name`、`kind`、`owner` 等字段与提交一致，稳定入口路径正确。
2. 扩展 `scripts/test-wanxing-runtime-stories.mjs`：新增 `us-wx-listing-review.acc-wx-lr-1` / `acc-wx-lr-2` 判据，定位兄弟仓 `fd-wanxing` 含上架审核闸实现的检出（支持 `FD_WANXING_ROOT` 覆盖并扫描 `git worktree list`，无可运行检出时在临时目录检出钉住提交回执的 `d88d9f9` 复用 `node_modules`，跑完清理），缺失或断言失败时具名报红（不 skip）。
3. 新增 change 级 `acceptance.yaml`，以 2 条 dotted 场景声明覆盖 `us-wx-listing-review` 的两条 Given/When/Then。
4. 在 `product-blueprints/wanxing.yaml` 的 `us-wx-listing-review` 登记 `links.changes: [wanxing-listing-review-evidence]`，追加蓝图 history v34（version 33 → 34，updated 2026-12-29）；故事正文、`status: ready` 与验收场景不变（不标 verified）。

## Stories

- `us-wx-listing-review` — 服务上架有审核闸，未过审不进目录：服务提供者提交服务上架后经审核才出现在目录，未过审时目录不可见，目录里的服务都过了同一道闸。

## 判据口径

- `acc-wx-lr-1`：Given「一份待上架的服务声明（含定价与调用方式字段）」= workload 声明携带 `unit_price_usd` 且 listing 提交携带 `calling_method`；When「提交上架且审核未通过」= `listing/submit` 后 `listing/reject`；Then「服务不在公共目录出现；提供者侧可见未过审原因」= observer 与匿名公开目录列表均不含该 id、目录详情均 404 `CATALOG_WORKLOAD_NOT_FOUND`，提供者 workload 视图与 `listings?status=rejected` 含 `rejection_reason`。
- `acc-wx-lr-2`：Given「同一服务审核通过后」= 同一声明与其 listing 提交经驳回后重新提交并 `listing/approve`；When「再查目录」= `GET /api/fleet/v1/catalog/workloads`、`GET /api/fleet/v1/catalog/workloads/:id` 与匿名 `GET /api/wanxing/v1/catalog/workloads*`；Then「服务出现在目录且字段与提交一致」= 四处目录行 `pricing` / `calling_method` / `description` / `category` 与提交逐字段相等。

## Non-goals

- 不在本仓重复实现上架审核闸或目录逻辑，不改兄弟仓 `fd-wanxing` 的代码或测试；
- 不改 `product-blueprints/wanxing.yaml` 的故事正文、acceptance 文本与 ready 状态（不手改 verified）；
- 不触碰 `lib/rbac-host-routes.js` / `rbac/services/facet-host.json` / `server.js` 等并发冲突文件；
- 不执行生产写入或读取本机生产凭据（探针只在 127.0.0.1 起真实 observer/facade/上游实例与临时 SQLite 数据根）。

## Impact

- 文档：`product-blueprints/wanxing.yaml`（仅 links.changes + history v34）、`openspec/changes/wanxing-listing-review-evidence/*`。
- 测试：`scripts/wanxing-listing-review-probe.mjs`、`scripts/test-wanxing-runtime-stories.mjs`（依赖兄弟仓 `fd-wanxing` 检出与已安装依赖，缺失时探针报红）。
