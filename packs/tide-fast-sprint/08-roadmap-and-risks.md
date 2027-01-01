# 08 · 路线图与风险 / 假设台账（Roadmap & Risks）

> 槽位：⑧ 路线图（可选） ｜ 状态：draft v1 ｜ 更新：2026-12-27
> 读法：里程碑回答「先后顺序」；风险台账回答「哪些事可能让计划不成立、怎么验证」。

## 里程碑（已发生 + 候选）

| 里程碑 | 目标 | 状态 | 证据 |
|---|---|---|---|
| **M0 · v0 落地** | `facet sprint plan/run/status/show/list/integrate` 可用，单测 + 冒烟通过 | **已完成**（2026-12-27） | 3 个提交：`b6c14fce9d`（核心，1199 行）、`addf8b492b`（worktree 串行创建修复）、`a5364677a9`（status 暴露 sessionId + 文档）；`node --test test/facet-sprint.test.mjs` 4/4；`real-smoke` integrated |
| **M1 · 一轮真跑闭环** | 真实 18 包 sprint 至少完成一次 `sprint integrate`，且失败包都有可读原因 | 进行中 | `sprint-1798376623792` 已跑出首轮结果（18 包；快照 16 awaiting_integration / 2 failed）；已出现 `.gitignore` 致 commit failed（见 06 反例 R-01），下一步 integrate |
| **M2 · 闭环验收** | 每故事级完整验证接入（不再只有命令验收 + whitespace check）；集成证据可追溯到故事 | 待办 | `docs/tide/fast-sprint.md:42`（v0 边界明确暂缺） |
| **M3 · 可见面** | sprint 状态进 Tide 看板面板（当前只有 CLI JSON） | 待办 | `docs/tide/fast-sprint.md:44`（v0 dashboard 未接面板） |

## 下一步候选（按优先级）

| # | 事项 | 为什么现在做（依据） | 规模 |
|---|---|---|---|
| N1 | 修 `commitPacketWorktree`：`.facet-chat-session.json` 被 `.gitignore` 忽略导致 `git add` 报错 → packet `failed` | live 快照 2/18 failed，且 21:24 一度 18/18 全部同一个 `lastError`（06 反例 R-01） | 小（改 add 路径或 ignore 处理 + 单测） |
| N2 | 失败细分与重试指引：`failed` 里区分「提交失败（改动还在）」vs「会话失败」 | live 里出现过 `resultMarker: DONE` 但 `status: failed`，也出现 `BLOCKED` 但改动已写进 worktree | 小 |
| N3 | 每故事完整验证接入（把仓库既有测试 / 可见面证据接进验收） | v0 边界第 2 条 | 中 |
| N4 | 文件归属 / 冲突策略（不靠内核锁，但可预估冲突或按路径分组） | v0 边界第 1 条；18 包可能改到同一批文件 | 中 |
| N5 | sprint 面板接入 Tide 看板 | v0 边界第 4 条 | 中 |
| N6 | 额度续跑的真跑观测与指标（quotaContinues / interrupted 率） | A3 只有单测 | 小 |

## 风险 / 假设台账

| ID | 风险 / 假设 | 影响 | 当前证据（2026-12-27） | 验证 / 对策 |
|---|---|---|---|---|
| RK-01 | 并发 `git worktree add` 在 26k tracked files 的仓库抢 git 元数据锁 | 18 个包同时建树超时 | 已修：改为并发前**串行**建树（commit `addf8b492b`，`sprint-commands.mjs:441-450`） | 已回归；测试覆盖 |
| RK-02 | worktree 里生成的 `.facet-chat-session.json` 被 `.gitignore` 忽略，导致 commit 失败 | 包 `failed`，改动留在 worktree 未提交 | **真实发生**：抓取时刻 5/18 failed，`lastError` 均为 commit failed（06 反例 R-01） | 修 `commitPacketWorktree`（N1）；修复前先看 `lastError` 再决定重跑 |
| RK-03 | 18 路 ACP 会话并发对内存/磁盘/额度的压力 | 部分包 `interrupted` / 超时 / 机器变慢 | 18 包并发已在跑（本机 8GB）；终态未出 | 观察一轮 complete 的 `byStatus` 与耗时；必要时调 `capacity`（上限仍 18） |
| RK-04 | 18 个包改到相同文件 → 集成 `merge_conflict` | 集成阶段返工 | 目前只知选包按蓝图轮转，未按文件去重 | 看一轮 `integration.results[]` 的 `merge_conflict` 比例；高则做 N4 |
| RK-05 | `--verify-command` 覆盖不足，集成通过但故事没真做完 | 假绿 | v0 边界明说只有命令验收 + whitespace check | 操作者按故事写 verify 命令；N3 接入完整验证 |
| RK-06 | 额度提示后的同会话「继续」在真跑中不一定生效 | 包 `interrupted` | 单测覆盖（max=2，同 session resume）；真跑待观察 | 看 live `quotaContinues` / `interrupted`；监控日志 |
| RK-07 | `partially_integrated` 被误读为「失败」 | 误判 sprint 结果 | 状态机口径见 05 | 读 `stats.byStatus` + `integration.results[]`，按 07 通过判据解释 |
| RK-08 | 执行会话为过关改蓝图 / 归档 | 证据被污染 | prompt 明确禁止（`lib/facet-sprint.js:261`） | 复核 diff 时检查 `product-blueprints/*` 与 `openspec/changes/archive/*` 是否被动过 |

## 待拍板（需要用户/产品决定）

1. M1 这一轮 18 包 sprint 的处置：等跑完直接 integrate，还是先修 RK-02 的 commit 缺陷再重跑？——建议先修 N1，再 `run --only` 捡起 failed 的包（但要用集成前修好的代码，避免继续制造 failed）。
2. 每个 sprint 的 `--verify-command` 由谁定：操作者每个 sprint 手写，还是沉淀成仓库级约定（例如 `npm test` / 指定 test 文件）？
3. dashboard 面板（N5）是否值得排进下个里程碑，还是先把 M1/M2 做扎实。