# 01 · 项目一页纸（Project Canvas）

> 槽位：① 项目一页纸 ｜ 状态：draft v1 ｜ 更新：2026-12-27
> 一句话：这是「Tide Fast Sprint（facet-sprint/1）」这个软件项目的整体规划摘要——为什么做、给谁、做成什么样算成功、不做什么。

## 基本信息

| 项 | 值 |
|---|---|
| 项目名 | Tide Fast Sprint（schema：`facet-sprint/1`） |
| 所在产品 | Tide（`product-blueprints/tide.yaml`，v58） |
| 领域 | 软件研发 / 开发者工具 |
| 形态 | Tide 仓库内一条新 CLI 子命令 + 新库 + 测试（`facet sprint <plan\|run\|status\|show\|list\|integrate>`） |
| 当前状态 | v0 已落地：3 个提交（`b6c14fce9d` / `addf8b492b` / `a5364677a9`，2026-12-27），单测 4/4 通过，已有真实 sprint 跑出首轮结果（`sprint-1798376623792`，18 包；快照 2026-12-27 21:25 CST：16 awaiting_integration / 2 failed） |
| 唯一真源 | 代码 + `docs/tide/fast-sprint.md`；本页只做摘要，细节引用它们 |

## 一句话定位

给项目一个「快速迭代模式」：从**实时缺口**拆出工作包，每个工作包一个独立 git worktree + 一个持久 `doubao-acp` 会话，最多 18 路并发；所有产出先落到各自分支，再通过一个串行集成工作树验收合并。

> 来源：`docs/tide/fast-sprint.md:3`（2026-12-27 新增）。

## 为什么做（Why）

- Tide 的常规链路是 蓝图 → 故事 → change → 卡；当蓝图上积累了大量 `ready` 缺口（实测 55 份蓝图、224 条 story gap）时，缺一个「不依赖历史台账、直接从实时缺口开工」的并行迭代模式。
- 现有任务台账（`changes` / `task_ledger`）是历史视角；Fast Sprint 只认实时扫描（`scanRepoGaps`），跳过历史记录。
- 需要一个「并行干、串行收」的安全结构：隔离 worktree 避免互相踩，集成阶段逐个验证，失败只回滚该包。

## 给谁做（Who）

| 角色 | 他要什么 | 依据 |
|---|---|---|
| 操作者 / 产品拥有者（`r-operator`） | 一条命令把当前 ready 缺口开成一轮 sprint，随时看到每包状态，最后拿到一个已验收的 integration 分支 | `product-blueprints/tide.yaml` 角色 r-operator；`docs/tide/fast-sprint.md` |
| 执行会话（doubao-acp） | 拿到一个工作包就知道目标、来源证据、验收场景（Given/When/Then）与工作约束 | `buildPacketPrompt()`（`lib/facet-sprint.js:237`） |
| 集成/复核者 | 每包的分支、commit、改动文件、失败原因（`lastError`）可读，合并可重放 | `sprint integrate` 返回值与 `sprint show` |

## 做成什么样算成功（Outcomes）

| # | 结果 | 可观测判据（怎么算做到） |
|---|---|---|
| O1 | 一条命令把实时缺口开成 sprint | `facet sprint plan --repo . --limit 18 --capacity 18` 写出 `~/.facet/sprint/<sprintId>.json`（`schema: facet-sprint/1`），`stats.total` = 选中的包数 |
| O2 | 每包独立 worktree + 持久 ACP 会话，最多 18 路并发 | `facet sprint run --id <id> --harness doubao-acp --capacity 18` 后，每包有 `worktree`、`branch`、`sessionId`、`commitSha`（有改动时） |
| O3 | 状态随时可读 | `facet sprint status --id <id>` / `show` 返回每包 `status`、`branch`、`sessionId`、`changedFiles`、`lastError` |
| O4 | 串行集成 + 验收，失败只回滚该包 | `facet sprint integrate --id <id> --verify-command '<cmd>'` 通过则 `integrated`；merge 冲突 → `merge_conflict`；verify/空白检查失败 → reset 到合并前、标 `verify_failed` |
| O5 | 不依赖历史台账 | `plan` 走 `lib/goal-loop-scanner.js::scanRepoGaps`，不读 Tide PG 的 `changes` / `task_ledger` |
| O6 | 可回归验证 | `node --test test/facet-sprint.test.mjs` 4 条全过（含 plan→run 2 包→integrate 端到端） |

## 明确不做什么（Out of scope，v0 边界）

- **不直接合并主分支**：产物停在 `sprint/<sprintId>/integration` 分支 + 集成 worktree，人工复核后再合入。
- **不做文件归属的内核锁**：v0 靠「按蓝图轮转选包 + worktree 隔离」降低冲突，真实冲突在 `integrate` 时显式暴露为 `merge_conflict`，不静默覆盖。
- **不做看板面板**：只通过 `facet sprint status/show` 的 CLI JSON 可见。
- **不读历史台账**：`changes` / `task_ledger` 不是输入；实时扫描是唯一来源。
- **不做每故事级完整验证**：v0 的验收只有「集成后可选 verify 命令 + `git diff --check`」，每个故事自己的完整证据仍需按仓库既有测试补齐。
- **不允许执行会话改蓝图或归档来「把故事标成 verified」**：`buildPacketPrompt` 明确禁止。

## 关键数字与约束

- 并发 `capacity`：1–18，默认 18；`limit`：1–200，默认等于 `capacity`。
- `run` 默认单会话超时：1,800,000 ms（30 分钟）；`integrate` verify 命令超时：600,000 ms（10 分钟）。
- sprint 记录路径：`~/.facet/sprint/<sprintId>.json`（可用 `--dir` 或 `FACET_SPRINT_DIR` 改）。
- 工作树：`<store>/<sprintId>/workbenches/pkt-NNN` 与 `.../workbenches/integration`。
- 分支：`sprint/<sprintId>/pkt-NNN`；集成分支 `sprint/<sprintId>/integration`。
- 最近实跑：`sprint-1798376623792` 扫 55 份蓝图 / 9 个 active change / 224 条 story gap → 18 包（快照 2026-12-27 21:25 CST：16 awaiting_integration / 2 failed；failed 均为 commit 撞 `.gitignore`，见 06 反例 R-01；状态在分钟级变化，引用时以记录为准）。
- 冒烟实跑：`real-smoke`（1 包，`integrated`，verify `node --test greet.test.mjs`）。

## 关键假设（待验证）

| # | 假设 | 验证方式 | 当前证据 |
|---|---|---|---|
| A1 | 18 路并发执行在本机可行 | 观察 `sprint-1798376623792` 的完成/失败分布与内存占用 | 18 包全部跑完会话并收尾（15 DONE / 2 BLOCKED / 1 无标记），快照 16 awaiting_integration / 2 failed（failed 因 commit 路径撞 .gitignore，见 06 反例 R-01）；下一步看 integrate |
| A2 | `doubao-acp` 会话能在 git worktree 内正常执行并续跑 | 真实 sprint 跑完，检查 `sessionId` 与 commit | 端到端测试用 mock turn 覆盖；真跑 18 个包全部拿到 sessionId（15 DONE / 2 BLOCKED） |
| A3 | 额度提示后同会话发「继续」可恢复 | `runSessionWithQuotaContinue` 单测 + 真跑日志 | 单测覆盖（max=2）；真跑待观察 |
| A4 | `--verify-command` 足以代表「这个 sprint 算验收通过」 | 每个 sprint 由操作者给命令并复核 integration 分支 | 冒烟用 `node --test greet.test.mjs`；正式使用仍需约定 |

## 来源（可复核）

- `docs/tide/fast-sprint.md`（全文 51 行）
- `lib/facet-sprint.js`（336 行）：schema、选包、plan、prompt、结果解析、额度续跑
- `facet/cli/sprint-commands.mjs`（622 行）：plan / run / status / show / list / integrate
- `test/facet-sprint.test.mjs`（184 行，4 条测试）
- `facet/cli/facet.js:1251-1285`：`sprint` 命令注册
- git：`b6c14fce9d`、`addf8b492b`、`a5364677a9`
- 真实记录：`~/.facet/sprint/sprint-1798376623792.json`、`/tmp/facet-sprint-real-store/real-smoke.json`