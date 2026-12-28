# 03 · 场景旅程（Scenario Journey）

> 槽位：③ 场景旅程 ｜ 状态：draft v1 ｜ 更新：2026-12-27
> 读法：每条 = 谁（角色）· 什么触发 · 走哪几步 · 每一步产出什么 · 哪一步可能出什么异常。

## 角色速记

- **操作者**：在 Tide 仓库里发起 sprint、看状态、跑集成、人工复核 integration 分支的人。
- **执行会话**：`facet chat --harness doubao-acp` 起的一个持久会话，负责一个工作包（pkt-NNN）。
- **集成工作树**：`sprint integrate` 用的独立 worktree（`workbenches/integration`），串行合并各包分支。

---

## S1 · 操作者跑一轮 Fast Sprint（主场景）

| 步 | 动作（命令） | 谁 | 产出 / 可观测结果 | 异常分支 |
|---|---|---|---|---|
| 1 | `facet sprint plan --repo . --limit 18 --capacity 18` | 操作者 | 终端 JSON：`sprintId`、`stats.total`、`scan`（blueprintsScanned / storyGaps…）、`packets[]`（`pkt-001`…，`status: queued`）；落盘 `~/.facet/sprint/<sprintId>.json` | 没有缺口 → `status: empty`；参数不合法 → `SPRINT_PLAN_ARGS_INVALID` / `USAGE`（exit 2） |
| 2 | `facet sprint run --id <sprintId> --harness doubao-acp --capacity 18` | 操作者发起；执行会话干活 | 先**串行**建好所有 worktree（`workbenches/pkt-NNN`，基于 `baseSha`）；再起最多 18 个 worker 并发；每包走完会话 → 自动 `git add -A` + commit → 切出分支 `sprint/<sprintId>/pkt-NNN` | 建 worktree 失败 → 该包 `failed`；全部失败 → `sprint.status = failed` |
| 3 | （并发中）`facet sprint status --id <sprintId>` / `show` | 操作者 | 每包：`status`、`branch`、`sessionId`、`commitSha`、`changedFiles`、`lastError`；`stats.byStatus` 汇总 | 包可能落在 `blocked` / `no_changes` / `interrupted` / `failed`（见 S2/S3） |
| 4 | `facet sprint integrate --id <sprintId> --verify-command 'node --test test/<x>.test.mjs'` | 操作者 | 逐包 `git merge --no-ff --no-edit` 进 `workbenches/integration`；过 `git diff --check` + verify 命令 → `integrated`；返回 `branch`、`head`、`integrated` 数、`results[]` | 冲突 → `merge_conflict`；verify/空白检查失败 → reset 回合并前、`verify_failed`（见 S4） |
| 5 | 人工复核 `sprint/<sprintId>/integration` 分支 | 操作者 / 复核者 | 复核通过后人工合入主分支（**不在 sprint 工具内**） | 不通过 → 挑出问题包，重跑或改写 |

**一句话验收**：记录里 `status: integrated` 或 `partially_integrated`，`integration.head` 有值，`packets[].status` 全部为 `integrated`（或可解释的非成功态）。

## S2 · 一个工作包被阻塞（BLOCKED）

- **触发**：执行会话发现缺环境 / 缺凭据 / 依赖不满足，无法完成。
- **会话行为**：在输出末尾单独写一行 `SPRINT_RESULT: BLOCKED`，附原因（prompt 里已约定）。
- **落点**：`parseSprintResult` 识别 `BLOCKED` → 若 worktree 有改动仍会 commit，但包状态 = `blocked`；`summary` 保留会话最后 600 字；`lastError` 可读。
- **操作者动作**：看 `sprint show --id <id>` 的该包 `summary` / `lastError`；补环境后 `facet sprint run --id <id> --only pkt-003`（`--only` 允许重试 `blocked` 等状态）。

## S3 · 额度中断 → 同会话续跑

- **触发**：一个 ACP turn 返回额度提示（`quotaNoticeInText` / `quotaNoticeOf` 识别）。
- **自动动作**：`runSessionWithQuotaContinue` 在**同一个 session** 发「继续」，最多 `quotaContinueConfig().max` 次（间隔 `delayMs`）。
- **恢复**：继续后正常结束 → 按正常路径 commit / 判定；`quotaContinues` 记次数。
- **耗尽**：达到上限仍有额度提示 → 包状态 = `interrupted`，`lastError = "quota still exhausted after N continue(s): …"`。
- **重跑**：`facet sprint run --id <id>` 默认只会捡 `queued` 和 `interrupted` 的包再跑。

## S4 · 集成失败：冲突或验收不过

| 失败点 | 工具行为 | 包状态 | 下一步 |
|---|---|---|---|
| `git merge --no-ff` 失败 | `git merge --abort`，保留 `lastError`（stderr 尾部 800 字） | `merge_conflict` | 人看冲突；后续 `integrate` 会再次尝试（这是 integrate 的目标状态之一） |
| `git diff --check` 失败 | `git reset --hard <合并前 HEAD>` | `verify_failed` | 修空白问题后重试 |
| verify 命令非 0 退出 / 超时 | 同上 reset | `verify_failed`（`lastError` 带命令输出尾部 800 字） | 修代码或修 verify 命令，再 `integrate` |

> 注意：失败回滚只回滚**该包这一次的合并**，已经 `integrated` 的包不受影响。

## S5 · 续跑与重试矩阵（操作者常问）

| 包状态 | 默认 `run` 会不会再跑 | `run --only <id>` 会不会再跑 | `integrate` 会不会处理 |
|---|---|---|---|
| `queued` | 会 | 会（仅当还在重试集内） | 不会 |
| `interrupted` | 会 | 会 | 不会 |
| `blocked` / `no_changes` / `failed` | 不会 | 会（`--only` 放开到重试集） | 不会 |
| `awaiting_integration` | 不会 | 不会 | **会** |
| `merge_conflict` / `verify_failed` | 不会 | 不会 | **会**（重试合并/验收） |
| `integrated` | 不会 | 不会 | 跳过（already merged） |

> 依据：`facet/cli/sprint-commands.mjs` 的 `runRun` 与 `runIntegrate` 过滤条件。

## 来源

- `docs/tide/fast-sprint.md`（命令与 v0 边界）
- `facet/cli/sprint-commands.mjs`（run / status / integrate 的实现）
- `lib/facet-sprint.js::runSessionWithQuotaContinue`、`parseSprintResult`