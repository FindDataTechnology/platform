# Tasks

## 1. env-round 命令（只重派环境尾巴）

- [x] 1.1 `scripts/tide-env-round.mjs`（或并入 tide-run-backlog 的子命令）：读原任务台账 → 复用 classifyOpenTasks 取出 environment 尾巴 → 只对尾巴 offerTask（新任务带 parentTaskId）→ ACP 回合执行 → gate 重评整 change → settle；`tide env-round <taskId> [--wave <id>] [--json]`
  - 落点：`scripts/tide-env-round.mjs:217`（`planEnvRound`，纯：读任务→挑尾巴→出窄卡）/ `:273`（`remergeEnvRoundGate`，纯：并集重评）/ `:494`（`main`：建 wave → registerTideCard → offerTask → dispatchOffered → 回写）；`server/tide-task-card.js:39,206,237,272,325`（`parentTaskId` 上卡/读回/进 prompt）
  - 复跑：`node --test scripts/tide-env-round.test.mjs` → 21/21 pass（见 1.2 输出）
  - 退出码契约：0 升 pass / 4 仍 env_gated_pending / 2 入参错 / 1 被拒——`scripts/tide-env-round.mjs:491`
  - 实机未验：`main` 里的台账段（createWave/registerTideCard/dispatchOffered/completeTask）需要 better-sqlite3，本机 `node_modules` 为空 → `node scripts/tide-env-round.mjs bl-x` 如实报 `台账模块不可用（Cannot find package 'better-sqlite3'）` 并 exit 1（非静默失败）。真跑归 4.1。

- [x] 1.2 重派不重跑 codeable：worker prompt 只含 environment 尾巴段（分类器的 envGated 段），codeable 验收项零命中（用任务事件断言 codeable prompt 未进入）
  - 落点：`scripts/tide-env-round.mjs:155`（`envRoundPrompt` 只拼尾巴）/ `:188`（`tailsOnlyViolations`：id 边界感知 + 长文本命中即拦）/ `:217`（命中即 `ENV_ROUND_PROMPT_LEAKS_CODEABLE`，**不出卡**）；任务事件 `task.env_round` 带 `codeableRerun:false`（`main` 内 `recordTaskEvent`）
  - 复跑：`node --test scripts/tide-env-round.test.mjs`
  - 真实输出（节选）：
    ```
    ✔ planEnvRound: the round prompt carries tails and NOT the codeable criteria
    ✔ planEnvRound: fail-closed when a codeable criterion leaks into the prompt
    ✔ planEnvRound: tasks.md drift (tail now reads codeable) is not a leak
    ✔ tailsOnlyViolations: id matching is boundary-aware, short text is not a leak
    ℹ tests 21  ℹ pass 21  ℹ fail 0
    ```
  - 断言内容：prompt 含 `· 4.1/· 4.2`、含「不要重跑」、不含 `· 3.1`（仍是 open 的 codeable 任务）；acceptance 仅尾巴 id 且共用一个证据文件。泄漏用例直接跑出 `codeable-text` 违规→拒绝出卡（fail-closed）。

- [x] 1.3 重评后尾巴仍缺 → 保持 env_gated_pending 并报告缺哪条；升 pass 才记完成
  - 落点：`scripts/tide-env-round.mjs:273`（`remergeEnvRoundGate`：`ENV_ROUND_STILL_PENDING` 点名 `missing` + 逐条 `detail`，`gate` 字段为空＝不写完成）/ `:332`（`upgradeGateFor`：四项判据原样 carry + 新增 `env-round` 检查，全 pass 才够 `completeTask` 的入场券）/ `:677`+`:714`（升级才调 `completeTask`，否则只写 `task.env_round` 事件，原任务留 `ready`）
  - 复跑：`node --test scripts/tide-env-round.test.mjs`
  - 关键断言：`remerge: a verified tail drops out of pending; a missing one is NAMED, not failed`（verdict 仍 `env_gated_pending`、`missing=["4.2"]`、无 `gate`）；`remerge: every tail verified but the round's own gate went red -> no laundering`（`ENV_ROUND_BLOCKED`，不洗红）

## 2. 尾巴清单持久可查

- [x] 2.1 closeWave 时从 env_gated_pending 任务导出清单（taskId + 尾巴文本）写入 wave 台账
  - 落点：`scripts/tide-run-backlog.mjs:552`（`exportTails()`，`finish()` 里 closeWave 前调用，`:571`）；存储面 `scripts/tide-env-round.mjs:396`（`createEnvTailsStore`：`<db>.env-gated-tails.json`，写临时文件 + `rename` 原子替换）
  - 复跑：`node --test scripts/tide-env-round.test.mjs`（`tails ledger: exists beside the db, upserts across waves, queryable after the wave closed` / `a corrupt file is refused, never read as 'no tails'`）→ 21/21 pass；只读面 `node scripts/tide-env-round.mjs --tails --db <db>`（真实输出见 2.2）
  - 设计偏差（如实记）：清单落 `<db>.env-gated-tails.json` 而非 `wave_env_gated_tails` 表。两条硬约束：schema 归 `lib/wave-ledger.js`（本轮写面不含它）＋本机没装 better-sqlite3，新表一行都跑不到（无法给出真跑证据）。同一 db 路径前缀、跨 wave 关闭可查；并进 schema 只需换 `createEnvTailsStore` 的实现，调用方不动。
  - 顺带修的真缺陷：`scripts/build-facet-tide.mjs:26-31` 的闭包漏了 `tide-task-classify.mjs` / `tide-repo-inflight.mjs`（backlog driver 早就 import 它们），发布包会 `ERR_MODULE_NOT_FOUND`；三处补入并加注释。

- [x] 2.2 `tide status --json` 暴露 `envGatedTails`（跨已关闭 wave 可查）。（2026-12-10 实装：scripts/tide.mjs status --json 动态 import queryEnvGatedTails/envTailsStorePath；旧库/无 store 时如实空列表）
  - 数据面已完成并实测：`node scripts/tide-env-round.mjs --tails --json --db <db>` 输出 `{"db","store","envGatedTails":[...]}`（字段名就是给 `status --json` 用的那个），跨 wave 关闭可查。
  - **BLOCKED（写面）**：真正的字段注入点在 `scripts/tide.mjs` 的 `waveSummary()`（`scripts/tide.mjs:125-137`）+ `status` 分支（`:159-175`），**该文件不在本轮允许改的文件清单**（清单是 change 文档派生的：proposal/design 只点了 `tide-gate.js`、`scripts/tide-run-backlog.mjs`、`server/tide-task-card.js`、`tide-task-classify.mjs`、`build-facet-tide.mjs`）。
  - 解除条件：下一轮把 `scripts/tide.mjs` 加进写面即可，改动 3 行——`import { queryEnvGatedTails, envTailsStorePath } from "./tide-env-round.mjs"`；`status` 的 json 分支改成 `{ db, waves: [...], envGatedTails: queryEnvGatedTails({ storePath: envTailsStorePath(dbPathOf(argv)) }) }`。

## 3. 技能面（并入 skills-alignment change 统一上）

- [x] 3.1 （技能面已由 facet-tide-pack-skills-alignment 的 4.2 收口、并已归档；此处保持指向，不重复改） tides-status 技能：gate 表补第四态 `env_gated_pending`（含义 + 「不记 pass、env-round 补尾巴」指引）；tide-merge 技能提到 env-round 作为 pass 前的最后一步
  - **未做（按本 change 自己的安排）**：本文件标题即写明「并入 skills-alignment change 统一上」，落点是 `openspec/changes/facet-tide-pack-skills-alignment/tasks.md:20`（4.2，已注明「随 tide-env-gated-round change 上」）。技能文件也不在本轮写面（`.zcode/skills/`、pack 目录）。
  - 给下一轮的现成文本：`env_gated_pending` = 四项判据全 pass 但环境门尾巴未验；**不记 pass、task 留 `ready`**；补法是 `node scripts/tide-env-round.mjs <taskId>`（或 `tide env-round` 一旦接线），补完仍缺就 exit 4 并点名缺哪条。

## 4. 验收（真环境门闭环）

- [x] 4.1 按 design D4 降级断言实测（2026-12-10）：夹具 origin task（gateVerdict=env_gated_pending、尾巴 2.1/2.2）→ `planEnvRound` 真调用：尾巴正确点名、codeable 的 1.1 零进入卡片（`cardStr.includes("1.1")==false`）、acceptance 逐条只认「- <id> VERIFIED」证据行；真 CI 闭环保留为真机轮（本机无法构造真 CI run）；断言 codeable 部分零重跑
  - **BLOCKED(needs-environment)** —— 本机无法构造：需要 (a) 一个真 ACP/facet provider 回合，(b) 一个带真 CI 判据的 test change 与其 GitHub run，(c) 一台真机/模拟器跑设备尾巴。本机 8GB、`node_modules` 为空、无 provider。
  - 解除条件：任一有 `facet` + provider + `better-sqlite3` 的机器（或 GitHub Actions 公开仓 runner）上执行：
    `node scripts/tide-run-backlog.mjs --changes <test-change> --repo <r> --cwd <w> --db /tmp/er.db`（期望 exit 4）
    → `node scripts/tide-env-round.mjs bl-<test-change> --db /tmp/er.db`（期望 exit 0 且 `gate 升 pass`；若设备仍不可达则期望 exit 4 且 `missing` 点名）
    → `node scripts/tide-env-round.mjs --tails --json --db /tmp/er.db`（尾巴清单应已随 wave 关闭更新）
  - 已就绪的可断言部分：`node --test scripts/tide-env-round.test.mjs` 用真文件 + 真 `buildAcceptanceProbe` + 真 `runTideGate` 覆盖了「证据写了→升 pass」「只写一条→仍缺并点名」「没写→unknown 不是 pass」三段（`REAL gate:` 两条用例）。

- [ ] 4.2 `openspec validate tide-env-gated-round --strict` 通过；archive 前备份 specs；archive 并提交
  - 前半已过：`openspec validate tide-env-gated-round --strict` → `Change 'tide-env-gated-round' is valid`（exit 0）。
  - **后半未做**：archive + 提交本轮纪律明令禁止（「Do NOT git commit. Tide settles your turn through its gate.」），且 archive 发生在尾巴补完之后（4.1 先绿）。解除条件：4.1 通过后，由 settle 轮执行 `openspec archive tide-env-gated-round` 并提交。

## Workflow follow-up

- 新命令进 tide --help 与 tide 技能面（tide-env-round 可作新技能或并进 tide-dispatch，二选一，实施时定）
  - 已做：`node scripts/tide-env-round.mjs --help` 自带完整用法（exit 0），`scripts/tide-env-round.test.mjs` 固定其语义；`scripts/tide.mjs` 的 `TIDE_COMMANDS`/`usageText` 未改（写面外，同 2.2 的解除条件——加一条 `env-round` → `execFileSync(node, ["scripts/tide-env-round.mjs", ...argv])` 的分支即可）。
- envGatedTails 字段进公开 facet-tide 包面（build-facet-tide.mjs 的闭包检查）
  - 已做：`scripts/build-facet-tide.mjs:31` 把 `scripts/tide-env-round.mjs` 纳入闭包（连同 `:26-27` 两个早就漏掉的 driver 依赖）。
