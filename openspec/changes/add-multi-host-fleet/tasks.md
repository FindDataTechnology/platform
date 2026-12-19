# 任务：add-multi-host-fleet

> 机读派发输入是 `tasks.yaml`；本文件是人读投影。
> **当前只挂了 1.1 一张卡**（单卡验证协议），1.2–1.7 待 1.1 落地后再加卡——本文件里它们的勾选不代表已交付。

## 1. P0 拆锁（单机内完成，不开新机器）

- [ ] 1.1 **PG 领取表**：新增 `pull_plan(plan_key PK, mode, change_id, priority, payload jsonb, at, expires_at)` 与 `pull_claim(plan_key PK, node_id, slot_id, claimed_at, heartbeat_at, lease_expires_at)`；建表走 `lib/wave-ledger.js` 既有迁移惯例，PG 侧复用 `lib/tide-sync-db.js`，SQLite 侧保留同构 DDL（本机无 PG 时也可跑）。**verify**: `node --test lib/wave-ledger.test.js` 32/32 绿；`lib/wave-ledger.js` 含两张表的 `CREATE TABLE IF NOT EXISTS`；`\d pull_claim` 列与提案一致。
- [ ] 1.2 **原子领取**：`tide-slot-worker.mjs` 的 `tryClaim` 从 `openSync(...,"wx")` 改为单条 `UPDATE … WHERE node_id IS NULL OR lease_expires_at < now() RETURNING plan_key`；`TIDE_PULL_CLAIMS_BACKEND=file` 保留旧路径可回退。**verify**: 同机起 40 个 worker 抢 40 条计划 10 分钟，同一 `plan_key` 的 lane 启动行 ≤ 1；`file` 模式下同一波产物与改造前逐字节一致。
- [ ] 1.3 **计划发布迁 PG**：`tide dispatch` 写 `pull_plan`，`~/.facet/dispatch/pull-plan.json` 降级为只读调试快照。**verify**: 删除 plan 文件后领取仍正常；表内行数与 `tide status` 的待派数一致。
- [ ] 1.4 **nodes 表与心跳**：`nodes(node_id PK, region, capability jsonb, mem_mb, lanes_target, lanes_live, version, heartbeat_at, status, last_error)`；槽位每 30 s 上报，90 s 无心跳标 `stale`。**verify**: 心跳延迟 < 45 s；`kill -9` 一个 worker 后 90 s 内该槽 `lanes_live` 归零。
- [ ] 1.5 **按能力过滤**：派发校验 `task_ledger.needs ⊆ nodes.capability`；本机节点不声明 `build`。**verify**: `needs:["build"]` 的卡 24 h 内零次落到本机。
- [ ] 1.6 **分支命名空间 + rebase 规则**：`drive/<slug>@<node_id>`；push 前 rebase 到 `base_sha` 之后最新 main，禁强推；`laneWorktreeFor` 先查 `git worktree list` 兼容旧名。**verify**: 两 node 跑同一 change 时第二条被 gate 拒且原因含 base 不一致；旧 worktree 仍被复用。
- [ ] 1.7 **本机降配**：`TIDE_SLOT_TARGET` / `TIDE_SESSION_MAX_LIVE` 18 → 12。**verify**: 连续 3 波产出不低于改造前；`vm_stat` free 页不低于改造前基线（今日 ~4,100 页 ≈ 65 MB）且不再向下漂移。

**P0 Gate**：1.1–1.7 全绿；单机行为零变化（3 波产物对齐）；"两个假 node_id 抢同一计划"无重复。

## 2. P1 第二节点上线（待 P0 Gate 通过后再立项加卡）

- [ ] 2.1 节点准入 runbook：`docs/multi-node-onboarding.md`（Tailscale、facet、clone、`TIDE_PG_*`、`TIDE_NODE_ID`/`TIDE_NODE_REGION`、`tide doctor`）
- [ ] 2.2 第二节点只跑 implement（`capability` 无 review/verify/build，`lanes_target=16`）
- [ ] 2.3 故障回收：断网 30 min 后被接管；恢复先 `git fetch` + 对齐分支，未提交改动落 `reports/orphan-<node>-<ts>.patch` 后丢弃
- [ ] 2.4 跨节点可观测：`tide events` / `tide show` 带 `node_id`

## 3. P2 审核扩容 + flotilla 转正

- [ ] 3.1 审核节点上线（≥32 GB，`capability: ["review","verify","browser"]`，`lanes_target=24`）
- [ ] 3.2 补 verify 缺口：done 比接近 implement 1:1（当前 111 : 519）
- [ ] 3.3 flotilla 灰度：`FLOTILLA_ENABLED=1` 一波 → 杀进程验 resume → 跨节点接管走它（前置：`flotilla-multi-device-session-layer` 的 5.2 / 6.4 / 9.3）
- [ ] 3.4 证据出本机：小文件进 `reports/` 随分支，大文件进对象存储，DB 只存指针

## 4. P3 多地域

- [ ] 4.1 第三节点异地，region 亲和调度
- [ ] 4.2 成本与吞吐看板（token / 每波耗时 / 返工率）
- [ ] 4.3 撤出 runbook：无孤儿 worktree、无超 1 h 的 `leased` 残留

## 注意

- 1.2 是全部后续的地基：没有全网唯一领取，2.x 一开就是重复执行。
- 1.4/1.5 的 `needs` 列已存在（`task_ledger` 结构），不要新建重复字段。
- 2.3 的"丢弃未提交改动"必须写死在卡里，否则节点恢复后会把旧 base 推回去。
- 本 change 不实现 flotilla 本体，只消费它。
