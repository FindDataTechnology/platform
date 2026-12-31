# content-lessons-feed-back Specification

## Purpose

把每轮分发复盘写成下一轮选题可读的 lessons：每条带平台与作品标识；平台侧有实测表现就原样记录，
没有表现数据就如实标注缺失（`metrics=null`），绝不以估计值代替。

## ADDED Requirements

### Requirement: 一轮有回执的内容产出可被下一轮读取的 lessons 条目

`deriveLessons({round, receipts, metrics})` MUST 为每条带平台与作品标识的回执产出一条 `content-lessons/1` lesson，
包含 `round`、`platform`、`work_id`、`usable_for_next_round=true` 与 `insight`；有平台侧实测表现数据时
`metrics_status="observed"` 且 `metrics` 原样记录实测数字；`readLessonsForNextRound` MUST 返回带平台与作品标识的条目；
缺平台或作品标识的回执 MUST 进 `skipped` 而不是条目。

#### Scenario: A1 一轮内容已完成分发并有回执

- **WHEN** 对一轮带回执的作品（其中一条有实测 views/likes）执行复盘
- **THEN** lessons 条目每条带平台与作品标识，实测条记为 `observed` 并保留原数字，可被下一轮选题读取；CLI 退出码 0 并落盘 lessons.json

### Requirement: 平台侧无表现数据必须如实标注缺失，不得估算

`metrics` 中无对应实测数据的回执 MUST 产出 `metrics_status="data_missing"`、`metrics=null`，
`insight` MUST 写明「数据缺失」与「不以估计值代替」。`validateLessons` MUST 拒绝
`data_missing` 携带任何 `metrics` 数值或 `observed` 无实测 `metrics` 的 lessons（`LESSONS_INVALID`）。

#### Scenario: A2 平台侧没有任何表现数据

- **WHEN** 不提供任何表现数据执行复盘
- **THEN** 所有条目为 `data_missing` 且 `metrics=null`、`insight` 写明数据缺失不估算；CLI 输出 `observed=0` 且落盘数字为空
