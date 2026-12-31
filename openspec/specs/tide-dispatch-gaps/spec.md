# tide-dispatch-gaps Specification

## Purpose
tide 派发链路的三个结构性缺口:change 的 open task 区分「机器可编码」与「环境门(task)」并如实判定、跨仓 change 成对派发、派发前探测在途冲突并拒派。让"用 tide 跑真实 backlog"不产假 unknown、不派半成品、不与并行会话撞车。

## Requirements

### Requirement: 派发前区分可编码 task 与环境门 task

系统 SHALL 在派发一个 change 前,按其 `tasks.md` 的 open task 分类为「机器可编码」(worker 能在本机编码并自验)与「环境门」(真机/CI/模拟器/跨仓/真事件才能判)。worker 的验收判据 SHALL 只由可编码那部分构成;环境门那部分 SHALL 作为「待环境」清单随卡携带,MUST NOT 被当成可编码判据。

#### Scenario: 环境门尾巴不混进 worker 判据
- **WHEN** 一个 change 的可编码 task 已完成、只剩真机/CI 判定项
- **THEN** 派发给 worker 的验收只覆盖已编码部分,环境门项单列为待环境清单,不要求 worker 去"验真机"

#### Scenario: 分类有区分度
- **WHEN** 对当前在途 backlog 逐 change 跑分类
- **THEN** 纯真机/CI 尾巴的 change 归入环境门,纯编码大件(如 agent-session-supervisor 的 29 条)归入可编码——分类能真实区分,不是恒归一类

### Requirement: gate 对环境门 pending 的诚实判定

当一张卡的可编码判据全部通过、但仍有未验的环境门 task 时,gate SHALL 给出 `env_gated_pending`(既非 pass、也非 fail、不同于 unknown);MUST NOT 因此把整卡判 fail,也 MUST NOT 把环境门项记 pass。环境门 task 在其 `tasks.md` 中 SHALL 保持未勾,由真机轮去勾。

#### Scenario: 可编码全过、只剩真机尾巴
- **WHEN** codeable 判据全 pass、env-gated 项未验
- **THEN** gate 判 `env_gated_pending`,可编码部分可推进,真机尾巴列后续清单且不记 pass

#### Scenario: 环境门不冒充通过
- **WHEN** 一个 change 只剩真机/CI 项未做
- **THEN** gate 绝不给 pass;该 change 的 task 勾选状态如实保留未勾

### Requirement: 跨仓 change 的成对派发

当一个 change 横跨多个仓时,系统 SHALL 支持按仓分别派发(每仓一张子卡,共享 `pairId`)或声明成对门;单边(一仓已提交推送、另一仓未落)MUST NOT 被当作完成,SHALL 标 `blocked` 原因 `unpaired_cross_repo`,直到两仓成对。

#### Scenario: 单边落判 blocked
- **WHEN** 一个两仓 change 只有 `fleet-packs` 侧提交、`paas-tide` 侧未落
- **THEN** 该 change 判 blocked(unpaired_cross_repo),不单边报完成

#### Scenario: 单仓 change 不受影响
- **WHEN** 一个 change 不声明跨仓
- **THEN** 按现行单仓派发,行为不变

### Requirement: 派发前探测在途冲突并拒派

派发前系统 SHALL 检查目标 repo/worktree 是否有在途工作(未提交改动数、最近提交时间、当前分支是否与调用方预期一致)。命中任一 SHALL 拒派并点名原因(`REPO_IN_FLIGHT`),MUST NOT 静默派到有在途工作的树上;调用方显式放行(`--allow-in-flight`)后才可继续。

#### Scenario: 脏树拒派
- **WHEN** 目标 worktree 有超过阈值的未提交改动
- **THEN** 派发被拒并点名脏文件情况,不发生撞车

#### Scenario: 并行会话在写同仓拒派
- **WHEN** 目标 repo 最近有提交(另一会话在动)或分支非调用方预期
- **THEN** 派发被拒并点名,除非调用方显式放行
