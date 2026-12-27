---
stories:
  - us-wx-call-trace
---

# Change: wanxing-call-trace-evidence

## Why

`product-blueprints/wanxing.yaml` 的 `us-wx-call-trace`（每次调用可回查轨迹：谁、何时、花多少）已是 ready，但 `links.changes` 为空，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop 因而持续把它列为 story gap（no-carrier），两条验收场景 `acc-wx-trace-1` / `acc-wx-trace-2` 没有可复跑的证据生产者。

Runtime Plane v2 + v3 的实现已经落在兄弟仓 `fd-wanxing` 并已生产实测（蓝图 history v6：`fd-wanxing@d45031a` / `@4259eb2`，`GET /api/fleet/v1/workloads/:id/invocations` 按 `since`/`until` 时间窗与 outcome/tenant/caller/key_id 过滤回查 who/when/status/latency/cost，401 AUTH_REQUIRED 等拒绝调用记为 rejected 并带原因）。本 change 只补故事证据载体与可复跑真实判据，不改已经生效的调用行为，不改故事正文与 ready 状态（不把故事标成 verified）。

## Stories

- `us-wx-call-trace` — 按服务或调用方回查近期的调用轨迹：时间、调用方、结果状态与计量，账单争议与故障排查都有一手记录。

## What Changes

- 新增 `scripts/wanxing-call-trace-probe.mjs`：直接加载兄弟仓 `fd-wanxing` 的 fleet-observer（真实 Express 应用 + 真实 SQLite 账本 + 真实回环 HTTP 上游，不触网、不读本机凭据），经统一稳定入口 `/api/fleet/v1/workloads/:id/entry/*` 发起调用，再回查 `/api/fleet/v1/workloads/:id/invocations`：
  - `acc-wx-trace-1`：签发 workload 调用方凭据（workload-key）后经稳定入口调用，按 `since`/`until` 时间窗回查只命中时间窗内记录；记录含 `started_at/ended_at/duration_ms`、`caller`/`caller_kind=workload-key`/`key_id`、`http_status`、`outcome` 与 `cost.usd`；`?caller=` 按调用方过滤命中；全量轨迹与 workload 的 `usage.calls_total`/`cost.usd` 对账 `reconciliation.matches_usage=true`。
  - `acc-wx-trace-2`：无凭据调用稳定入口返回 401 `AUTH_REQUIRED` 后，轨迹里存在 `outcome=rejected`、`error_code=AUTH_REQUIRED`、`http_status=401` 的记录（带调用方提示记 `caller=denied-caller`，无提示记 `unauthenticated`），无租约、`cost.usd=null`、不静默丢弃也不计费；`?outcome=rejected` 过滤命中。
- 扩展 `scripts/test-wanxing-runtime-stories.mjs`：新增 `us-wx-call-trace.acc-wx-trace-1` / `acc-wx-trace-2` 判据，定位兄弟仓 `fd-wanxing` 检出（支持 `FD_WANXING_ROOT` 覆盖，并扫描 `git worktree list` 的检出，要求实现与依赖都在），缺失或断言失败时具名报红（不 skip）。
- 新增 change 级 `acceptance.yaml`，以 2 条 dotted 场景声明覆盖 `us-wx-call-trace` 的两条 Given/When/Then。
- 在 `product-blueprints/wanxing.yaml` 的 `us-wx-call-trace` 登记 `links.changes: [wanxing-call-trace-evidence]`，追加蓝图 history v27（version 26 → 27）；故事正文、`status: ready` 与验收场景不变（不标 verified）。

## Non-goals

- 不在 `paas-tide` 重复实现调用轨迹或计费逻辑，不改 `fd-wanxing` 实现；
- 不改 `product-blueprints/wanxing.yaml` 的故事正文、acceptance 文本与 ready 状态（不手改 verified）；
- 不执行生产写入或读取本机生产凭据（探针只在 127.0.0.1 起真实观察者/上游实例）。

## Impact

- 文档：`product-blueprints/wanxing.yaml`（仅 links.changes + history v27）、`openspec/changes/wanxing-call-trace-evidence/*`。
- 测试：`scripts/wanxing-call-trace-probe.mjs`、`scripts/test-wanxing-runtime-stories.mjs`（依赖兄弟仓 `fd-wanxing` 检出与已安装依赖，缺失时探针报红）。
