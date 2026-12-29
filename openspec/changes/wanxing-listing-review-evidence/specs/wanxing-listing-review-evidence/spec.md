# Delta for wanxing-listing-review-evidence

## Purpose

锁定 wanxing 蓝图 `us-wx-listing-review`（服务上架有审核闸，未过审不进目录）两条验收场景的证据口径：提交上架且审核未通过的服务不在公共目录出现，提供者侧可见未过审原因；同一服务审核通过后出现在目录且字段与提交一致。证据以兄弟仓 `fd-wanxing` Runtime Plane 与 wanxing-facade 公开目录面的真跑探针（真实 observer 应用 + SQLite 账本 + 回环 HTTP 上游）及 `scripts/test-wanxing-runtime-stories.mjs` 的 `acc-wx-lr-1` / `acc-wx-lr-2` 判据为准，并完成 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧登记。

## ADDED Requirements

### Requirement: 未过审的服务不进公开目录，提供者侧可见未过审原因
`us-wx-listing-review.acc-wx-lr-1` 的判据 SHALL 真跑兄弟仓 `fd-wanxing` Runtime Plane 与 wanxing-facade 公开目录面（真实 observer 应用 + SQLite 账本 + 回环 HTTP 上游，不触网、不读本机凭据）：声明一份含定价与调用方式的待上架服务并提交上架，MUST 进入 `listing.status=pending` 且公开目录不可见；审核驳回 MUST 进入 `listing.status=rejected`，提供者侧可见 `rejection_reason`，公开目录列表不含该服务且目录详情返回 404 `CATALOG_WORKLOAD_NOT_FOUND`。

#### Scenario: 提交上架被驳回 → 目录不可见 → 提供者侧可见原因
- **GIVEN** 一份含定价与调用方式字段的待上架服务声明
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-listing-review --scenario acc-wx-lr-1`
- **THEN** 退出 0：pending 与 rejected 两阶段 observer 与匿名公开目录列表均无该服务、目录详情 404 `CATALOG_WORKLOAD_NOT_FOUND`；提供者 workload 视图与 rejected listings 行含驳回原因且 `listed=false`

### Requirement: 同一服务审核通过后目录可见且字段与提交一致
判据 SHALL 对同一服务在驳回后重新提交上架并审核通过（`listing.status=approved`），再读 observer 与匿名公开目录列表及详情：服务 MUST 出现在目录，且 `pricing`、`calling_method`、`description`、`category` 等字段与提交一致，稳定入口路径为 `/api/fleet/v1/workloads/:id/entry`；提供者侧 `listed=true` 且 `rejection_reason=null`。

#### Scenario: 审核通过后目录可见且字段一致
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-listing-review --scenario acc-wx-lr-2`
- **THEN** 退出 0：observer 与匿名公开目录列表、详情均出现 `wx-listing-review`，`pricing.unit_price_usd=0.015`、`calling_method`/`description`/`category` 与提交一致，`listing.status=approved`

### Requirement: 探针缺失兄弟仓或断言失败时具名报红，不得静态放绿
`scripts/test-wanxing-runtime-stories.mjs` SHALL 定位兄弟仓 `fd-wanxing` 含上架审核闸实现（`function submitListing(`、`CATALOG_WORKLOAD_NOT_FOUND` 与 `workloads/:id/listing/submit` 路由）且依赖已安装的检出（`FD_WANXING_ROOT` 可覆盖并扫描 `git worktree list`）；找不到实现/依赖或任一真跑断言失败 MUST 以非零退出并输出具名 `fail`，不得 skip 或用静态文件锚放绿。

#### Scenario: 缺实现或缺依赖时报红
- **WHEN** 在无 `fd-wanxing` 上架审核闸实现或依赖未安装的环境运行上述场景命令
- **THEN** 命令非零退出并输出 `fail us-wx-listing-review.acc-wx-lr-1`/`acc-wx-lr-2` 及缺失原因

### Requirement: 声明与蓝图双侧登记
`product-blueprints/wanxing.yaml` 的 `us-wx-listing-review` 的 `links.changes` MUST 含 `wanxing-listing-review-evidence`，且故事 status MUST 保持 ready（不手改 verified）。

#### Scenario: 声明与蓝图双侧登记
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs wanxing-listing-review-evidence`
- **THEN** 2 条 dotted 场景声明 valid
