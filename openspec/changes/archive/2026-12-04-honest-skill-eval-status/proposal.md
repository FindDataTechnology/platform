# Proposal

## Why

调优页的技能候选把「评测失败/无法评测」标成**「评测排队中」**——一个会主动误导人「等一下就好」的措辞，而这些候选其实**永远不会被评测**（缺证据场景），需要主人**补充证据**才能推进。

真机取证（2026-12-04，ego-browser，aloadtree 身份）：

- `/api/inbox?lanes=skill-candidate`：**17 条候选全部 `evaluation.status = "unevaluated"`**；`/api/tuning/verdicts` 计数 `pass:0 / fail:0 / inconclusive:0`——**从未有过任何评测结论**。
- 首批里若干条带失败原因：`scenario prompt is required (the evidence scene the candidate claims to help)` —— 即评测根本无法进行。
- 但调优页 `web/src/components/skills/SkillCandidatesView.tsx:104` 对 `status:"candidate"` 一律渲染 `t("skillEvo.status.candidate")` = **「评测排队中」**（`zh-CN/common.json:5552`）；`candidate` 是**从未评测**的原始状态，不是「排队」。
- 对照：待办页（`owner-inbox.js`）在 [[age-and-batch-inbox-stale-items]] 后已能区分 `unevaluated` + `unevaluableReason`（label 如实、并隐藏「重跑评测」按钮）；**调优页这条面没跟上**，同一数据两种说法（inbox 说「未评测/不可评测」，tuning 说「排队中」）。

后果：主人看到「评测排队中」以为系统在后台处理、稍后自会出结果；实际永远不会有结果，候选静静烂在列表里（与待办积压同族）。措辞不诚实 = 用户不做该做的动作（补证据或驳回）。

## What Changes

让调优页（`SkillCandidatesView` / `PersonaAmendmentsView`）的状态与待办页**同源、同口径**：

1. **区分状态**：不再把 `status:"candidate"` 一律叫「排队中」。按 `evalReport` 判：
   - 无报告且未在跑 → 「待评测」（或复用 inbox 的「未评测」措辞）
   - 有失败原因（如缺 `scenario prompt`）→ **「无法评测：<原因>」**（复用 `unevaluableReason` 判据）
   - 真在队列中（若进程内队列有该 id）→ 才叫「评测排队中」
   - `evaluated` 但未过 → 「评测未通过」
2. **动作一致**：「重跑评测」在无法评测时隐藏（与 inbox 已实现一致），改为「补充证据」指引或仅「驳回」。
3. **单一真源**：把 inbox 已有的 `unevaluableReasonOf` / 评测状态派生抽到共享层（`packages/core` 或 `server/` 导出），调优页与待办页共用，避免两处各判各的。措辞复用统一 locale 键（`inbox.eval.*` 与 `skillEvo.status.*` 合并为一组）。

## Impact

- 能力：`skill-self-evolution` / `tuning` 面、与 `owner-inbox` 的评测状态口径统一。
- 文件：`web/src/components/skills/SkillCandidatesView.tsx`（状态派生 + 动作）、`web/src/components/skills/PersonaAmendmentsView.tsx`（同）、可能的 `packages/core`/`server` 共享 `unevaluableReasonOf` 与状态派生、locale（`skillEvo.status.*` 与 `inbox.eval.*` 合一）。
- 真源：`/api/skill-evolution/candidates` 已含 `evalReport`；只改前端派生与文案，不改后端（若要精确「是否真在进程内队列中」，需后端暴露 `queuedIds`，可选）。
- 风险：低——纯展示/文案。要回归：从未评测的显示「待评测」、无法评测的显示原因、真通过/未通过的显示对应、未知不误标「排队中」。
- 负例自证：构造一条 `status:"candidate"` 且 `evalReport:{error:"scenario prompt is required"}` → 显示「无法评测」且无「重跑评测」按钮；构造 `status:"candidate"` 无 report 且在队列 → 「排队中」；两者可区分。
