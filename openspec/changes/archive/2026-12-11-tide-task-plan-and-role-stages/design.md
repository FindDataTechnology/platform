# Design

## Context

见 proposal.md — Why。锚点（2026-12-11 实测，worker 不要重查）：

- **派发**：`scripts/tide-run-backlog.mjs`——`:324`「One change = one card」；`:341` 读 `tasks.md` 文本；`:350` acceptance = `file-contains tasks.md "- [x]"`；`scripts/tide-task-classify.mjs` 用正则把 tasks.md 行分 codeable/env-gated。
- **台账**：`lib/wave-ledger.js`——`task_ledger`（:705，无 kind/needs 列）；`task_claims`（:733，role 列已有，默认 worker）；状态机 `TASK_TRANSITIONS`（:637）、`SETTLE_TARGET`（:1460）；`wave_reviews`（:539）按 change_id 记、`recordReview` 带「block 必带 reasons」校验；`completeTask` 只接受 gate pass|fail|unknown。
- **gate**：`server/tide-gate.js`——四检（ci/acceptance/openspec/whitelist）+ 第四态 `env_gated_pending`；change 绑定卡的 whitelist 是 advisory。
- **openspec CLI（v2.1.0）**：任务进度 = tasks.md 复选框正则（`dist/utils/task-progress.js`）；project-local schema 解析优先级最高（`dist/core/artifact-graph/resolver.js:125`：`<projectRoot>/openspec/schemas/<name>/schema.yaml`）；当前只装了内置 `spec-driven`。tide 运行面**零** `openspec status` 调用者（grep 过）。
- **接受断言闭集**：`facet/acceptance/acceptance.js` `CARD_ASSERTION_KINDS`（含 file-contains / exit-code / command-succeeds / output-contains / artifact-exists / browser-steps）。

## Goals / Non-Goals

**Goals**
- 台账里任务有种类、有依赖、有阶段准入；审核/验证成为真实任务行。
- 派发输入从复选框升级为可校验的 `tasks.yaml`；复选框只做投影。
- 存量 change 零破坏（legacy 路径保留）。

**Non-Goals**
- 不让 LLM verdict 进 done 路径（现状边界，见 D1）。
- 不迁移存量 change、不改 fleet-packs、不改 openspec 规格层。

## Decisions

### D1 done 的唯一来源仍是确定性 gate（用户已同意此取向）

审核/验证 verdict 是**合并准入证据**，不是 done 的来源。`completeTask` 与 `server/tide-gate.js` 本轮零改动——这是硬边界，防止「质量随 prompt 抖动」进完成路径。
备选（被否）：LLM verdict 作为 done 的一票——需要裁决证据模型与卡类型白名单，属另一 change。

### D2 project-local schema `tide` 承载 task-plan 工件

`openspec/schemas/tide/schema.yaml`：artifacts = proposal → specs → design → **task-plan**（generates `tasks.yaml`）→ tasks（生成投影，`instruction` 写明由台账回填、禁止手改正文）。存量 `spec-driven` 不动；新 change 的 `.openspec.yaml` 写 `schema: tide`（或项目 config 切默认，先手动）。
风险控制：先在一个真实 change 上 dogfood（用户指定的下一个 change），schema 只是工件图定义，不影响 CLI 的 validate/archive 语义。

### D3 tasks.yaml 形状（机器契约）

```yaml
tasks:
  - id: 1.1                # 与 tasks.md 编号对应，change 内唯一
    kind: implement|review|verify
    role: tide-implementer|tide-reviewer|tide-verifier   # 卡上的 claim role
    change: <change-id>
    repo: <path>
    files: [<glob/path>...]        # 即 file_whitelist
    acceptance: [{id, kind, ...}]  # 平台闭集
    needs: [<task id>...]          # 可为空
    cls: codeable|env-gated
```
校验器（纯函数，进 `node --test`）：id 唯一 / kind 闭集 / needs 引用存在 / 无环 / acceptance 非空且 kind 闭集。派发前跑；失败即拒派并点名。

### D4 review/verify 卡的依赖门与合并准入

- review 卡 `needs` = 同 change 的 implement 卡（派发器自动注入，tasks.yaml 可只写 change 级）；
- verify 卡 `needs` = review 卡；
- merge 准入（steward 读面）：目标任务 gate pass ∧ review pass ∧ verify pass|env_gated_pending。
- verdict 写入：`wave_reviews` 增 `task_id`（旧行 nullable=change 级）；`recordReview` 的 block-必带-reasons 约束原样保留。

### D5 WIP 上限按 kind 重述

容量闸（`planOffers` 的 wipLimit）从「在飞任务数」改为「在飞 implement 卡数」——review/verify 卡不吃容量（它们短、只读）。否则分卡后容量语义失真。

### D6 legacy 路径显式化

无 `tasks.yaml` → 旧整条 change 一卡，报告标 `legacy`；`tasks.md` 复选框 acceptance 保留给 legacy 卡（不删，避免存量断）。

## Risks / Trade-offs

- [风险] schema dogfood 失败会卡新 change 的工件生成 → 先用用户指定的真实 change 跑一轮，`openspec status`/`validate` 双验后再骑。
- [风险] needs 悬空会饿死任务 → D3 校验器 + `planOffers` fail-loud 双保险。
- [权衡] tasks.md 与 tasks.yaml 双份可能漂移 → tasks.md 明示「生成投影，勿手改」，steward 归档前回填；漂移门（对比复选框与台账状态）列为后续，不在本轮。
