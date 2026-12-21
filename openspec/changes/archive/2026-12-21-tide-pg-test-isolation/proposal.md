---
story: none
story_exempt_reason: "纯工具/测试基建：机制面：测试在带 TIDE_PG_* 的环境里打到真实 tide 台账（DROP COLUMN 事故 + 泄漏行复发）；测试隔离与破坏性 DDL 护栏（用户 goal：反过来优化 tide）"
---

# Proposal: tide-pg-test-isolation — 测试显式给 sqlite 台账路径时绝不连生产 PG；破坏性 DDL 护栏；测试子进程清 PG 环境

## Why（2026-12-19 22:03 事故 + 22:57 复发，巡检 #16/#17 实测）

- **22:03–22:48（巡检 #16 的 P0 事故）**：带 `TIDE_PG_*` 的 shell 里跑
  `node --test server/tide-task-plan.test.js`，其 `2.1 an OLD ledger row…` 用例（L448–456）执行
  `ALTER TABLE task_ledger DROP COLUMN kind/needs` 并 INSERT `legacy-1`——全部落到真实 `tide` 库。
  22:03:26 起 PG 日志首报 `column "kind" of relation "task_ledger" does not exist`；
  `/tmp/pull-slots.log` 787 次 `tide-run-backlog: Error`（createTask 全失败）；drive 每拍堆栈；
  `bl-sqlite-to-postgres-migration--1.3`、`bl-tide-acp-rate-limit-backoff--1.1` 两张卡从台账消失；
  另有 `bl-bad-exempt--1.1`、`bl-demo--1.1/1.2` 3 行测试脏数据。靠人工 `pg_dump` 备份 + ALTER 回填 +
  删脏行才止血。
- **22:57:39（同一根因的第二次泄漏）**：`scripts/test-story-exemption-refusal.mjs` 在带
  `TIDE_PG_*` 的环境里运行（fixture repo `story-exempt-gate-WkITIV`，`runCli` 明明传了
  `--db <repo>/ledger.db`），仍往真实 `tide` 库写入 `task.created`：`bl-bad-exempt--1.1`
  （wave `sentinel-wave`，repo=`/var/folders/rp/2v4sddsn10vg4z9sljcz87sh0000gn/T/story-exempt-gate-WkITIV`，
  `/var/folders/...` 的临时 repo）；随后 23:01:08 `task.orphan_reclaimed`（via tide inspect）、
  23:24:25 `task.merge_admission` 持续产生噪音；#16 在 22:48 刚清到 `orphaned 0`，23:39 `tide reconcile`
  又报 `orphaned: 1`（`bl-bad-exempt--1.1`，evidence: `SELECT task_id, wave_id, status, repo FROM task_ledger
  WHERE task_id='bl-bad-exempt--1.1'`）。
- **机理**：`lib/wave-ledger.js::configureWaveLedgerDb(file)`（L71–82）在 `pgUrl()` 为真时
  **忽略**显式 sqlite 路径（`if (pgUrl()) { waveDbFile = null; return; }`）；而 `pgUrl()`
  （`lib/tide-pg-url.js`）读的是进程环境 `TIDE_PG_HOST/TIDE_PG_DATABASE`——launchd plist 自 12-19
  PG 切默认后把 `TIDE_PG_*` 注入到每条 lane，所有测试与 `spawn` 出来的 CLI 子进程都继承它；
  于是 `--db <tmp>/ledger.db`、`configureWaveLedgerDb(tmpFile)`、`freshDb()` 全都拦不住 PG 分支。
  同类"会打到 PG"的测试不止这两个文件：凡是 `spawn` tide CLI / 调 `createTask` 的测试都危险。
- **已查**：无现存 change 覆盖测试隔离（`sqlite-to-postgres-migration` 只做默认切 PG，不涉及测试
  子进程环境）；#16 记录里已列为「待立项（随后补）」，本轮复发后补立项。

## What Changes

1. **显式 sqlite 路径压过 PG env**：调用方显式给出的、**非生产默认台账文件**的 sqlite 路径
   （`tide.mjs --db <file>` 显式传参、`configureWaveLedgerDb(<tmp>.db, { explicit: true })`）MUST
   让该进程走 SQLite 后端，不连 PG；**生产默认路径**（未显式传 `--db`，或传的恰是默认台账文件
   `~/.facet/tide.db` / `$PLATFORM_DATA_DIR/.../tide.db`）且 `TIDE_PG_*` 存在时仍走 PG（线上行为
   不回归）。另加 `TIDE_LEDGER_BACKEND=sqlite` 强制开关：置上后 `pgUrl()`/`isPgBackend()` 一律当
   无 PG（测试引导与本地演练用）。
2. **破坏性 DDL 护栏**：`lib/pg-sync.js` 执行 SQL 前过一道纯函数守卫（导出具名函数，便于单测）：
   语句匹配 `DROP COLUMN` / `DROP TABLE` / `TRUNCATE` 时，若目标库名不以 `_test` 结尾且
   `TIDE_PG_ALLOW_DESTRUCTIVE` 未置 `1` → MUST 抛错并拒绝执行；`_test` 库或显式放行 env 才放行。
   护栏只拦 DDL，不影响常规 SELECT/INSERT/UPDATE/migrate（`ADD COLUMN IF NOT EXISTS` 不拦）。
3. **测试侧清理**：新增共享 helper（如 `lib/test-ledger-env.js`）导出「子进程 env 去掉
   `TIDE_PG_*` / `PG_*` / `*_DATABASE_URL`」与「临时 sqlite 夹具」；`scripts/test-story-exemption-refusal.mjs`
   的 `runCli` 与 `server/tide-task-plan.test.js` 的 `freshDb()` 一律用它，不再继承外层 PG 环境。
4. **回归测试**：新增 `scripts/test-pg-test-isolation.mjs`（毒化 PG env 指向不可达库
   `TIDE_PG_HOST=127.0.0.1 TIDE_PG_PORT=1 TIDE_PG_DATABASE=tide`，不写任何真实库）：
   - A1：毒化 env 下 `node --test server/tide-task-plan.test.js` 与
     `node --test scripts/test-story-exemption-refusal.mjs` 全绿（证明没连 PG、走临时 sqlite）；
     突变自证：把 `configureWaveLedgerDb` 还原成旧行为（PG 优先）→ 两条测试在毒化 env 下连接失败变红。
   - A2：毒化 env 下 `node scripts/tide.mjs --db <tmp>/x.db list --all --json`（或等价只读子命令）
     成功且临时 sqlite 文件落表；不带 `--db` 时 `pgUrl()` 仍返回 PG URL（线上分支不变）。
   - A3：DDL 守卫纯函数：`tide` 库 + `ALTER TABLE task_ledger DROP COLUMN kind` 且未设放行 env →
     抛错（不执行）；库名 `tide_test` 或 `TIDE_PG_ALLOW_DESTRUCTIVE=1` → 放行；
     `ALTER TABLE task_ledger ADD COLUMN IF NOT EXISTS foo text` 恒放行。

## 判据（能红能绿）

- 见上 A1–A3；每条都写进 `scripts/test-pg-test-isolation.mjs` 的 `node --test` 断言。
- 突变自证：A1 依赖「显式路径压过 PG env」这一条，删掉该条 → 毒化 env 下测试抛连接错、A1 红；
  A3 删掉守卫 → `DROP COLUMN` 不再抛错、A3 红。

## Out of scope

- 不清理生产台账里 22:57 泄漏的 `bl-bad-exempt--1.1` / `sentinel-wave` 行（由巡检/`tide reconcile`
  的既有口径处置，不由本 change 的代码动生产数据）；
- 不改 PG 生产默认切换逻辑本身（`sqlite-to-postgres-migration` 的范围）；
- 不要求所有历史测试一次性迁移到新 helper（只要求本 change 点名两文件 + 新增测试自身）。