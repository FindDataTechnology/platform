# Proposal

## Why

多岗位「各司其职」在 tide 里目前只是人格文字，台账结构上没有位置。2026-12-11 探索确认了三处机械错配（全部有源码实证）：

1. **派发的唯一粒度是整条 change**：`scripts/tide-run-backlog.mjs:324`「One change = one card」；任务从 `tasks.md` 复选框数出来（openspec `dist/utils/task-progress.js` 正则），复选框只承载「做没做」，不承载**谁做**、**在等谁**、**验过什么**。
2. **交付靠自证加一个 grep**：`tide-run-backlog.mjs:350` 把 acceptance 定为 `file-contains tasks.md "- [x]"`——worker 自己勾框即为交付，「有人勾了任何一个框」不是验证。
3. **角色被折叠掉**：`server/tide-topology.js` 的 `TIDE_RUNTIME_PRESETS` 把六岗塌成 conductor/worker/gate 三个运行时；审核、验证没有对应的任务行——`wave_reviews` 按 change 记一张表（`lib/wave-ledger.js:539`），gate 的四项机器检查是确定性代码。想「按岗位分工」就得有审核卡、验证卡，而这两类卡今天不存在。

openspec 的 `status` 本身不是问题（tide 运行面零调用者）：问题是 tasks.md 的复选框**结构上装不下**角色/依赖/验收/证据，而派发器把它当唯一来源。

## What Changes

### 一、任务计划工件（openSpec project-local schema `tide`）

- 新增 `openspec/schemas/tide/schema.yaml`（project-local，`resolver.js` 优先级高于内置）：proposal → specs → design → **task-plan**（新工件，`generates: tasks.yaml`）→ tasks（降级为**生成投影**，由 steward 归档前从台账回填复选框）。
- `tasks.yaml` 形状：`tasks[] = {id, kind: implement|review|verify, role, change, repo, files[], acceptance[{id,kind,...}], needs[]（任务 id 依赖）, cls: codeable|env-gated}`。tk 的唯一机器可读来源；tasks.md 不再是派发输入。
- 现有 `spec-driven` schema 不删：存量 change 继续用；新 change 用 `tide`。

### 二、台账角色阶段（`lib/wave-ledger.js` + `server/tide-dispatch.js`）

- `task_ledger` 增两列：`kind`（implement/review/verify/merge）与 `needs`（JSON 数组，任务 id）。
- offer 计算（`planOffers`）增依赖门：`needs` 中任一任务未 `done` 即不 offer；review 卡额外要求其 change 的 implement 卡已 `done` 且带 gate pass 证据。
- `wave_reviews` 升级为按**任务**记（`task_id` 列），verdict ∈ pass|block，block 必带非空 reasons（`recordReview` 既有约束原样）。
- **done 的路径不变**：`completeTask` 仍只认确定性 gate 的 `pass`（覆盖 CI/acceptance/白名单/strict 四项）。审核/验证的 verdict 是**合并准入证据**：`mergeTideTask`/steward 合并前要求 `gate pass ∧ 该 change 的 review 卡 pass ∧ verify 卡 pass（或 env_gated_pending 注明尾项）`。LLM 裁决 MUST NOT 单独把任务置 done。

### 三、派发器从任务计划分卡

- `tide-run-backlog.mjs`：`--change` 解析改为读 `tasks.yaml`；每任务一张卡（`bl-<change>--<taskid>`），`kind` 写进卡与 claim 的 role；`tasks.md` 仅作为人读面同步（steward/收尾回填）。
- 现有 `--changes <id>` CLI 表面不变；无 `tasks.yaml` 的存量 change 退回旧路（整条 change 一张卡）并在报告里标 legacy。

### 四、status 口径除名

- 文档与 tide 技能：运维读状态只认 `tide status`/工作台/台账；`openspec status` 仅用于「工件写完没」（proposal/specs/design 文件存在性），不再当任务进度。
- `tide entry` 的 proposal 校验仍在（spec 层不动）。

## Non-goals

- **不脱离 openspec**：规格层（proposal/specs/strict validate/archive/backup）保留——它是既有真闸，未被替代品覆盖。
- **不让 LLM verdict 进 done 路径**（v2「确定性门优先」不动，见 design D1）。
- 不改 fleet-packs 六岗 persona（本轮只建运行时结构；persona 已在 redesign-tide-reviewer-role 落三维）。
- 不迁存量 change 到 `tide` schema（逐条迁移属后续）。

## Capabilities

### New Capabilities

- `tide-task-plan`：机器可读任务计划工件（tasks.yaml）的形状与从 change 到卡的映射契约。
- `tide-role-stages`：台账任务 kind/依赖/阶段准入——review/verify 卡的存在、依赖门、合并准入三证据。

## Impact

- **代码**：`openspec/schemas/tide/schema.yaml`（新）；`lib/wave-ledger.js`（task_ledger 两列、planOffers 依赖门、wave_reviews 加 task_id）；`server/tide-dispatch.js`（卡生成与 offer 逻辑）；`server/tide-gate.js` 与 `completeTask` **零改动**（done 路径不变是硬边界）；`scripts/tide-run-backlog.mjs`（tasks.yaml 解析与分卡）；`scripts/tide-task-classify.mjs`（tasks.yaml 的 cls 字段取代 tasks.md 正则）；`packs/tide-guide` 的 dispatch/status 技能（legacy 提示与状态口径）。
- **数据**：`tide.db` 的 `task_ledger` 增两列（ADD COLUMN，向后兼容）；`wave_reviews` 增 `task_id` 列（nullable，旧行视为 change 级）。
- **风险**：① schema 切换影响所有新 change 的工件生成——先在一个真实 change 上 dogfood 再推广；② offer 依赖门若实现错会饿死任务（needs 指向不存在的 id 时 fail-loud 而非静默不 offer）；③ 分卡会让卡数量翻倍以上（implement/review/verify 各一张），WIP 上限语义要按 kind 重述，否则容量闸误判。
- **依赖**：无新 server/表；复用 `task_claims` 租约与 `task_events`。
