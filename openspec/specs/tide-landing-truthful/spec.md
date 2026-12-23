# tide-landing-truthful Specification

## Purpose
P0 指标已能读出现状（/api/tide/eval?days=7 的 batch_metrics）：merge_backlog_hours 462.9h / 47 张、landing_wait_p90_min 1725.4min。先修「落地 / 合并」链路上两个让数据不可信的 bug， 否则 P2–P4 的准出指标全建在假读数上。

## Requirements

### Requirement: 交付前滚不因部署树占用 main 分支而失败

泵在卡交付后把交付提交前滚到 main 的 landing 步骤 SHALL 不依赖「main 分支未被其它
worktree 检出」。部署树 `~/finddata/paas-tide` 以 `[main]` 检出时，前滚
MUST 仍能成功把交付提交落进 main（并写 `task.delivery_landed` 事件），MUST NOT 因为
`'main' is already used by worktree` 放弃或空等 60s 重试。`TIDE_LAND_ON_MAIN=0` 的关闭语义
保持不变。

#### Scenario: 部署树占着 main 时前滚成功（正例）
- **WHEN** 夹具仓里有一棵 worktree 以 `main` 检出，泵完成一张卡的交付并执行前滚
- **THEN** 交付提交进入 main，`task.delivery_landed` 事件出现，日志无 `already used by worktree`

#### Scenario: 恢复旧写法（负例）
- **WHEN** 把 landing 改回 `worktree add <path> main`
- **THEN** 同一夹具失败，测试变红

### Requirement: steward/merge 占位卡不得假收口

`--merge` 占位卡的 done SHALL 只在「该 change 的交付提交是 main（或 gitee/main）的祖先
且 admit/契约 gate 全过」时成立。交付不在 main 时，自动 regate 与 steward 确定性收口
MUST NOT 把 `--merge` 卡落成 done，应保持 ready/blocked 交给 steward。预检 regate 对
steward 卡的既有跳过守卫保持不变。

#### Scenario: 交付不在 main 时 merge 卡不 done（负例）
- **WHEN** 一张 `--merge` 卡的交付提交不是 main 的祖先，自动 regate / 收口执行
- **THEN** 卡不落 done，保持 ready/blocked

#### Scenario: 交付在 main 且 gate 全过才 done（正例）
- **WHEN** 交付提交是 main 的祖先且 admit/契约 gate 全过
- **THEN** merge 卡可正常落 done
