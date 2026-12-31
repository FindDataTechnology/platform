# live-stage-answer-or-defer Specification

## Purpose

直播弹幕应答遵守「命中照讲、未命中如实待补」：命中仓内版本化语料时立刻返回三段回答与舞台意图；
未命中时不编造，登记待补且同一问题只记一次。

## ADDED Requirements

### Requirement: 命中语料返回三段回答与舞台意图

`live-stage/server/intro.mjs` 的 `answer(text, user, scene)` MUST 从 `content/active.json` 指向的版本语料与
`recipes.json` 组装 `hook + body + cta` 三段 `speech`，并在条目声明了 `demo`/`intent` 时返回对应舞台意图
（`video:<id>`、`browse:<script>` 等）。

#### Scenario: A1 命中 promo-video / showcase

- **WHEN** 弹幕为「有宣传片吗」或「看板数据长什么样」
- **THEN** 立即返回 `promo-video`（`intent=video:tide-v5`）或 `showcase`（`intent=browse:showcase`）的三段回答

### Requirement: 未命中如实登记待补且同问去重

`registerFollowup(text, user)` MUST 按归一化文本（大小写、空白不敏感）查找已有待补记录：存在则返回原编号且
MUST NOT 追加新行；不存在才分配新编号追加到 `followups.jsonl`。`answer` 兜底话术 MUST 如实说明没有核实过的答案
并给出待补编号。

#### Scenario: A2 同问重复不重复记账

- **WHEN** 同一未覆盖问题被重复提问（含空白差异），随后出现另一个新问题
- **THEN** 重复问返回同一待补编号且台账不增行；新问题才获得下一个编号
