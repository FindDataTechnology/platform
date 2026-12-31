# user-story-acceptance Specification

## Purpose
定义用户故事：以「作为谁、想要什么、为了什么价值」三元组 + Given/When/Then 验收场景为核心，状态机由故事级 gate 聚合驱动，使「这个用户故事到底验没验过」可机判。

## Requirements

### Requirement: 故事以价值三元组声明

每条用户故事 SHALL 含 `id`、`as_a`（角色）、`i_want`（能力）、`so_that`（价值）、`acceptance[]`（至少一条 Given/When/Then 场景）。`so_that` MUST 非空——没有价值陈述的故事 MUST 被校验器拒绝（「为什么做」是故事存在的理由）。

#### Scenario: 三元组齐备

- **WHEN** 编写 `as_a: 律所合伙人` / `i_want: 案件时间线自动整理` / `so_that: 开庭前 10 分钟能拿出完整时间线`
- **THEN** 校验通过

#### Scenario: 缺价值陈述即红

- **WHEN** story 缺 `so_that` 或为空串
- **THEN** 校验器非零退出并指名该 story

### Requirement: 验收场景为 GIVEN/WHEN/THEN 三段

每条 acceptance 场景 SHALL 含 `given`（前置状态）、`when`（触发）、`then`（可判结果）三段。三段 MUST 均可被机器或人独立判定；场景 MUST NOT 是纯叙述（如「系统工作良好」）。

#### Scenario: 三段齐备才能算判据

- **WHEN** 场景缺 given（无前置状态）
- **THEN** 校验器报出（GIVEN 是可复现的前提，缺它场景不可独立重跑）

#### Scenario: 场景可对应到 change 判据

- **WHEN** 该 story 由某 change 落地
- **THEN** 该 change 的 acceptance 检查或 story 层 probe 至少覆盖该场景（由聚合器核对，见 user-story-acceptance 的聚合要求）

### Requirement: 故事状态机

故事 SHALL 有封闭状态集：`draft`（共创中未批）、`ready`（人工批准、可派 change）、`verified`（全部场景有证据）、`blocked`（有关联 change 判红或证据失效）。状态 MUST 由数据推导（聚合器计算），MUST NOT 由人或 agent 直接手改进度状态（人可改故事内容，不可手改 verified）。

#### Scenario: verified 不可手改

- **WHEN** 有人手工把某故事状态写为 verified 但场景无证据
- **THEN** 聚合器重算后覆盖为真实状态并在读面标注「曾手改」

#### Scenario: blocked 可解释

- **WHEN** 某故事关联的 change 中一条 gate fail
- **THEN** 故事状态为 blocked，且读面给出失败 change 与检查项

### Requirement: 故事级 gate 聚合（不改 gate 本体）

系统 SHALL 提供纯函数 `storyVerdict(story, changes[], tasks[], evidence[])`：story 为 `verified` 当且仅当——其所有关联 change 的 gate 全 pass，且每条 given/when/then 场景至少有证据（来自 change acceptance 或 story 层 probe）。task 级 gate 四项检查 SHALL 原样保留，聚合 MUST NOT 新增第五项检查。

#### Scenario: 全绿才 verified

- **WHEN** 故事两条场景，关联两个 change 都 pass，场景证据齐
- **THEN** storyVerdict 返回 verified

#### Scenario: 一红即 blocked

- **WHEN** 关联的任一 change gate fail
- **THEN** storyVerdict 返回 blocked 并列出失败项

#### Scenario: 证据缺一场景即未 verified

- **WHEN** change 全 pass 但某场景无证据
- **THEN** storyVerdict 返回 ready（不是 verified），并列出缺证据的场景

### Requirement: 故事迭代的介入手段

人 SHALL 可经三种手段介入故事生命周期：① 改故事内容（acceptance 随之失效、状态回 ready）；② 暂停/取消（经既有 tide cancel 作用于关联 change）；③ 改验收场景（场景即判据，改完下一轮聚合即生效）。MUST NOT 存在「只能加不能改」的故事。

#### Scenario: 改验收即失效

- **WHEN** 人把某 verified 故事的 then 段改严
- **THEN** 该故事状态回 ready（旧证据不再匹配新判据），关联 change 可被重新派发

#### Scenario: 取消经既有台账

- **WHEN** 人暂停某故事
- **THEN** 其关联的进行中 change 经 tide cancel 取消（不新建机制），故事状态如实反映
