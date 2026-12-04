# Tasks

## 1. 共享评测状态派生

- [ ] 1.1 把 `server/owner-inbox.js` 的 `unevaluableReasonOf` 与「evaluation.status」派生抽到共享导出（`server/` 或 `packages/core`），inbox 与 tuning 共用，单一真源。
- [ ] 1.2 定义展示状态：`queued`（真在进程内队列）/`unevaluated`（无报告、未在跑）/`unevaluable`（有失败原因、跑不了）/`failed`（评测跑过未过）/`passed`/`promoted`/`rejected`。若需精确 `queued`，后端 `/api/skill-evolution/candidates` 暴露 `queuedIds`（可选）。

## 2. 调优页状态与动作

- [ ] 2.1 `SkillCandidatesView.tsx:104` 改为按上述派生渲染，不再用 `skillEvo.status.candidate` 一律「排队中」。
- [ ] 2.2 `PersonaAmendmentsView.tsx` 同样改。
- [ ] 2.3 「重跑评测」在 `unevaluable` 时隐藏（对齐 inbox 已实现），改「补充证据」指引或仅「驳回」。

## 3. 文案统一

- [ ] 3.1 `skillEvo.status.*` 与 `inbox.eval.*` 合并为一组评测状态键（五语齐全）：`queued/unevaluated/unevaluable/failed/passed`。`unevaluable` 文案带原因槽。
- [ ] 3.2 `check-locales` 绿；无裸键。

## 4. 验收

- [ ] 4.1 真机 ego：`/tuning` 的 17 条 candidate 不再显示「评测排队中」；缺 `scenario prompt` 的显示「无法评测：…」且无「重跑评测」；从未评测的显示「待评测」。
- [ ] 4.2 负例：`status:"candidate"` + `evalReport:{error:"scenario prompt is required"}` → 「无法评测」无重跑按钮；`status:"candidate"` 无 report 且在队列 → 「排队中」；可区分。
- [ ] 4.3 回归：`evaluated`/`promoted`/`rejected` 显示不变；inbox 与 tuning 对同一候选说法一致。
- [ ] 4.4 单测：状态派生六种输入映射。