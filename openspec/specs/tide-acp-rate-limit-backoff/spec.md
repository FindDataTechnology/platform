# tide-acp-rate-limit-backoff Specification

## Purpose
21:05:50 泵重启（PG 演练回滚后）第一拍：tide drive: 20 launch(es), 55 skip(s), free=21 一次拉起 20 条 lane；21:06–21:25 台账出现 33 次 task.settled 证据 facet: ACP Too many requests. Please try again later. (error code 710022004)，31 张卡 running → failed（failed 16→42，ready 19→50 是我逐张 tide requeue 31 张 之后才回去的）。

## Requirements

### Requirement: ACP 429 限流归为环境级并短冷却回 ready

`tide-run-backlog` SHALL 把带 `Too many requests` / `710022004` / HTTP 429 的回合失败归为环境级
（`envKillByText` 命中），命中 outage 原因（rate_limit/cdp_unavailable/doubao_runtime_unavailable）时
MUST 不做进程内 30s 重试（换号前白烧额度），直接给 harness 记短冷却（429 默认 5min，环境变量可配）
并抛 `ENV_INFRA_ERROR`；卡 MUST 按 interrupted 语义回 ready，不消耗 steward 尝试预算，不得落
`failed` 终态。

#### Scenario: 429 被识别为环境级并短冷却

- **WHEN** facet chat 回合以 `ACP Too many requests. Please try again later. (error code 710022004)` 退出
- **THEN** 归类环境级 outage，不进程内重试、不消耗 steward 预算，记 rate_limit 短冷却（默认 5min），
  卡按 `ENV_INFRA_ERROR` → interrupted → ready 收口

### Requirement: 重启首拍渐入限并发

`tide drive` 在 launcher 刚启动的首拍 SHALL 限制本轮 launch 数（≤4），后续拍逐拍放宽到正常上限；
被限流的跳过行 MUST 具名 `restart_ramp`。

#### Scenario: 首拍最多 4 条 lane

- **WHEN** launcher 刚启动、free=21、20 个可派 change
- **THEN** 首拍 launched ≤4，skip 行具名 restart_ramp；第二拍起上限恢复

### Requirement: inspect 自愈 429-failed 卡

`tide inspect --apply` SHALL 把 settle 证据匹配 429/`Too many requests` 的 `failed` 卡经 requeue 同
路径回 ready（具名事件 `task.requeued_env_429`）；普通 failed 卡 MUST 不受影响。

#### Scenario: 429-failed 卡自动回 ready

- **WHEN** 台账有一张 failed 卡且其 settle evidence 匹配 429 模式
- **THEN** `tide inspect --apply` 后该卡回 ready 并写 `task.requeued_env_429`；普通 failed 卡保持 failed
