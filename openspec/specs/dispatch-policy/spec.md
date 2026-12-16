# dispatch-policy Specification

## Purpose
TBD - created by archiving change tide-card-harness-routing. Update Purpose after archive.

## Requirements

### Requirement: Card routing is a data-driven rule table, not hardcoded branches

一张卡最终执行 harness/model SHALL 由 `~/.facet/dispatch-policy.json` 的有序规则
表决定（首个命中生效）；缺文件/空表 MUST 解析为内置默认规则表，其输出与旧
`resolveCardHarness` 逐字节等价（解耦不改变存量行为）。规则可同时声明 harness 与
model，model 经跨家族校验（同 `harnessKnowsModel` 口径），非法规则 MUST 在写面与
加载面双处具名拒收，文件字节不变；`when` 中出现未知键 MUST 视为非法（一条永不
命中的规则比没有更坏）。

#### Scenario: absent policy keeps today's behavior byte-identical

- **GIVEN** 无 `~/.facet/dispatch-policy.json`
- **WHEN** 任一卡解析 harness
- **THEN** 输出与旧 resolveCardHarness 对拍相等（harness/model/via）

#### Scenario: a rework rule routes retries to a stronger tier

- **GIVEN** 规则表含 `{"when":{"attempt":{"gte":1}},"harness":"claude","model":"opus"}`
- **WHEN** 一张 attempt=2 的卡被重派
- **THEN** task.claimed 事件 detail 含 ruleId=rework、harness=claude、model=opus
- **AND** 首派（attempt=0）不命中该规则

#### Scenario: every dispatch is explainable

- **GIVEN** 近 N 轮派发
- **WHEN** tide inspect
- **THEN** 输出各规则命中计数行（含 0），计数之和等于派发卡数
