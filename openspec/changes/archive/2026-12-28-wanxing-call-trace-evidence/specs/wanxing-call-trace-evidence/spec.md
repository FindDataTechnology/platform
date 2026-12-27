# Delta for wanxing-call-trace-evidence

## Purpose

锁定 `us-wx-call-trace` 故事的两条验收场景判据：经统一稳定入口的调用可按时间窗/调用方回查轨迹（记录含时间、调用方凭据、HTTP 状态与计量数，并与 usage 对账），以及被鉴权拒绝（401 AUTH_REQUIRED）的调用入轨迹标注拒绝原因、不静默丢弃也不计费，作为 `wanxing-call-trace-evidence` 的声明与执行证据口径。

## ADDED Requirements

### Requirement: 经统一门面的调用可按时间窗/调用方回查轨迹并与账单对账
`us-wx-call-trace.acc-wx-trace-1` 的判据 SHALL 真跑兄弟仓 `fd-wanxing` Runtime Plane 实现（真实 observer 应用 + SQLite 账本 + 回环 HTTP 上游），经稳定入口 `/api/fleet/v1/workloads/:id/entry/*` 发起调用后回查 `GET /api/fleet/v1/workloads/:id/invocations`；记录 MUST 含 `started_at`/`ended_at`/`duration_ms`、调用方凭据（`caller`、`caller_kind`、`key_id`）、`http_status`、`outcome` 与计量 `cost.usd`；`since`/`until` 时间窗与 `caller` 过滤 MUST 命中对应记录；全量轨迹 MUST 与 workload 的 `usage.calls_total`/`cost.usd` 对账（`reconciliation.matches_usage=true`）。

#### Scenario: 时间窗回查与计量对账
- **GIVEN** 一笔经稳定入口的 workload-key 调用（200）与一笔推进时间后的上游 500 调用
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-call-trace --scenario acc-wx-trace-1`
- **THEN** 时间窗回查只命中窗内 1 条，记录字段含时间/caller(key_id)/http_status/cost=0.0025；全量 2 条与 `usage.calls_total=2`、`cost.usd=0.005` 对账 `matches_usage=true`

### Requirement: 被鉴权拒绝的调用入轨迹并标注拒绝原因，不静默丢弃
`us-wx-call-trace.acc-wx-trace-2` 的判据 SHALL 真跑同一 observer 实现：无凭据调用稳定入口返回 401 `AUTH_REQUIRED` 后，回查轨迹 MUST 看到 `outcome=rejected`、`error_code=AUTH_REQUIRED`、`http_status=401` 的记录（带调用方提示记 `caller`，无提示记 `unauthenticated`），且 `lease_id=null`、`cost.usd=null`、不计入 `usage.calls_total`（计入 `usage.calls_rejected`），不得静默丢弃。

#### Scenario: 401 拒绝调用在轨迹中留痕
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-call-trace --scenario acc-wx-trace-2`
- **THEN** 轨迹 `total=3`（1 ok + 2 rejected），两条拒绝记录均 `AUTH_REQUIRED`/401 且无租约不计费；`?outcome=rejected` 过滤返回 2 条；`usage.calls_total=1`、`calls_rejected=2`，`reconciliation.matches_usage=true`

### Requirement: 探针缺失兄弟仓或被拒绝时具名报红，不得静态放绿
`scripts/test-wanxing-runtime-stories.mjs` SHALL 定位兄弟仓 `fd-wanxing` 的 Runtime Plane 实现（`FD_WANXING_ROOT` 可覆盖；扫描兄弟仓与 `git worktree list` 检出，要求实现文件与依赖都在）；找不到实现/依赖或任一真跑断言失败 MUST 以非零退出并输出具名 `fail`，不得改用静态文件锚放绿。

#### Scenario: 缺依赖或缺实现时报红
- **WHEN** 在无 `fd-wanxing` 检出或依赖未安装的环境运行上述场景命令
- **THEN** 命令非零退出并输出 `fail us-wx-call-trace.acc-wx-trace-1`/`acc-wx-trace-2` 及缺失路径说明
