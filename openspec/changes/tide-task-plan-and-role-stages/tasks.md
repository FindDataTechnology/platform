# Tasks

> 锚点见 design.md §Context；不要重新调研。规则照 tide worker 通则：不 build、不 commit、只改点名文件。注意：本 change 自己就先以 tasks.md 形态存在（`tide` schema 尚未落地），它的第一个真实 dogfood 对象就是紧随其后的下一个 change。

## 1. 任务计划契约（纯函数先行）

- [ ] 1.1 实现 `server/tide-task-plan.js`：解析 + 校验 `tasks.yaml`（形状见 design D3：id/kind/role/change/repo/files/acceptance/needs/cls），校验规则=id 唯一、kind 闭集、needs 引用存在、无环、acceptance 非空且 kind ∈ `CARD_ASSERTION_KINDS` —— **verify**: `node --test server/tide-task-plan.test.js` 全绿；负例至少三条（悬空 needs / 环 / 未知 kind 各一，均 fail-loud 并点名）
- [ ] 1.2 派发器接线：`scripts/tide-run-backlog.mjs` 有 `tasks.yaml` 时按任务分卡（`bl-<change>--<taskid>`，role 取任务字段），无则走 legacy 并标 `legacy` —— **verify**: 单测用 fixture change 各跑一条；legacy 报告含 `legacy` 字样；acceptance 改用任务自己的数组，不再用 `file-contains tasks.md "- [x]"`（legacy 卡除外）

## 2. 台账阶段列与依赖门

- [ ] 2.1 `lib/wave-ledger.js`：`task_ledger` ADD COLUMN `kind`（默认 `implement`）与 `needs`（默认 `'[]'`）；`createTask`/`listTaskLedger` 读写两列 —— **verify**: 迁移对旧台账无破坏（旧行读回默认值），单测覆盖
- [ ] 2.2 `planOffers` 依赖门：needs 未全 done 不 offer、悬空 id fail-loud 写 `task_events`；WIP 上限只数在飞 `kind=implement` 卡（design D5） —— **verify**: 三条单测（依赖未完成/悬空/容量只计 implement）
- [ ] 2.3 `wave_reviews` ADD COLUMN `task_id`（nullable）；`recordReview` 接受可选 `taskId`；读面按 change 能聚合到任务 —— **verify**: 单测断言旧行 task_id 为 NULL 时按 change 级读出，新行带任务 id

## 3. 审核/验证卡的生成与合并准入

- [ ] 3.1 review 卡 needs=同 change implement 卡、verify 卡 needs=review 卡（派发器自动注入；tasks.yaml 允许只写 change 级） —— **verify**: fixture 断言生成的三类卡 needs 链正确
- [ ] 3.2 合并准入纯函数 `mergeGateFor(change)`：目标任务 gate pass ∧ review pass ∧ verify pass|env_gated_pending，缺段点名缺失项并写 `task_events` —— **verify**: 单测四条覆盖（三类缺一段各一 + 全齐一），与 `server/tide-gate.js` 零共用修改（只读其 verdict）

## 4. openspec schema `tide`

- [ ] 4.1 写 `openspec/schemas/tide/schema.yaml`（project-local）：artifacts proposal → specs → design → task-plan(generates tasks.yaml) → tasks(生成投影) —— **verify**: `openspec schemas --json` 列出 `tide` 且 source=project-local；`openspec new change` 用一个临时 change 名试跑，产出的 artifactPaths 含 task-plan
- [ ] 4.2 临时 change 上跑 `openspec validate --strict` 与 `openspec status` —— **verify**: 两命令对新 schema 的 change 不报 schema 错；临时 change 删除不外溢

## 5. 口径文档

- [ ] 5.1 `packs/tide-guide` 的 `tide-status` 与 `tide-dispatch` 技能各补一段：状态口径=tide status/台账（openspec status 只答工件写完没）；`tasks.yaml` 存在时的行为差异 —— **verify**: `node --test scripts/tide.test.mjs` 绿（行数/黑名单闸）；`check-tide-skill-sync.mjs --fix` 后 exit 0
- [ ] 5.2 `notes/dogfood-plan.md`：写明下一个真实 change 用 `tide` schema 的验收步骤（建 change → task-plan → 派发 → 三卡 → merge 准入） —— **verify**: 文件存在，步骤可照做

## 6. 负例自证（闸真能红）

- [ ] 6.1 注入坏 fixture 跑一遍全链：tasks.yaml 删掉 verify 卡 → merge 准入拒绝并点名；needs 成环 → 派发拒绝 —— **verify**: 两条负例输出各点名，确认非恒绿
