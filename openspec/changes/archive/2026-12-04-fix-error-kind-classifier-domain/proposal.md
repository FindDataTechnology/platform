# Proposal

## Why

`classifyErrorKind` 是降级链路与车道熔断的**唯一判据**：`server/cron-runner.js` 的 `shouldRetryFastFailure/shouldRetryZeroOutput` 只在 `errorKind === "model_upstream"` 时换模型，熔断也只记 `model_upstream`；`fleet-ops-manager` 只对 `budget/model_upstream` 开放改 model 权限。但判据域比名字窄，真实上游故障被记成别的类，降级/熔断都不触发：

- `server/fleet-events.js` 的 `ERROR_KIND_PATTERNS`：`business_refused` 用 `/refused|rejected by policy|业务拒绝|拒绝执行/i`——**子串**命中 `ECONNREFUSED`。
- `model_upstream` 不认 HTTP 4xx 配额/订阅文案（只认 `quota|rate limit|...|\b\d{3}\s*status code|5\d{2}\s*:|...`，不含「积分余额不足」`SUBSCRIPTION_NOT_FOUND` 这类）。

真机（近 2 天）：
- `connect ECONNREFUSED 127.0.0.1:32080`（cell 内 `SUB2API_BASE_URL/LLM_BASE_URL` 本地代理，属上游瞬断）→ `business_refused` **93 条**。
- `400: {…积分余额不足…}` → `other` **70 条**。
- `403: {code:"SUBSCRIPTION_NOT_FOUND"}` → `other` **29 条**。

后果：本地代理挂掉时不会走「下一跳模型」一次性降级、不会累计车道熔断、ops 拿不到可修的 `model_upstream` 分类。

## What Changes

- `business_refused` 收紧为词边界 `\brefused\b`（`ECONNREFUSED` 不含词边界），保留 `refused by policy` 仍判业务拒绝。
- 把 `ECONNREFUSED`/`ECONNRESET`、HTTP 4xx 配额/订阅文案（`积分余额不足`、`SUBSCRIPTION_NOT_FOUND`、`insufficient balance` 等）归入 `model_upstream`（或单列 `quota` 并在降级/熔断门里等同 `model_upstream` 处理）。
- 保持既有优先级（`context_budget/timeout/tool_permission/budget` 先于 `model_upstream`）。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。修正既有 `error_kind` 判据域，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `server/fleet-events.js`（`ERROR_KIND_PATTERNS` / `classifyErrorKind`）。
- 影响人群：故障自愈、车道熔断、ops 分诊。

**Non-goals**：不改降级/熔断的触发逻辑本身；不改 `transient` 重试正则。
