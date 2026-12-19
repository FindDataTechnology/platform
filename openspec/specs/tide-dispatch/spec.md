# tide-dispatch Specification

## Purpose
TBD - created by archiving change tide-session-budget-reap. Update Purpose after archive.

## Requirements

### Requirement: leaked budget sessions are reaped by name

A budget session whose task is terminal, or whose task is not running and whose age exceeds the reap window, SHALL NOT count toward the live limit, and its closure SHALL be recorded as a named `stale_reap` event.

#### Scenario: task ended but session still open
- **WHEN** a session row is open and its task status is done/cancelled/failed
- **THEN** live does not count it and a stale_reap closure is recorded

#### Scenario: a running card's session is never reaped
- **WHEN** the task is running
- **THEN** the session stays open regardless of age

### Requirement: 派发泵必须心跳可观测

派发泵（launcher 主循环）SHALL 每拍写一次心跳（epoch ms，`~/.facet/dispatch/pump.heartbeat`）。系统 SHALL 提供一个定时读者（`scripts/probe-pump-heartbeat.mjs`，launchd 每 5 分钟），以四态退出码如实报告：`alive`（心跳龄期 < 3 拍）、`stale`（≥ 3 拍）、`dead`（launcher 进程不存在）、`unreadable`（心跳文件不可读）。`stale` 与 `dead` SHALL 产出具名告警并落 hygiene 红日志——MUST NOT 静默。

#### Scenario: 泵挂起 5 分钟内报警

- **WHEN** `kill -STOP` 一个 launcher 进程（模拟挂起，进程活着但不再拍）
- **THEN** 5 分钟内探针输出 `stale`（含心跳龄期与阈值），并产出具名告警行

#### Scenario: 恢复后下一轮转绿

- **WHEN** 解除挂起（`kill -CONT`）
- **THEN** 下一拍心跳恢复，探针在一个周期内转 `alive`，不重复报警

#### Scenario: 负例——心跳新鲜不得报警

- **WHEN** 心跳龄期 1 拍
- **THEN** 探针 `alive`、退出码 0、不落任何红行（判据有区分度）

### Requirement: 泵脚本必须版本化

launcher 真源 SHALL 在仓内（`scripts/tide-launch.sh`），机器面（`~/.facet/dispatch/launcher.sh` / launchd plist）SHALL 只是指向仓内路径的薄壳。所有网络侧 git 调用（fetch/push）SHALL 带显式超时；超时 SHALL 记为「本拍失败」而非泵死。

#### Scenario: 机器面与仓面一致

- **WHEN** 读取机器面启动路径
- **THEN** 它指向仓内脚本（或与仓内脚本 diff 为空），不存在第二份独立内容

#### Scenario: fetch 挂起不冻泵

- **WHEN** 注入远端不可达使 `git fetch` 挂起
- **THEN** 主循环下一拍照常推进（timeout 生效），心跳不断
