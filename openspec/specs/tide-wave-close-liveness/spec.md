# tide-wave-close-liveness Specification

## Purpose
TBD - created by archiving change add-wave-close-liveness. Update Purpose after archive.

## Requirements

### Requirement: force-close 前置 runner 活性检查

`closeWave` SHALL 在 force 分支（`force:true`）执行前，对 wave 内所有非终态卡的 change_id 做 runner 活性检查。若任一 change 的 runner 进程仍存活，则拒绝关闭并抛出 `WAVE_CLOSE_RUNNER_ALIVE`。

#### Scenario: 有存活 runner 时拒绝 force-close

- WHEN `closeWave` 被调用，`force:true`，且 wave 内某非终态卡的 change_id 对应的 `tide-run-backlog.mjs --changes <changeId>` 进程仍在运行
- THEN `closeWave` 抛出 `WAVE_CLOSE_RUNNER_ALIVE`，错误对象包含 `aliveChanges: string[]`
- AND wave 的 status 不被改为 `closed`

#### Scenario: 无存活 runner 时正常 force-close

- WHEN `closeWave` 被调用，`force:true`，且 wave 内所有非终态卡的 change_id 均无存活 runner 进程
- THEN `closeWave` 按既有逻辑完成关闭（status → `closed`，写 `task.wave_forced_closed` 事件）

#### Scenario: pgrep 不可用时 fail-open

- WHEN `closeWave` 被调用，`force:true`，且 `pgrep` 命令不可用或执行失败
- THEN `closeWave` 不因活性检查失败而阻止关闭，按既有逻辑完成关闭

#### Scenario: 已终态卡的 change 不检查

- WHEN `closeWave` 被调用，`force:true`，且 wave 内某 change 的卡已终态（`done`/`failed`/`cancelled`）
- THEN 该 change 的 runner 活性不被检查（即使进程仍在运行也不阻止关闭）
