# Tasks

> 锚点见 design.md §Context；不要重新调研。规则照 tide worker 通则：不 build、不 commit、只改点名文件。注意：本 change 自己就先以 tasks.md 形态存在（`tide` schema 尚未落地），它的第一个真实 dogfood 对象就是紧随其后的下一个 change。

## 1. 任务计划契约（纯函数先行）

- [x] 1.1 实现 `server/tide-task-plan.js`：解析 + 校验 `tasks.yaml`（形状见 design D3：id/kind/role/change/repo/files/acceptance/needs/cls），校验规则=id 唯一、kind 闭集、needs 引用存在、无环、acceptance 非空且 kind ∈ `CARD_ASSERTION_KINDS` —— **verify**: `node --test server/tide-task-plan.test.js` 全绿；负例至少三条（悬空 needs / 环 / 未知 kind 各一，均 fail-loud 并点名）
  - 验证：`node --test server/tide-task-plan.test.js` → pass 23 / fail 0；负例四条：`needs_dangling`（点名 `9.9`）、`needs_cycle`（`1.1 → 2.1 → 1.1`）、`kind_unknown`、`acceptance_kind_unknown`，均抛 `TaskPlanError` 并带 `task <id> field <field>`。
- [x] 1.2 派发器接线：`scripts/tide-run-backlog.mjs` 有 `tasks.yaml` 时按任务分卡（`bl-<change>--<taskid>`，role 取任务字段），无则走 legacy 并标 `legacy` —— **verify**: 单测用 fixture change 各跑一条；legacy 报告含 `legacy` 字样；acceptance 改用任务自己的数组，不再用 `file-contains tasks.md "- [x]"`（legacy 卡除外）
  - 验证：`node --test --test-name-pattern="1.2" server/tide-task-plan.test.js` → 2/2 绿。fixture 里 `demo` 三张卡 `bl-demo--1.1/2.1/3.1`（needs `1.1`/`2.1`，acceptance 各自来自 tasks.yaml），`demo-legacy` 仍是 `bl-demo-legacy` 且 stdout 含 `legacy`；坏计划（needs `9.9`）exit 2、stderr `task 1.1 field needs`。回归：`scripts/test-tide-whitelist-derive.mjs` 3/3、`scripts/test-role-binding-gate.mjs` 3/3、`test/tide-budget-enforcement.test.mjs` 3/3 绿。

## 2. 台账阶段列与依赖门

- [x] 2.1 `lib/wave-ledger.js`：`task_ledger` ADD COLUMN `kind`（默认 `implement`）与 `needs`（默认 `'[]'`）；`createTask`/`listTaskLedger` 读写两列 —— **verify**: 迁移对旧台账无破坏（旧行读回默认值），单测覆盖
  - 验证：`node --test --test-name-pattern="2.1" server/tide-task-plan.test.js` → 3/3 绿。迁移用 `taskLedgerColumnPlan` 纯函数 + `ensureTaskLedgerColumns`（PRAGMA 后 ADD COLUMN），测试真删两列写旧行，重开后读回 `kind=implement` / `needs=[]`；新写入 `kind=review` / `needs=["legacy-1"]` 原样读回。
- [x] 2.2 `planOffers` 依赖门：needs 未全 done 不 offer、悬空 id fail-loud 写 `task_events`；WIP 上限只数在飞 `kind=implement` 卡（design D5） —— **verify**: 三条单测（依赖未完成/悬空/容量只计 implement）
  - 验证：`node --test --test-name-pattern="2.2" server/tide-task-plan.test.js` → 3/3 绿。`offerTask` 自己就是门（所有 offer 通道同一条）：pending → `needs_pending` 且行留 `queued`；悬空 → `needs_dangling` + `task.needs_dangling` 事件（detail.dangling 点名）；`planOffers` 的 `usage` 只数在飞 implement（同波次一张在飞 review 不占额度）。
- [x] 2.3 `wave_reviews` ADD COLUMN `task_id`（nullable）；`recordReview` 接受可选 `taskId`；读面按 change 能聚合到任务 —— **verify**: 单测断言旧行 task_id 为 NULL 时按 change 级读出，新行带任务 id
  - 验证：`node --test --test-name-pattern="2.3" server/tide-task-plan.test.js` → 1/1 绿。旧行 `taskId=null`、新行 `bl-demo--2.1`；round 仍按 (wave,change) 自增；`block` 无 reasons 仍被拒。

## 3. 审核/验证卡的生成与合并准入

- [x] 3.1 review 卡 needs=同 change implement 卡、verify 卡 needs=review 卡（派发器自动注入；tasks.yaml 允许只写 change 级） —— **verify**: fixture 断言生成的三类卡 needs 链正确
  - 验证：`node --test --test-name-pattern="3.1" server/tide-task-plan.test.js` → 2/2 绿。`planCardSpecs` 走 `resolveTaskNeeds`：review→`[1.1]`、verify→`[2.1]`；显式 `needs` 优先于自动链。派发器把 plan id 映射成台账 id（`bl-<change>--<id>`），1.2 的 dump 断言同链。
- [x] 3.2 合并准入纯函数 `mergeGateFor(change)`：目标任务 gate pass ∧ review pass ∧ verify pass|env_gated_pending，缺段点名缺失项并写 `task_events` —— **verify**: 单测四条覆盖（三类缺一段各一 + 全齐一），与 `server/tide-gate.js` 零共用修改（只读其 verdict）
  - 验证：`node --test --test-name-pattern="3.2" server/tide-task-plan.test.js` → 5/5 绿（gate 缺 / review 缺 / verify 缺 / 全齐 + env_gated_pending 点名 `4.1` / 拒绝也写 `task.merge_admission`）。`server/tide-gate.js` 与 `completeTask` 零改动（`git diff --stat` 不含 tide-gate.js）。

## 4. openspec schema `tide`

- [x] 4.1 写 `openspec/schemas/tide/schema.yaml`（project-local）：artifacts proposal → specs → design → task-plan(generates tasks.yaml) → tasks(生成投影) —— **verify**: `openspec schemas --json` 列出 `tide` 且 source=project-local；`openspec new change` 用一个临时 change 名试跑，产出的 artifactPaths 含 task-plan
  - 验证：`openspec schemas --json` → `{"name":"tide","artifacts":["proposal","specs","design","task-plan","tasks"],"source":"project"}`（CLI 的枚举值是 `project`，即 project-local）；`openspec new change zz-tide-schema-smoke --schema tide --json` 后 `openspec status --change … --json` 的 `artifactPaths` 含 `task-plan → tasks.yaml`。模板在 `openspec/schemas/tide/templates/`（schema 的 `template:` 相对该目录）。
- [x] 4.2 临时 change 上跑 `openspec validate --strict` 与 `openspec status` —— **verify**: 两命令对新 schema 的 change 不报 schema 错；临时 change 删除不外溢
  - 验证：`openspec validate zz-tide-schema-smoke --strict` → `Change 'zz-tide-schema-smoke' is valid`（rc=0）；`openspec status` → `Progress: 5/5 artifacts complete`（含 task-plan）。同一 tasks.yaml 过 `loadTaskPlanFile` → `ok=true tasks=1`。临时 change 已 `rm -rf`，`openspec/changes` 下无残留。

## 5. 口径文档

- [x] 5.1 `packs/tide-guide` 的 `tide-status` 与 `tide-dispatch` 技能各补一段：状态口径=tide status/台账（openspec status 只答工件写完没）；`tasks.yaml` 存在时的行为差异 —— **verify**: `node --test scripts/tide.test.mjs` 绿（行数/黑名单闸）；`check-tide-skill-sync.mjs --fix` 后 exit 0
  - 验证：`node --test scripts/tide.test.mjs` → pass 23 / fail 0（tide-status 正文 44 行 ≤45、tide-dispatch ≤60、黑名单零命中）；`node scripts/check-tide-skill-sync.mjs --fix` → `已物化 2 个文件` rc=0，随后 `check` → `✓ 一致（5 技能 · version 1.5.0）` rc=0。pack 版本保持 1.5.0（改版本会牵动 manifest + 五份 frontmatter + 版本断言，超出本 change 点名面）。
- [x] 5.2 `notes/dogfood-plan.md`：写明下一个真实 change 用 `tide` schema 的验收步骤（建 change → task-plan → 派发 → 三卡 → merge 准入） —— **verify**: 文件存在，步骤可照做
  - 验证：`openspec/changes/tide-task-plan-and-role-stages/notes/dogfood-plan.md` 已写；其中「0 前置 / 1 建 change / 2 task-plan / 3 派发 / 4 三卡与合并准入 / 5 回填归档」六段命令均在本轮 4.1/4.2/1.2 实测过（schemas/new/status/validate/--dry-run dump 全跑过）。

## 6. 负例自证（闸真能红）

- [x] 6.1 注入坏 fixture 跑一遍全链：tasks.yaml 删掉 verify 卡 → merge 准入拒绝并点名；needs 成环 → 派发拒绝 —— **verify**: 两条负例输出各点名，确认非恒绿
  - 验证：`node --test --test-name-pattern="6.1" server/tide-task-plan.test.js` → 2/2 绿。(a) 无 verify 的计划经真 `registerTideCard` 落台账（`kind=review`、`needs=["bl-demo--1.1"]`），implement done + review pass 后 `mergeGateFor` 仍 `ok=false` 且 `missing` 点名 `verify`；(b) 成环计划 → dispatcher exit 2，stderr 含 `dependency cycle: 1.1 → 2.1 → 1.1`，stdout 无 `TIDE_PLAN`（一张卡都没规划）。
