# bot-outbound-accountability-ledger

## Why

规格 `openspec/specs/principal-disclosure-accountability/spec.md:47` 要求：

> 每次对外发言 SHALL 记录：`principal`、`audience`、`disclose_level`、`mandate_ref`、
> `precedent_refs`、`content_digest`、`reversible_until`、`created_at`。内容原文 MUST NOT 写入台账。

`lib/outbound-message.js` 已经**算出**了这份台账（`gate.ledger`，7 个字段齐全），
`server/routes/actions.js` 也把 `contentDigest` 回了调用方——但 **bot 车道的落库是空的**：

```js
recordOutboundLedger?.(gate.ledger);   // 这个名字在整个仓里不存在
```

`?.` 挡的是 nullish **值**，挡不住未声明的**名字**，所以每次 bot 出站都抛
`ReferenceError`，被两处 `try/catch` 吞掉——一处每次发话打一条误导性的
"outbound ledger write failed"，另一处静默。**结果是：bot 替你对外说的每一句话，都没有台账。**

2026-11-10 已把该缝显式声明为 `null`（`gate-undeclared-identifiers`），行为不再抛错、
但**仍然不记录**——规格违反依然存在，只是不再伪装成故障。本单记录这个缺口与两条可行路线，
等 disclosure 所有者裁决。

## 为什么不能"顺手写进去"

`action_audit`（唯一带 mandate 列的表）要求这 7 列 NOT NULL：

`line` / `action_id` / `args_digest` / `risk` / `target` / `impact_text` / `result_summary`

一次 bot 发话**一个都填不出来**——它是"对话里说了一句话"，不是"执行了一个提案里的动作"。
硬凑（例如 `action_id = "bot-reply"`、`target = chatKey`）会把两本概念的账混成一本，
而 design 里"不新建表"的理由是"两本账会对不上"——凑出来的行恰恰会让它们对不上。

## 两条路线（需裁决）

**A. 新建 `outbound_ledger` 表**：字段照规格 7 列 + `channel`；`action_audit` 保持不动。
- 好处：语义干净，bot/其它对外车道（邮件、短信、客服台）都能共用。
- 代价：需要一条迁移 + 一个读面（"对某客户说过的所有话"目前是按 action_audit 检索的，
  新表要接上同一检索语义，否则主人在两处查同一件事会得到不同答案）。

**B. 放宽 `action_audit` 的 NOT NULL**：让非提案型发言以 null 的 action 列落库。
- 好处：只有一本账，检索天然统一。
- 代价：既有查询与断言都假设这些列有值（`test-*` 里有多处按 `action_id` 过滤），
  且"这行是提案动作还是对话发言"只能靠列空值区分，容易被读错——本仓刚因为
  "读不到当成不存在"栽过多次。

**倾向 A**，但这需要 disclosure 侧确认检索语义与 `precedent_refs` 的来源；
`precedent_refs` 目前 `gate.ledger` 里也没有，规格要求它，需一并明确。

## What Changes

（本单只立账，不改代码。）

## 验证（实现时）

- 单测：一次 bot 出站后，台账表新增一行，7 个字段齐全，且**原文不落库**（只 digest）。
- 单测：非 JSON 帧 / 被闸拦下的发言**不写**台账（拦下的不算"说过"）。
- 读面：按 principal / 按对象 / 按披露层级 / 按可撤销状态 四种检索都返回该行。
