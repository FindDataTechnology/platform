---
story: none
story_exempt_reason: "提案产线常驻载体 change（机制面；其存在本身是 launcher 每 2h 提案岗回合的调度锚点，不承载产品故事）"
---

# Proposal: tide-proposer-sweep

## Why

`tide-proposer-proactive-round` 立了 launcher 拍（每 2h 提案岗回合），但回合本身
需要一个**可重复执行的载体 change**——与 `tide-blueprint-sweep`、`tide-dispatcher-inspection`
同形。本 change 就是那条产线的载体：常驻提案岗回合，每拍从 `drive.proposal_suggestions`
事件读 gaps，取前 N=2 个领域，创建 change 骨架（proposal + tasks + tasks.yaml），
strict 通过后点火。

## What Changes

每拍（launcher 调 `tide-run-backlog --changes tide-proposer-sweep --role proposer`）：
- 从台账读最近的 `drive.proposal_suggestions` 事件，取 gaps
- gaps 为空时 no-op（不空烧预算）
- 取前 N=2 个领域，为每个创建 `openspec/changes/add-domain-<domain>/` 骨架
- 骨架包含：`.openspec.yaml`、`proposal.md`、`tasks.md`、`tasks.yaml`
- 产物通过 `openspec validate --strict` 后由 launcher 点火

## 判据

- 正例：gaps 非空时脚本产出 ≥1 个 change 骨架，strict 过
- 负例：gaps 为空时脚本不产出、不报错（exit 0）