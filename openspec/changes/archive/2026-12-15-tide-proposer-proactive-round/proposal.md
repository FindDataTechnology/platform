---
story: none
story_exempt_reason: "提案产线机制面（缺口信号→提案岗定时回合），产品故事由各领域蓝图与 tide 蓝图另行承接"
---

# Proposal: tide-proposer-proactive-round

## Why（2026-12-14 02:40 实测）

`add-blueprint-gap-scan` 已让 drive 每轮产出 `drive.proposal_suggestions` 事件
（当前实况：**9 个缺口领域** investment-research / securities-trading / gov-politics /
marketing / education / video-creation / wanxing / erp / ecommerce，另 3 个被在途
change 声明）。但**没有任何岗位消费它**：

- `~/.facet/dispatch/launcher.sh` 全文无 proposer 调度拍（grep 零命中）；
- 台账里 `role='tide-proposer'` 的行 0 条（从未派过提案岗回合）；
- 16 个领域只落地 10 份蓝图（`product-blueprints/*.yaml`），其中 4 份是本轮
  add-domain-blueprints-lex 的一次性载体产物，做完即停。

用户 2026-12-12 的裁定「不存在一个不是智能体的岗位」+ 本次点名「大量蓝图没补齐、
故事和验证资料没做、很多领域没上线」——缺口信号有了而无人消费，正是该裁定的反例。

## What Changes

1. **launcher 增加提案岗定时回合**（~2h 一拍，与归档泵/巡检岗同形）：
   `tide-run-backlog --changes tide-proposer-sweep --role proposer`，输入是最近的
   `drive.proposal_suggestions` 事件；产物按既有 proposer 契约（change 骨架四件 +
   strict 通过 + 点火）。
2. **tide-proposer-sweep 作为常驻 change**（本 change 建立）：tasks.yaml 声明一张
   proposer 卡，其 acceptance 是「本轮提案目录通过 openspec strict 并已 first-dispatch」。
3. **WIP 闸**：每回合最多处理 N=2 个缺口领域（避免一次立 9 个 change 压垮槽位），
   剩余留在下一拍——与 proposer persona 的现有 WIP 纪律一致。

## 判据

- 正例：launcher 跑满一拍后，`drive.proposal_suggestions` 的 gaps 数量下降，且
  对应领域出现新的 change 目录（strict 过、已点火）。
- 负例：无缺口时该拍不起回合（不空烧预算）。
