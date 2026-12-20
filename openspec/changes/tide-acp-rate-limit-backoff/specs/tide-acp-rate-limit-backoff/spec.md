# tide-acp-rate-limit-backoff delta

## ADDED Requirements

### Requirement: ACP 429 限流归为环境级并按退避重试

`tide-run-backlog` SHALL 把带 `Too many requests` / `710022004` / HTTP 429 的回合失败归为环境级
（`envKillByText` 命中），按指数退避（30s→60s→120s→240s，带抖动，≤4 次）重试且不消耗 steward 尝试
预算；重试耗尽后 MUST settle 回 ready（interrupted 语义），不得落 `failed` 终态。

#### Scenario: 429 被识别为环境级并退避

- **WHEN** facet chat 回合以 `ACP Too many requests. Please try again later. (error code 710022004)` 退出
- **THEN** 归类 envKill（不消耗 steward 预算），按退避序列等待后重试，次数 ≤4

#### Scenario: 限流重试耗尽不落 failed

- **WHEN** 429 重试 4 次仍失败
- **THEN** 卡 settle 回 ready（interrupted），不是 failed 终态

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