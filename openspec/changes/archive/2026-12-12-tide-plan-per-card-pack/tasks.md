# 任务：tide-plan-per-card-pack

- [x] 1.1 `server/tide-task-plan.js`：tasks.yaml schema 接受卡级 `pack`/`agent`（可选、非空字符串；形状错才红）— **verify**: 加两条 fixture（带/不带字段）跑 plan 校验，带字段的 fixture 解析出 pack/agent，旧 fixture 行为逐字节不变；`node --test server/tide-task-plan.test.js` 全绿
  - **证据**: `server/tide-task-plan.js:74`（`TIDE_CARD_PACK_FIELD`/`TIDE_CARD_AGENT_FIELD`）·`:146`-`:147`（shape-only 解析）·`:155`/`:158`（`pack_invalid`/`agent_invalid` 只在形状错时红）·`:380`-`:381`（`planCardSpecs` 带出 pack/agent）·`:399`/`:404`（`taskCardPackOf`/`taskCardAgentOf` 同源读卡/台账行）
  - **单测**: `server/tide-task-plan.test.js` 4 条（本次补——bee5833 只带了解析器与 `scripts/tide.test.mjs`，本文件的 4 条漏了）：带/不带字段解析、旧 fixture 卡规范逐字节等价（去掉 pack/agent 两键后 deepEqual）、`pack:123`/`pack:""`/`agent:7`/`agent:""` 四负例、reader 读卡与台账行 · 红绿对照：把 `:146`/`:147` 临时改恒 null → 2 条红（`✖ 1.1 card-level pack/agent…`、`✖ 1.1 an old fixture's card specs…`），还原后全绿
  - **复跑**: `node --test server/tide-task-plan.test.js` → `tests 29 / pass 29 / fail 0`（2026-12-12 本机，node v22.23.5）
- [x] 1.2 `scripts/tide-run-backlog.mjs`：解析卡时把 `pack`/`agent` 写进 `card.source.tide`（与 kind/role 同处）；`built[]` 项带出；`dispatchTask` 调用点按卡传 `packRef/agentId`（缺省回落 run 级）— **verify**: 新单测：fixture tasks.yaml 两卡绑不同 pack，`built` 两项的卡字段各自正确；`node --test scripts/tide.test.mjs` 全绿；dry-run 输出（TIDE_PLAN dump）含 pack 字段
  - **证据**: `scripts/tide-run-backlog.mjs:621`-`:622`（仅声明时写 `card.source.tide.pack`/`.agent`，旧卡不落 key）·`:624`（TIDE_PLAN dump 带 pack/agent）·`:630`（`built[]` 带出）·`:848`（`packForTask = 卡级 ?? run 级`）·`:869`（`facetChatArgs` 按卡传 `packRef/agentId`；`agent` 链：显式 flag > 卡级 agent > 卡 role > run 级）·`:916`-`:917`（有任何卡级 pack 就走 facet runner，避免 raw-acp 静默 packless）
  - **单测**: `scripts/tide.test.mjs` 新增 2 条 —— ①dry-run dump：1.1=`/packs/blueprint`+`hc-architect`、1.2=`/packs/impl`、1.3=null；②真派发（fake facet）：DB 里两卡 `card.source.tide.pack` 各自正确、未声明的 1.3 无 key，argv 逐卡 `--pack` 分别为 blueprint/impl/run-default 且 `--agent` 按卡
  - **复跑**: `node --test scripts/tide.test.mjs` → `tests 28 / pass 28 / fail 0`；红绿对照：临时回退 dump 键与 `packRef: packForTask(task)` → 2 条红（`AssertionError: 1.1 带自己的 pack` 等），还原后全绿
- [x] 1.3 G5 同源修：`scripts/tide.mjs` 的 `list --json` 卡面投影带出 `role`（读 `taskRoleOf` 同源字段）— **verify**: 新单测：造一条 role=hc-architect 的卡，`tide list --wave ... --json` 输出 role 非 null 且等于 claim 事件里的值
  - **证据**: `scripts/tide.mjs:844`（`tasksOf(wid).map((t) => ({ ...t, role: taskRoleOf(t) }))`，reader 由 `:841` 动态引入 `server/tide-dispatch.js`，读面不背着 dispatch 全量启动）
  - **单测**: `scripts/tide.test.mjs` 新增 1 条 —— 造 role=hc-architect 卡 → claim（role 取 `taskRoleOf`）→ `list --wave … --json` role === `task.claimed.detail.role` === `hc-architect`；`show --json` 同一值；无 role 的旧卡仍为 null
  - **复跑**: `node --test scripts/tide.test.mjs` → `tests 28 / pass 28 / fail 0`；红绿对照：临时回退投影 → `AssertionError: list 投影的 role 非 null 且等于 claim 事件值；实得 undefined`，还原后绿
- [x] 1.4 `openspec validate tide-plan-per-card-pack --strict` + 归档 — **verify**: 退出码 0
  - **证据**: `openspec validate tide-plan-per-card-pack --strict` → `Change 'tide-plan-per-card-pack' is valid`（exit 0；INFO: `skip_specs` → zero deltas accepted）· 归档前 `cp -R openspec/specs /tmp/openspec-backup-20261212-011500` · 归档 `openspec archive tide-plan-per-card-pack --yes` → `Task status: ✓ Complete`，归档为 `changes/archive/2026-12-12-tide-plan-per-card-pack`（exit 0）

## 实施注意

- 卡级字段缺省时行为与现在**逐字节一致**（这是兼容性硬约束，不许在旧路径上加任何默认值改写）。
- `card.source.tide` 是 JSON 列内嵌，旧行缺字段读回 null，不需要迁移。
- b7 的实证坐标可复跑（本 change 前）：`scripts/tide-run-backlog.mjs:150`（run 级 packRef，现 `:154`）、`:817`（agentForTask 只选 agent，现 `:832`）、wave open-guard（同 fleet 第二波 dry-run 报 already has an open wave）。

