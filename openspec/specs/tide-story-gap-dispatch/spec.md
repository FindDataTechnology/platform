# tide-story-gap-dispatch Specification

## Purpose
TBD - created by archiving change add-story-gap-dispatch. Update Purpose after archive.

## Requirements

### Requirement: drive 常规轮扫描故事缺口并落建议事件

`tide drive` 的每一轮 SHALL 计算「`product-blueprints/*.yaml` 的 `user_stories[]`
中 `storyVerdict`（`lib/story-verdict.js`）为 `ready` 且没有任何 linked change 在
pool（`task_ledger`）中的故事，再扣除被在途 change 计划认领的故事」清单。清单非空
且与本轮之前最新一条 `drive.proposal_suggestions` 事件（同 source=`story_gap`）的
gaps 不同时，SHALL 向 `wave_events` 写入恰好一条 kind=`drive.proposal_suggestions`、
wave_id=`drive`、detail.source=`story_gap` 的事件；清单为空或与上一条相同
SHALL NOT 写入。扫描失败 SHALL 只打印警告并继续本轮派发，MUST NOT 阻断 drive。

#### Scenario: ready 无载体故事进建议清单
- **WHEN** 某蓝图故事的 `storyVerdict` 为 `ready`，没有任何 linked change 在 pool 中，
  且不被任何在途计划认领
- **THEN** drive 写入一条 `drive.proposal_suggestions` 事件（source=story_gap），
  detail.gaps 含该故事 id，并打印人类可读建议行

#### Scenario: 有载体但 blocked 的故事不进建议清单
- **WHEN** 故事 `storyVerdict` 为 `blocked`（linked change 的 gate 或 review 判红）
- **THEN** 该故事 MUST NOT 出现在 story_gap gaps 中（已有载体在跑，需人处理而非新建）

#### Scenario: 在途计划已认领的故事不进建议清单
- **WHEN** 故事无 pool 载体，但某在途 change 的 tasks.yaml 文件白名单或 proposal
  story 声明已认领该故事
- **THEN** 该故事 MUST NOT 出现在 story_gap gaps 中（已立卡，等派发即可）

#### Scenario: draft 故事不进建议清单
- **WHEN** 故事 status 为 draft
- **THEN** 该故事 MUST NOT 出现在 story_gap gaps 中（未批准的故事不应自动立卡）

#### Scenario: 无缺口或清单未变时不写事件
- **WHEN** story_gap gaps 为空，或 gaps 与上一条同 source 事件逐项相同
- **THEN** drive SHALL NOT 写入新事件

#### Scenario: dry-run 只打印不落账
- **WHEN** `tide drive --dry-run` 且存在故事缺口
- **THEN** drive 打印建议清单但 SHALL NOT 向 wave_events 写入任何行

### Requirement: 故事缺口决策为无副作用的可测试纯函数

故事缺口扫描 SHALL 以独立模块（`scripts/lib/story-gap-scan.mjs`）的纯函数形式实现：
`storyGapScan({ stories, changes })` 返回 `{ gaps, total }`，gaps 为故事对象数组
`[{ storyId, linkedChanges, file }]`，total 为入参故事总数。判定 MUST 复用
`lib/story-verdict.js::storyVerdict`，MUST NOT 重写 verdict 算法。同模块的
`claimedStoriesFromPlans({ plans })` SHALL 从已解析的在途计划（`files` 白名单与
proposal story 声明）返回被认领的故事 id 集合。这些函数 MUST NOT 执行 sqlite、
网络或文件 IO，可被 `node --test` 零副作用覆盖。

#### Scenario: 全部故事已有关联 change 且 pass（负向对照）
- **WHEN** 每个故事的 links.changes 都非空且所有 linked change 都在 pool 中、gateVerdict 为 pass
- **THEN** `storyGapScan` 返回 `gaps: []`

#### Scenario: 所有故事都是 draft（负向对照）
- **WHEN** 每个故事 status 为 draft
- **THEN** `storyGapScan` 返回 `gaps: []`

#### Scenario: 所有故事都有 linked change 但都不 pass（负向对照）
- **WHEN** 每个故事的 linked change 都在 pool 中但 gateVerdict 均为 fail
- **THEN** `storyGapScan` 返回 `gaps: []`（有载体在跑，不需新建）

#### Scenario: linked change 不在 pool 也不被认领（载体消失）
- **WHEN** 故事 `storyVerdict` 为 `ready` 且 links.changes 列出的 change 均不在 pool 中
- **THEN** `storyGapScan` 把该故事计入 gaps（change 未派发或已归档，故事重新需要载体）

#### Scenario: claimedStoriesFromPlans 收集认领
- **WHEN** 入参 plans 为 `[{ changeId, files: ["product-blueprints/x.yaml"], stories: ["us-x"] }]`
- **THEN** `claimedStoriesFromPlans` 返回的集合含 `us-x`，drive 层将其从 gaps 中扣除
