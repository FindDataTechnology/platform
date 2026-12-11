# Tasks

## 1. 分类纯函数

- [x] 1.1 分类纯函数 `classifyTask(task, {roots, now})` + 批量 `classifyReadyTasks`（落在新脚本 `scripts/tide-reconcile.mjs`，非 tide.mjs）：对每条 ready 任务按优先级判 archived / active / elsewhere / superseded / orphaned（口径见 design D3） — **verify**: 五类各一条夹具单测通过；archived 夹具的 repo 指向存在的 worktree，证明归档优先于 worktree 存在性
- [x] 1.1b **跨根同名优先级**：本仓 active 命中时 MUST 判 active（即使外根存在同名旧归档；实测案例 harness-skill-router 在 paas-tide active、paas-deferred-mcp 有 12-05 旧归档） — **verify**: 夹具（本仓 active + 外根 12-05 归档）断言分类为 active、archived=0；b5 报告 v2 回放 36 条得 17/16/3/0/0（harness-skill-router 计入 active）；本机台账该任务已 done（b5 一次性脚本已回写）
- [x] 1.2 维护根解析 `resolveOpenspecRoots()`：读 `fd-infra-deploy/tools/maintenance-roots.txt` 的 root/satellite 行拼 openspec 根；不可读 → 降级「本仓 + ~/finddata」并返回 `degraded: true` — **verify**: 正常清单与缺失清单两种夹具通过；降级标志正确
- [x] 1.3 archive 目录名解析（`YYYY-MM-DD-<change>`）；不可解析的单列 `superseded` 且 reason 注明 — **verify**: 坏目录名夹具进 superseded 分类，reason 含「unparseable」

## 2. reconcile 命令

- [x] 2.1 `tide reconcile [--apply] [--json]` 接入 `scripts/tide.mjs` 子命令骨架（含 help 文本、`--db` 支持）；脚本亦可独立 `node scripts/tide-reconcile.mjs` 执行 — **verify**: `node scripts/tide.mjs reconcile` 输出五类计数 + 明细；`--json` stdout 为合法 JSON（jq 可解析）
- [x] 2.2 `--apply` 写路径：archived 类任务 → `done` + `task.reconciled {reason:"change_archived", archivePath, checkedAt}`；幂等（二次运行 0 changed） — **verify**: 单测断言状态转移、事件形状、幂等（ledger mock）
- [x] 2.3 默认报告态零写入 — **verify**: 真库 `--json` 前后 task_ledger+task_events 快照 SHA256 一致（ff7076c8…）
- [x] 2.4 superseded / orphaned 在任何模式下都不自动转态 — **verify**: 夹具 `--apply` 后两类任务状态保持 ready

## 3. 可观测面接入

- [ ] 3.1 `tide status --json` 的 `queueHealth` 新增 `orphanedReady`（loop report 计算写入） — **verify**: 有 1 条 orphaned 时该键为 1；既有九键语义不变（现有 queueHealth 测试全绿）
- [ ] 3.2 conductor loop 每轮末尾跑 report-only reconcile，分类计数写进 queueHealth；`--apply` 永不自动 — **verify**: loop 一轮后台账零变更，输出含计数

## 4. 现状快照与真实验收

- [ ] 4.1 跑一次报告态 `tide reconcile`，把 36 条 ready 的分类拍成快照落 `notes/reconcile-2026-12-11.md` — **verify**: notes 文件含五类计数（预期 archived≈17 / active≈16 / elsewhere≈3 / superseded+orphaned=0）与逐条明细
- [ ] 4.2 人工审阅后 `--apply` — **verify**: ready 36 → 19；done 增加 17；`task_events` 出现 17 条 `task.reconciled`
- [ ] 4.3 幂等验证：紧接着再跑 `--apply` — **verify**: 输出 0 changed，状态与事件数不变
- [ ] 4.4 `tide reconcile` 之后再 `tide status` — **verify**: ready 计数与真实在途任务数一致；报告可复跑

## 5. 契约与归档

- [x] 5.1 `openspec validate tide-ledger-reconcile --strict` — **verify**: 退出码 0（"Change 'tide-ledger-reconcile' is valid"）
- [x] 5.2 更新 `tide` help 的命令面（reconcile 条目） — **verify**: `tide help` 列出 reconcile 及 report/apply 两态说明；README 未改（本次规则限定文件集）
- [ ] 5.3 归档本 change 并把 specs 同步进主 specs — **verify**: 归档/同步留待单独会话（本次规则限定文件集，不改 openspec/specs/）

## 本次未做（规则限定：只改新脚本 / tide.mjs 子命令 / 新测试 / tasks.md）

- 3.1/3.2 `queueHealth.orphanedReady` 与 conductor loop report 钩子：需改 `queueHealthView()` / `scripts/tide-run-backlog.mjs`，超出本次文件范围
- 4.1 快照 notes 文件：需新建 `notes/`，超出本次文件范围（报告态实测数据见下方说明，可直接落 notes）
- 4.2/4.3/4.4 真跑 `--apply` 幂等链：规则明示不对共享台账真跑 `--apply`；b5 一次性脚本已把 17 条回写为 done（`task.reconciled`），本机台账 ready=20 / done=17（与 b5 快照时点不同，见下）
- 真跑对照：b5 v2 报告（36 条 ready）回放得 archived=17 / active=16 / elsewhere=3 / superseded=0 / orphaned=0；任务书给的 18/15/3/0/0 应是校验前口径（harness-skill-router 一度误记 archived，跨根防御后归 active 才得 17/16）。当前共享台账已是回写后时点：ready=20，report 得 archived=0 / active=17 / elsewhere=3 / 其余=0。

## Workflow follow-up

- 4.1 的快照是 finddata-40 明确要求的「先跑一轮把现状拍出来」；拍完先给它看再 4.2。
- elsewhere 的 3 条（tide-v2-task-lease-acp-workers / pack-memory-scope-runtime / recruitment-local-executor）处置由人工决定，本 change 只列不转。
