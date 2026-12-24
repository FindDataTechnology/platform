# ops-sentinel-sustained-red Specification

## Purpose
外部水位哨兵在「持续红 / 判不出」时按固定节奏重复告警并写明已持续时长；恢复必达；发送失败不吞告警。

## Requirements

### Requirement: 持续红按重复间隔重发

当状态仍为红（`ok=false`）且距 `last_notified_at` 超过重复间隔（默认 12h）时，哨兵 SHALL 再发一封告警，subject 含「持续」与已持续时长；未到间隔 MUST NOT 重发。

#### Scenario: 超过间隔要重发
- **GIVEN** state 为 `ok=false`、`last_notified_at` 距今 13h 且本轮仍红
- **WHEN** 运行 `disk_headroom_sentinel.py`（注入假闸与假时钟）
- **THEN** 调用 `send()` 一次，subject 含「持续」与「13h」；`last_notified_at` 推进到本轮

#### Scenario: 未到间隔不重发
- **GIVEN** `last_notified_at` 距今 2h 且本轮仍红
- **WHEN** 运行哨兵
- **THEN** 不调用 `send()`，只记一轮（负例）

### Requirement: 五天窗口回放至少 10 封

用 2026-12-15T00:37Z 的真实 state 与每 2h 一轮的 5 天窗口回放，哨兵 SHALL 重发至少 10 封；旧实现同窗口 MUST 为 0 封（对照）。

#### Scenario: 回放事故窗口
- **WHEN** 以每 2h 一步回放 60 轮（注入真实 state 与假闸，全判 rc=2）
- **THEN** 发送次数 ≥10，且每封 subject 带「持续」；对照旧实现发送次数 = 0

### Requirement: 恢复必达与失败不推进

红→绿翻转时哨兵 SHALL 发送「已恢复」并把 `ok` 写回 true；`send()` 返回失败时 MUST NOT 推进 `last_notified_at` / `at`，下轮仍会重试，且退出码非 0。

#### Scenario: 翻转发恢复
- **GIVEN** 上轮 `ok=false`，本轮闸回 0
- **WHEN** 运行哨兵
- **THEN** 发送「已恢复」，state.ok=true

#### Scenario: 发送失败不推进状态
- **GIVEN** 本轮该发信但 `send()` 返回 false
- **WHEN** 运行哨兵
- **THEN** state 的 `last_notified_at` 不变，退出码为 2，日志写明发送失败
