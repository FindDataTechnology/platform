# Tide「change 事务化」设计稿 v0.1

> 状态：P0 已落地（`de6f325ec0` + `28f8dcce8d`）；P1–P4 均已入蓝图（tide.yaml v52，四个 change 骨架均已建）；战役路线见 §11 · 2026-12-23
> 基线数据窗口：2026-12-16 08:40 ~ 12-23 08:40 CST（7d，PG `tide` 实测）
> 背景：讨论「要不要拆掉 change」后的收敛结论：**change 保留为事务单元，拆掉它兼任的另三重角色**。

## 0. 一句话结论

- **保留 change = 事务**：语义原子（一批卡一起落、一起回滚）、共享设计与文件白名单、摊销评审/验证/CI/归档成本。
- **拆掉的不是 change 这个词，而是它现在兼任的：并行度容器、CI 判定对象、仓库文件状态**。
- 目标分工：**change = 事务（语义 + 原子落地）；卡 = 并行执行单元；槽 = 执行资源；落地 = 按批过合并队列**。
- 第一不变量：**main 永远可跑**。

## 1. 为什么改：四项基线（本轮实测）

| 指标 | 口径 | 7d 基线 | 现刻（12-23 08:30） |
|---|---|---|---|
| ① 批内并行度 | 同 change 非 merge 卡并发 claim 区间，时间加权 | 223 个活跃 change 平均并发 **1.00**；≥2 并行时间占比 **0.1%**；仅 3/223 个 change 出现过同批并行 | 18 槽 = 18 个不同 change，同 change 最大并行 1 |
| ② 落地等待占比 | (merge 卡 done − 最后一张非 merge 卡 done) / change cycle；剔除 <5min 瞬时收口后 n=143 | 中位 **1.3%**，加权 6.0%；尾部重：p90 **18.1h**，>1h 占 27%、>12h 占 13%、>24h 占 9% | 47 张 merge 卡未收口：等待合计 **454h**，p50 93min / p90 31.4h / max 34.8h |
| ③ CI 连带冻结 | 因 `gate_missing_ci_only` 进入 `skip_ci_pending` 的累计等待（事件流重建） | 已结束 53 卡 **358.3h** + 仍在等 7 卡 116.7h ≈ **475 slot·h**（占 18 槽×168h 的 15.7%） | main unit CI 自 12-22 20:25 起红（3 个 shard）；47 张 merge 卡未收口 |
| ④ rework 占比 | `pull-slots.log` mode=rework 的槽位时长占比（12-21 00:23 起 ≈56h，925 slot·h） | **79.2%**（7873 次 / 732.5h；pool 19.3%；steward 1.1%；first_dispatch 0.4%） | 18 槽：rework 14 / pool 3 / first_dispatch 1 |

辅助事实：
- 7d `task.forced_redo` 50 / `task.settled` 763 = 6.6%（卡级返工）；claim attempt>1 仅 1.0%。
- 异常样本 `tide-v2-task-lease-acp-workers`（289 claims，max 11 并发，105.9 change·h）已从①剔除。
- 现有 v2 快照口径（`cycle_p50`、`queue_wait_p50`、`exec_p50`、`gate_wait_p50`、`slot_util_pct`、`slot_hours_per_card` 等）保持不变；本稿新增的 4 项进同一张快照。

## 2. 四个单元（目标模型）

| 单元 | 是什么 | 不是什么 |
|---|---|---|
| **change（事务）** | 语义契约 + 整批原子落地 / 整批回滚的单位；有界（卡数/时长） | 不是并行度上限、不是 CI 判定对象、不是 git 目录存在性 |
| **卡（task）** | 并行执行单元：一次 claim、一份验收、一个 worktree | 不再兼任「change 的进度条」 |
| **槽（slot）** | 执行资源（18 并发） | 不再与 change 一对一绑定 |
| **落地队列（landing queue）** | 按批的原子合入 + 合并预览 CI | 不再是 steward 手工批量 merge + 等 main 快照 CI |

## 3. 不变量（Invariants）

- **I1 main 永远可跑**：任何时刻 main 快照通过必需 CI；不允许半成品批次落 main。
- **I2 一批一事务**：change 的全部卡与 review/verify 通过后一次性落 main；回滚以批为单位。
- **I3 批内并行不相交**：同 change 同时跑的卡，file whitelist 不相交（共享文件显式串行）。
- **I4 状态单一真源**：change 的存在/阶段/契约以 PG 为准；`openspec/changes/<id>/` 是渲染产物，不参与存在性判定。
- **I5 CI 判「变更×基线」**：一批的放行只由该批合并预览的 CI + 契约验证决定；main 红是独立事故（fix-forward），不冻结其它批。
- **I6 批有界**：change 有卡数/时长上限，超限自动拆批；rework 是卡的状态，不是批次 mode。

## 4. change 状态机（PG）

`draft → planned → executing → verifying → landing → landed → archived`（旁路 `cancelled`）

| 状态 | 进入条件 | 退出 |
|---|---|---|
| draft | 立案（planner / ci-reader / 人）：intent + acceptance + tasks | 任务物化 → planned |
| planned | 卡全部落 ledger（无需 main 上先有 commit） | 首张卡 claim → executing |
| executing | 批内可多卡并行；卡完成先合入 `drive/<change>` 集成分支 | 全部卡 done → verifying |
| verifying | review / verify 卡跑完；失败回 executing（rework 卡） | 全部通过 → landing |
| landing | 进合并队列：rebase 到 main 做合并预览 + 跑 CI/gates | 绿 → landed；红 → 退回 executing/blocked |
| landed | 原子 merge 到 main（带 changeId），可整批 revert | 自动 → archived |
| archived | living spec 增量更新（自动） | — |

卡状态沿用现有 `queued → offered → leased → running → ready → …done/blocked/cancelled`；**删除 merge 卡**，merge 变成 change 的 landing 阶段队列作业。

## 5. 调度规则（批内并行）

1. claim 粒度从 change 下沉到卡：slot 直接领卡；允许同一 change 占多个槽，上限 = 可并行卡数（默认 ≤4 或 min(4, 空槽)）。
2. 可并行判定：`needs` 依赖已满足 ∧ 与已 claim 卡 file whitelist 不相交 ∧ 批内 WIP 上限。
3. 优先级：沿用 change priority；同 change 内按 DAG 临界路径（或原 task 顺序）。
4. rework：blocked judgement → 生成 redo 卡（或卡置 redo 状态），优先于新卡；不再有 change 级 `mode=rework`（first_dispatch 特判并入 planner 物化）。
5. 卡 done 即小步合入 `drive/<change>`（自动 rebase on main）；不再「全卡 done 才第一次合」。

## 6. 集成与落地（批量为事务）

1. **集成分支**：`drive/<change>` 由 collector 自动维护——每张卡 done → rebase + merge 到分支 + 分支快检；冲突小步暴露。
2. **合并队列（bors / merge train 式）**：change 进 landing 后，队列把 `drive/<change>` rebase 到 main 做合并预览快照，跑该批 CI + 契约 gate；可一次投机测多批。
3. **原子落地**：绿 → 一个 merge/squash commit 落 main（带 changeId）；红 → 只退该 change，不冻结别的批；整批 revert 一条命令。
4. **main 红**：`tide-ci-reader` 只看 main 快照红并自动立 `fix-ci-*`（fix-forward），不再把红传播成 merge 卡 wait；合并队列可 pin 最近绿快照作判官基线。
5. **CI 判官**：从「main 快照」迁到「合并预览快照」，`ci-reader-state` 增加 per-preview 快照判定。

## 7. 状态归属（DB-first）

- PG 表：`changes(change_id, phase, blueprint_id, intent, acceptance, files_union, created_at, updated_at, landed_sha)`；`tasks` 仍由 `task_ledger` 承载（`change_id` 外键）。
- `openspec/changes/<id>/{proposal.md,tasks.md,tasks.yaml}` 由 change 行**渲染**（可随代码 commit，也可按需），存在性不依赖它 → 消除「未 commit 泵看不见」（fix-ci 今晨事故）、unbuildable、archive sweep、change dir missing。
- 立案（planner / ci-reader / 人）只写 PG → 下一拍即可调度；归档 = `phase→archived` + living spec 更新（自动）。
- `pull-plan.json` 改为从 PG 派生（或直接由调度器读 PG）；不再维护 change-level mode。

## 8. 度量口径（进 eval v2）

| id（建议） | 公式 | 方向 | 基线 |
|---|---|---|---|
| `intra_change_concurrency` | 时间加权：Σ 同 change 并发非 merge claim 时长 / 活跃 change 时间 | up | 1.00（剔除异常样本） |
| `intra_change_parallel_share` | ≥2 并发时间 / 活跃 change 时间 | up | 0.1% |
| `landing_wait_share_p50` | median((merge_done − last_card_done)/cycle) | down | 1.3%（加权 6.0%） |
| `landing_wait_p90_min` | 落地等待 p90 | down | 1086min（18.1h） |
| `merge_backlog_hours` | 当前未收口 merge 卡等待总和 | down | 454h（47 张） |
| `ci_collateral_wait_hours` | 窗口内 `skip_ci_pending` 累计等待（结束+进行中） | down | 475h / 7d |
| `rework_slot_share` | mode=rework 槽位时长 / 总槽位时长 | down | 79.2%（12-21 起 56h） |
| `rework_settled_ratio` | forced_redo / settled | down | 6.6% |

建议同时给 `task_claims` / claim 事件补 `mode` 字段（当前只能从 pull-slots.log 文本解析），并把 `landing_wait`、`ci_wait` 写入 `tide_eval_v2_snapshots.payload`。

## 9. 分阶段落地（每步可回退；不改「整批落地」语义）

- **P0 观测（1-2d）**：v2 快照加 4 项指标；`task.claimed` 事件记录 mode；建 lookback 基线。准出：看板可看这 4 条曲线。
- **P1 修 bug 恢复可信数据**：landing worktree `main` 被部署树占用（977 次前滚失败）；settle 后 regate 对 steward/merge 假收口。准出：交付能落地、merge done 可信。
- **P2 批内并行试点**：claim 下沉到卡（同 change 多槽，白名单不相交校验）+ `drive/<change>` 小步自动 rebase。灰度选 1-2 个小 change。准出：批内并行度 >1 且无同文件冲突。
- **P3 合并队列 + 合并预览 CI**：per-change rebase-preview 快照 + merge train；ci-reader 只报 main 红。准出：CI 连带冻结→0，落地等待 p90<1h。
- **P4 DB-first change**：`changes` 表 + openspec 渲染 + 立案免 commit；去掉 change-level mode。准出：fix-ci 类立案不需手动推 main。

## 10. 未决问题（拍板前要定）

1. 批内并行上限与文件冲突：白名单相交时串行，还是合并到同一卡？（当前倾向：串行 + 显式声明共享文件）
2. 合并预览 CI 的算力：平台 CI 全套 unit 8 shard ≈20min；merge train 如何复用/投机（一次测多批？）。
3. 批大小上限：几张卡 / 多小时算一批？超长 change 自动拆批的阈值与归并规则。
4. living spec 更新时点：landed 还是 archived？和现有 `story` 字段如何兼容？
5. wave 概念是否并入 change（同一类批次容器，建议一起收敛）？
6. 度量剔除规则：瞬时收口（<5min）、fixture change 的固定排除名单。

## 11. 战役路线：从 P0 到 P4 的蓝图落地（2026-12-23）

> P0 已落地：`de6f325ec0`（tide-policy/v1 + 4 项指标入快照 + `task.claimed` 记 `mode`/`policySha`）+ `28f8dcce8d`（plan-mode 兜底反推）；`/api/tide/eval` 已返回 `batch_metrics`；看板 `observability.html` 同日补上 4 项指标卡与走势。
> 落地方式：每一期 = `product-blueprints/tide.yaml` 一条 `us-tide-*` 故事（GWT 场景 + 阈值取实测值）+ 一个 `lane: deep` 的厚 change（proposal + tasks.yaml + acceptance.yaml + specs）；`node scripts/check-product-blueprint.mjs --strict` 与 `changes --strict` 通过后，泵的 `first_dispatch` 自动建卡，18 槽自然消化。

| 期 | 蓝图故事 | change | 场景 / 准出（对照 P0 实测基线） | 状态 |
|---|---|---|---|---|
| P1 | `us-tide-landing-truthful` | `tide-landing-truthful` | A1 部署树占着 main 时前滚仍成功、写 `task.delivery_landed`（现 992 条 `already used by worktree` 失败）；A2 `--merge` 卡交付不在 main 时不落 done、在 main 且 gate 全过才 done | **已入蓝图**（v51），change 已建，等 `first_dispatch` |
| P2 | `us-tide-intra-change-parallel` | `tide-intra-change-parallel` | A1 同 change 白名单不相交的卡并行占多槽 → `intra_change_concurrency > 1`（基线 1.00）、`intra_change_parallel_share > 0`（基线 0%）；A2 白名单相交串行（负例）；A3 卡 done 即小步 rebase 合入 `drive/<change>`。灰度 1–2 个小 change；默认取 `tide-policy`：`maxConcurrentCardsPerChange=3`、`conflictPolicy=serialize` | **已入蓝图**（v52），change 骨架已建，等 `first_dispatch` |
| P3 | `us-tide-merge-queue-preview-ci` | `tide-merge-queue-preview-ci` | A1 per-change rebase 预览快照 + 该批 CI，绿 → 原子落 main（带 changeId），红只退该批、不冻结别批；A2 ci-reader 只报 main 红（fix-forward）。准出：`ci_collateral_wait_hours → 0`（基线 358.1h 已结束 + 117.4h 在等）、`landing_wait_p90_min < 60`（基线 1725.4min）、`merge_backlog_hours → 0`（基线 462.9h / 47 张） | **已入蓝图**（v52），change 骨架已建，等 `first_dispatch` |
| P4 | `us-tide-change-db-first` | `tide-change-db-first` | A1 `changes` 表为单一真源、openspec 由行渲染、立案免 commit（下一拍即可调度）；A2 去掉 change-level mode，pull-plan 从 PG 派生 | **已入蓝图**（v52），change 骨架已建，等 `first_dispatch` |

建议拍板项：
- **顺序**：P1 → P2 → P3 → P4。P1 立刻插队（`first_dispatch` 排在 rework/pool 前）；P2–P4 排在存量之后或需要时插队（tide 蓝图 2026-12-23 09:00 读数：剩 37 卡、可推进 34、blocked 3、近 12h 完成 3 卡、ETA ≈5.7 天）。
- **未决问题**（§10 六条）：P2/P3 先按 `DEFAULT_POLICY` 起步——批上限 8 卡 / 48h、同 change 最多 3 卡并发、冲突串行、merge train 3 批、预览超时 30min——灰度数据出来再调。

> 2026-12-23 补记：主人已允许写蓝图，P2–P4 故事与 change 骨架均已入库（tide.yaml v52），三者并入泵的 `first_dispatch` 队列随 18 槽自然消化（P1 在跑）；未决参数先按 `DEFAULT_POLICY` 起步。