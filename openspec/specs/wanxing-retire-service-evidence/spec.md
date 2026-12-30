# wanxing-retire-service-evidence Specification

## Purpose
锁定 wanxing 蓝图 `us-wx-retire-service`（服务下架有确定的退役路径）的证据口径：以兄弟仓 `fd-wanxing` Runtime Plane 的真实 observer 应用 + SQLite 账本 + 回环 HTTP 上游为证据源，判定「下架后目录移除，调用方收到结构化『已下架 + 迁移建议』错误」与「下架前的历史账目（用量、轨迹、结算、SLA）保持可查」两条验收场景；场景判据以可复跑的 `scripts/wanxing-retire-probe.mjs` 真跑为证，缺实现/依赖或断言失败时具名报红，并登记 `acceptance.yaml` 场景声明与蓝图 `links.changes` 双侧关联。

## Requirements

### Requirement: 下架后目录移除，调用方收到结构化「已下架 + 迁移建议」错误
`us-wx-retire-service.acc-wx-retire-1` 的判据 SHALL 真跑兄弟仓 `fd-wanxing` Runtime Plane 实现（真实 observer 应用 + SQLite 账本 + 回环 HTTP 上游）：服务经上架审核并被调用方订阅后，提供方调用 `POST /api/fleet/v1/workloads/:id/retire`（空 `migration_advice` MUST 被 400 `INVALID_RETIREMENT` 拒绝）；下架后公开目录 MUST 不再列出该服务，存量订阅者 MUST 出现在 `retirement.subscribers_notified`，仍在调用它的入口/租约请求 MUST 返回 410 `WORKLOAD_RETIRED` 且带结构化迁移建议、不触达上游。

#### Scenario: 提供方下架后调用方收到明确迁移信号
- **GIVEN** 一个已审核上架并被调用方凭据订阅且成功调用过的服务
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-retire-service --scenario acc-wx-retire-1`
- **THEN** 下架响应 status=retired 且 `retirement.subscribers_notified` 含该订阅凭据；公开目录列表为空且详情 404 `CATALOG_WORKLOAD_NOT_FOUND`；平台 token 与调用方凭据调用入口均 410 `WORKLOAD_RETIRED`，`error.migration_advice` 与 `error.migration` 含 advice/reason/retired_at，上游零新增请求；显式租约申请同样 410 与迁移建议

### Requirement: 下架前的历史账目（用量、轨迹、结算、SLA）保持可查
`us-wx-retire-service.acc-wx-retire-2` 的判据 SHALL 真跑同一 observer 实现：下架前完成两笔计费调用并创建结算；发起下架完成后查用量与结算，workload 视图的 `usage.calls_total`/`cost.usd` MUST 保持下架前读数，轨迹、结算列表/明细与 SLA MUST 仍返回原调用、原金额与原明细且 `reconciliation.matches_amount=true`，历史账目不得随下架消失。

#### Scenario: 下架后用量与结算历史仍可对账
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-retire-service --scenario acc-wx-retire-2`
- **THEN** 下架后 workload 视图 status=retired、`usage.calls_total=2`、`cost.usd=0.02`；轨迹保留 2 条下架前 ok 调用且 id/成本不变；结算列表与明细金额 0.02、2 条原始调用、`reconciliation.matches_amount=true`；SLA calls=2

### Requirement: 探针缺失兄弟仓或断言失败时具名报红，不得静态放绿
`scripts/test-wanxing-runtime-stories.mjs` SHALL 定位兄弟仓 `fd-wanxing` 的 Runtime Plane 实现（`FD_WANXING_ROOT` 可覆盖；扫描兄弟仓与 `git worktree list` 检出，要求实现文件与依赖都在）；找不到实现/依赖或任一真跑断言失败 MUST 以非零退出并输出具名 `fail`，不得改用静态文件锚放绿。

#### Scenario: 缺依赖或缺实现时报红
- **WHEN** 在无 `fd-wanxing` 检出或依赖未安装的环境运行上述场景命令
- **THEN** 命令非零退出并输出 `fail us-wx-retire-service.acc-wx-retire-1`/`acc-wx-retire-2` 及缺失路径说明
