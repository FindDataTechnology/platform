# Tasks

## 1. 共享评测状态派生

- [x] 1.1 把 `server/owner-inbox.js` 的 `unevaluableReasonOf` 抽到 `packages/core/src/lib/skill-eval-status.ts`，inbox 与 tuning 共用，单一真源（owner-inbox 保留 re-export 兼容既有测试）。
- [x] 1.2 定义展示状态：`unevaluated`（无报告/未知错误）/`unevaluable`（缺 scenario prompt，跑不了）/`failed`（跑过未过）/`passed`/`promoted`/`rejected`。精确 `queued`（真在进程内队列）需后端暴露 `queuedIds` —— 该任务标注为可选，本次未做（无后端队列读面），`evalDisplayStatusOf` 不臆造「排队」。

## 2. 调优页状态与动作

- [x] 2.1 `SkillCandidatesView.tsx` 改为按 `evalDisplayStatusOf` 渲染，不再用 `skillEvo.status.candidate` 一律「排队中」；评测原因同时读 `evalReport.reason ?? evalReport.error`。
- [x] 2.2 `PersonaAmendmentsView.tsx` 同样改。
- [x] 2.3 「重跑评测」在 `unevaluable` 时隐藏（派生状态守卫），对齐 inbox。

## 3. 文案统一

- [x] 3.1 `skillEvo.status.*` 与 `personaEvo.status.*` 新增 `unevaluated/unevaluable/failed/passed`（五语齐全）。`inbox.eval.*` 保持原键不动。
- [x] 3.2 `check-locales` 绿（五语各 5295 keys 对齐，无裸键）。

## 4. 验收

- [~] 4.1 真机 ego：本地 8GB 禁启动全量 app；由 CI + 真机验收执行（派生逻辑已由 4.2/4.4 单测覆盖）。
- [x] 4.2 负例：`status:"candidate"` + `evalReport:{error:"scenario prompt is required"}` → `unevaluable`；`status:"candidate"` 无 report → `unevaluated`；可区分（`test/skill-eval-status.test.mjs`）。
- [x] 4.3 回归：`evaluated`/`promoted`/`rejected` 映射不变；单测覆盖。
- [x] 4.4 单测：状态派生六种输入映射（`test/skill-eval-status.test.mjs`，6/6 绿）。
