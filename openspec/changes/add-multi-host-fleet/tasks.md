# 任务：add-multi-host-fleet

> 机读派发输入是 `tasks.yaml`；本文件是人读投影。
> **2026-12-25 口径变更（用户裁决：多机协议属于 facet 层）**：原 1.1–1.6 由 Tide 自建 `pull_plan` / `pull_claim` / `nodes` 的方案作废——共享账本（PG）、节点身份/心跳、按租约领取与回收已由 facet 层 `facet-work-multi-node` 交付并归档（证据见 `openspec/changes/archive/2026-12-25-facet-work-multi-node/tasks.md`；runbook `docs/facet-work-nodes.md`）。Tide 只做消费方：卡 → facet work 卡声明、结算回写；Tide 账本只保留 verdict / merge。旧卡 `bl-add-multi-host-fleet--1.1/--2.1/--merge` 已取消（`tasks.yaml` 清空，待 1.3 / 1.6 立新卡）。

## 1. P0 拆锁（多机协议已归 facet 层；Tide 侧只剩消费方接线）

- [x] 1.1 **PG 领取表** → **已由 facet work PG 共享账本替代**（`packages/facet-kernel/src/work-store.js`：`work_tasks / work_leases / work_records / work_nodes` 四表 + 单语句租约 CAS + DB `now()` 时间裁决；facet 0.5.6）。Tide 不再自建 `pull_plan` / `pull_claim`。
- [x] 1.2 **原子领取** → **已由 facet work 每节点一拍 + 租约 CAS 替代**（`work.js`：`tickLeaseKey=node:<id>:<space>`，两节点并发只一方赢；`test/facet-work-engine.test.mjs` 并发用例；三台 WinServer 同秒并行 tick 只一台 `triggers:1` 实测）。
- [ ] 1.3 **Tide 卡声明进 facet work 账本**（新口径，待立卡）：`tide dispatch` 把可派卡声明为 facet work card（`facet work declare`，space `tide`，`requires.capabilities` 按节点能力填如 `["windows"]`），结算回写 Tide 账本（verdict / merge 仍归 Tide）。**verify**: 一张 implement 卡经 `facet work` 落到 WinServer 节点执行、结算回写 Tide 台账（原 2.3）。
- [x] 1.4 **nodes 表与心跳** → **已由 facet work `work_nodes` + `facet work nodes` 替代**（`facet work up --node <id> --capabilities windows` 周期心跳，3×tickTtl 无心跳标 `stale`；三台 WinServer 计划任务 `FacetWorkNode` 常驻）。
- [x] 1.5 **按能力过滤** → **已由 facet work 的 `requires.capabilities ⊆ node.capabilities` 能力闸替代**（`work.js` `nodeCanRun` 复用 `dispatch()`；`fleet-smoke-1` 实测能力匹配才领取）。
- [ ] 1.6 **分支命名空间 + rebase 规则**（保留在 Tide 领域，待立卡）：`drive/<slug>@<node_id>`；push 前 rebase 到 `base_sha` 之后最新 main，禁强推；`laneWorktreeFor` 先查 `git worktree list` 兼容旧名。**verify**: 两 node 跑同一 change 时第二条被 gate 拒且原因含 base 不一致；旧 worktree 仍被复用。
- [x] 1.7 **本机降配 18→12** → **作废**：用户 2026-12-24 裁决保持 18 并发（`TIDE_SLOT_TARGET/TIDE_LANE_TARGET/TIDE_SESSION_MAX_LIVE=18`），多机执行面走 facet 层后本条不再执行，待实跑后重估。

**P0 Gate**（重定）：1.3 与 1.6 完成 + facet 层多机能力已在三台 WinServer 真机跑通；`lib/wave-ledger.test.js` 34/34 不回归。

## 2. P1 Tide 消费方上线（待 1.3 / 1.6 立卡后）

- [x] 2.1 节点准入 runbook → 由 facet 层 `docs/facet-work-nodes.md` 承担（Tailscale/隧道、pnpm 安装布局、env、`facet work up` 常驻、harness 登录）。
- [ ] 2.2 节点只跑 implement（节点能力声明不含 review/verify/build）——facet work 侧已可用 `--capabilities` 表达；Tide 侧消费时按其过滤。
- [ ] 2.3 故障回收：断网 30 min 后被接管；恢复先 `git fetch` + 对齐分支，未提交改动落 `reports/orphan-<node>-<ts>.patch` 后丢弃。
- [ ] 2.4 跨节点可观测：`tide events` / `tide show` 带 `node_id`。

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

- 领取、节点、心跳、租约回收**不再在本 change 实现**——归 facet 层 `facet work`（`packages/facet-kernel/src/work*.js`、`facet/cli/work-commands.mjs`）；本 change 只在 Tide 侧消费。
- 本 change 不实现 flotilla 本体，只消费它。
- 领取代码不得按 pack 名 / tide 名分支（facet 层已有静态检查 `test/facet-work-engine.test.mjs` "no pack-name branch"）。