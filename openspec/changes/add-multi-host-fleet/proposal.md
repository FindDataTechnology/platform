---
story: none
story_exempt_reason: "纯工具/测试基建：execution-plane 横向扩容（nodes 表 + PG 领取），把节点变成账本一等实体；tide.yaml 现有故事无「多机」条目（lane-any-repo 是任何仓不是任何机器），新增须主人先批蓝图修订"
---

# Proposal: add-multi-host-fleet

## Why

潮汐现在只能在一台机器上跑：领取计划写在 `~/.facet/dispatch/pull-plan.json`，原子领取靠 `pull-claims/` 目录的 `O_EXCL`（`scripts/tide-slot-worker.mjs:37,38,82`），lane 是本机 worktree、分支固定 `drive/<slug>`。本机 8 GB 跑 18 槽已到顶（free 页 ~65 MB），而实际吞吐被三段比例封顶——implement 519 / review 392 / verify 111 done，当前 review queued 112、implement 80、verify 45。需求侧的排队已经证明单机不够，但直接加第二台机器会先撞上"两台各自以为只有自己"的重复执行。

本 change 只做一件事：**把"节点"变成账本里的一等实体**，让执行面可以横向加机器，而决策面（波次、门禁、合并）保持单点。

## What Changes

- **新增 `pull_plan` / `pull_claim` 两张表**：领取从本机文件系统原子搬进 PG，`UPDATE … WHERE lease_expires_at < now()` 单语句裁决，崩溃回收用 DB 时钟。`pull-plan.json` 保留为只读调试面。
- **新增 `nodes` 表 + 心跳**：`node_id / region / capability / mem_mb / lanes_target / lanes_live / heartbeat_at / status`；调度按 `task_ledger.needs ⊆ nodes.capability` 过滤（`needs` 与 `lease_*` 列已存在，不需要改表）。
- **改 `task_ledger.lease_owner` 语义**：从 harness 名（`backlog-doubao`）改为 `node_id/slot_id`，harness 单独落到 `evidence_ref`；历史行不迁移，只在新行生效。
- **分支命名空间**：`drive/<slug>@<node_id>`；push 前必须 rebase 到 `base_sha` 之后的最新 main，禁止强推；合并仍只由主理人回合（`bl-<change>--merge` 占位卡）执行。
- **槽位角色亲和**：`implement` 可分布；`review` / `verify` 固定审核节点。本机 `TIDE_SLOT_TARGET` 由 18 降为 12。
- **flotilla 转正（依赖既有 change）**：`FLOTILLA_ENABLED=1` 灰度一波 → 杀进程验 resume → 跨节点接管走它；store 用 PG。前置是 `flotilla-multi-device-session-layer` 的 5.2 / 6.4 / 9.3 收口，本 change 不重复实现，只做"跨节点必须验证的那一段"。
- **证据出本机**：回合证据随分支进 git（`reports/`）或对象存储，DB 只存指针；本机磁盘降级为 scratch。

## Capabilities

### New Capabilities
- `multi-host-execution`：全网唯一的领取面、节点台账与能力过滤、带节点的分支命名空间、租约回收。

### Modified Capabilities
- `tide-coding-fleet`：槽位从"本机 18 个无身份进程"变为"带 node_id/角色亲和的可扩执行面"。
- `flotilla-session-layer`：从"可选实现"变为"跨节点接管的必由路径"（行为判据不变）。

## Impact

- 代码：`scripts/tide-slot-worker.mjs`（领取改 PG）、`scripts/lib/pull-plan.mjs`（计划合并保留，IO 迁走）、`server/worker-slots.js`（节点身份注入）、`lib/wave-ledger.js`（nodes 表与心跳）、`scripts/lib/tide-sync-db.js`（复用现成 PG 桥）、`scripts/tide-drive.mjs`（分支命名与 rebase）
- 数据：3 张新表；`task_ledger.lease_owner` 语义变更（新行生效，旧行不动）
- 运维：节点准入/撤出 runbook；每节点独立 harness token；PG 只走内网（Tailscale/WireGuard）
- 不回退点：`TIDE_PULL_CLAIMS_BACKEND=file` 保留旧路径一个版本，切 PG 后观察 3 波再删
