---
stories:
  - us-wx-retire-service
---

# Change: wanxing-retire-service-evidence

## Why

`product-blueprints/wanxing.yaml` 的 `us-wx-retire-service`（服务下架有确定的退役路径）已是 ready，但 `links.changes` 为空，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop 因而持续把它列为 story gap（no-carrier），两条验收场景 `acc-wx-retire-1` / `acc-wx-retire-2` 没有可复跑的证据生产者。

Runtime Plane v6 的下架实现已经落在兄弟仓 `fd-wanxing` 并已生产实测（蓝图 history v9：`fd-wanxing@690d381`；`POST /api/fleet/v1/workloads/:id/retire` 必填 `migration_advice`，下架后目录隐藏、入口/租约返回 410 `WORKLOAD_RETIRED` + 结构化迁移建议、存量订阅者列入通知，历史调用/结算/SLA 保持可查）。本 change 只补故事证据载体与可复跑真实判据，不改已经生效的调用行为，不改故事正文与 ready 状态（不把故事标成 verified）。本轮基于当前 main 重新落地，不触碰 `lib/rbac-host-routes.js` / `rbac/services/facet-host.json` / `server.js` 等并发冲突文件。

## Stories

- `us-wx-retire-service` — 作为服务提供方，把某个服务从目录下架时，调用方收到明确信号且存量订阅者有迁移提示，使得下架不是让调用方某天突然 404。

## What Changes

1. 新增 `scripts/wanxing-retire-probe.mjs`：直接加载兄弟仓 `fd-wanxing` 的 fleet-observer（真实 Express 应用 + 真实 SQLite 账本 + 真实回环 HTTP 上游，不触网、不读本机凭据），经上架审核后由提供方发起下架并校验：
   - `acc-wx-retire-1`：服务经声明→上架提交→审核通过进入公开目录，调用方持凭据订阅并成功调用；提供方以 `{reason, migration_advice}` 发起下架后，公开目录不再列出该服务（详情 404 `CATALOG_WORKLOAD_NOT_FOUND`），`retirement.subscribers_notified` 列出存量订阅者，仍在调用它的请求（平台 token 与调用方凭据）返回 410 `WORKLOAD_RETIRED` 且 `error.migration_advice` / `error.migration{advice,reason,retired_at}` 结构完整，不触达上游；空迁移建议被拒 400 `INVALID_RETIREMENT`。
   - `acc-wx-retire-2`：下架前完成两笔计费调用并创建结算；下架完成后查用量与账单，`usage.calls_total`/`cost.usd` 保持下架前读数，轨迹保留原计费调用（id/成本不变），结算列表与明细仍返回原结算金额与 2 条原始调用，`reconciliation.matches_amount=true`，SLA 读数保留。
2. 扩展 `scripts/test-wanxing-runtime-stories.mjs`：新增 `us-wx-retire-service.acc-wx-retire-1` / `acc-wx-retire-2` 判据，复用现有 `resolveFdWanxingRoot` 定位含下架实现的兄弟仓 `fd-wanxing` 检出（支持 `FD_WANXING_ROOT` 覆盖、扫描兄弟仓与 `git worktree list` 检出，无可运行检出时在临时目录检出钉住提交 `d88d9f9` 复用 `node_modules`，跑完清理），并要求检出确含下架/退役实现；缺失或断言失败时具名报红（不 skip）。
3. 新增 change 级 `acceptance.yaml`，以 2 条 dotted 场景声明覆盖 `us-wx-retire-service` 的两条 Given/When/Then。
4. 在 `product-blueprints/wanxing.yaml` 的 `us-wx-retire-service` 登记 `links.changes: [wanxing-retire-service-evidence]`，追加蓝图 history v31（version 30 → 31，updated 2026-12-29）；故事正文、`status: ready` 与验收场景不变（不标 verified）。

## 判据口径

- `acc-wx-retire-1`：Given「一个已被调用方订阅的服务」= 声明+上架审核通过的 `wx-retire-1`，调用方凭据签发并完成一次真实调用；When「提供方发起下架」= `POST /api/fleet/v1/workloads/wx-retire-1/retire {reason, migration_advice}`（空 `migration_advice` 先验 400 `INVALID_RETIREMENT`）；Then「目录不再列出该服务；仍在调用它的请求返回结构化的『已下架 + 迁移建议』错误」= 目录列表为空、详情 404 `CATALOG_WORKLOAD_NOT_FOUND`，`retirement.subscribers_notified` 含存量订阅凭据，平台 token 与调用方凭据调用均 410 `WORKLOAD_RETIRED` 且 `error.migration_advice`/`error.migration{advice,reason,retired_at}` 完整、上游零触达，租约申请同样 410。
- `acc-wx-retire-2`：Given「下架操作已完成」= `wx-retire-2` 在下架前完成 2 笔计费调用并创建结算 `amount_usd=0.02`；When「查用量与结算」= 下架后读取 workload 视图、轨迹、结算列表/明细与 SLA；Then「下架前的历史账目保持可查，不随下架消失」= `usage.calls_total=2`/`cost.usd=0.02`，轨迹保留 2 条原 ok 调用（id/成本不变），结算金额 0.02、明细 2 条原始调用、`reconciliation.matches_amount=true`，SLA calls=2。

## Non-goals

- 不在 `paas-tide` 重复实现下架或结算逻辑，不改 `fd-wanxing` 实现；
- 不改 `product-blueprints/wanxing.yaml` 的故事正文、acceptance 文本与 ready 状态（不手改 verified）；
- 不执行生产写入或读取本机生产凭据（探针只在 127.0.0.1 起真实观察者/上游实例）。

## Impact

- 文档：`product-blueprints/wanxing.yaml`（仅 links.changes + history v31）、`openspec/changes/wanxing-retire-service-evidence/*`。
- 测试：`scripts/wanxing-retire-probe.mjs`、`scripts/test-wanxing-runtime-stories.mjs`（依赖兄弟仓 `fd-wanxing` 检出与已安装依赖，缺失时探针报红）。