---
stories: [us-facet-work-multi-node]
---

# Proposal: facet-work-multi-node — facet work 多节点执行面（一本账、多节点按租约领取）

## Why

`facet work` 已经是 FACET 的统一任务执行面（`facet-work-runtime` / `facet-work-duty-executor`），但 work store 只有本机三个后端（sqlite / jsonl / memory，`packages/facet-kernel/src/work-store.js`）：一个账本只属于一台机器——租约 `holder` 默认是本机 `kernel-<pid>`，`facet work up` 的 tick lease 把驱动锁在一个进程，节点之间互不可见。

三台 WinServer 已经装好 Node 22 + facet 0.5.5（2026-12-25），但它们不能当执行节点：没有共享账本，也没有节点身份、心跳与能力声明。Tide 侧原方案 `add-multi-host-fleet` 把节点表与 PG 领取表（`pull_plan` / `pull_claim` / `nodes`）画在 Tide 自己的账本里——那会让「多机」变成 Tide 私有协议：值守 duty、定时任务与任何 pack 的 work 都用不上，只能各造一套。

用户 2026-12-25 裁决：**多机协议属于 facet 层**（facet work 内核），不是 Tide 的；Tide 与其它 packs 都是消费方。

## What Changes

1. **work store 增共享后端（PG）**：`createWorkStore` 增加 postgres 后端（同构表：tasks / leases / records）；租约 CAS 改单语句裁决（`INSERT … ON CONFLICT DO NOTHING` + `UPDATE … WHERE expires_at <= now() RETURNING`），租约到期与回收一律取 DB `now()`，不信任节点本地时钟。选择方式：`--store` 或 `FACET_WORK_STORE_URL`；未设时默认仍是本机 sqlite，行为字节不变。
2. **节点身份与心跳**：work 账本新增节点表（node_id / hostname / os / capabilities / concurrency / version / heartbeat_at / status）；`facet work up --node <id> --capabilities a,b` 周期性心跳；超过 3 个周期没有心跳标 `stale` 且不再被派任务；节点读面 `facet work nodes`。
3. **按节点领取**：tick lease 从「全局单驱动」改为「每节点一拍」（或短租约可接替）；`facet work up` 在共享账本上直接领到期任务（holder = node_id，lease generation 递增），领取前按 `requires`（kinds / harness / capabilities）⊆ 节点能力过滤（复用既有 `dispatch()`）。
4. **租约过期回收与隔离**：过期 working 结算为失败证据并把 nextAt 推到下一窗口（本机已有语义，跨节点保持）；原持有者晚到的写入按 lease generation 判 stale 拒绝，任务不会永久粘在 working。
5. **Tide 改为消费方**：`add-multi-host-fleet` 的 1.1–1.6（`pull_plan` / `pull_claim` / `nodes` / `node_id` 分支）由 facet work 多节点能力替代——Tide 只保留「卡 → work card 声明 / 结算回写」与领域收口（verdict / merge 仍在 Tide 账本），不再自建领取协议。
6. **非 Tide 的 pack 零改动**：值守 duty、定时任务本来经 `facet work declare` 声明，切共享 store 后同样可被多节点领取——代码中没有按 pack 名或 tide 名写的分支。

## Non-Goals

- 不做服务部署态的多机编排与弹性伸缩（萬星 / deploy-substrate 负责）。
- 不重写 work 引擎的卡模型、状态机与结算语义（committed / not_executed / failed 口径不变）。
- 不为任何单一 harness 写专属节点逻辑：节点只声明能力，harness 的解析仍由 `openWorkHarnessSession` 负责。
- 不迁移 Tide 台账到 facet work 账本：Tide 的 wave / gate / verdict 仍是 Tide 自己的账。

## Capabilities

### New Capabilities
- `facet-work-fleet`：共享 work 账本（PG）、节点身份/心跳/能力、跨节点租约领取与回收。

### Modified Capabilities
- `facet-work-runtime`：从单机本地账本扩展为可选共享账本（多节点），默认单机行为不变。

## Impact

- 代码：`packages/facet-kernel/src/work-store.js`（postgres 后端）、`packages/facet-kernel/src/work.js`（holder=node_id、按能力挑选、tick 租约语义）、`facet/cli/work-commands.mjs`（`--node` / `--capabilities` / `--store` 与 `up` 心跳、`nodes` 读面）、`facet/cli/work-session.mjs`（不改）
- 数据：PG 新表（work_tasks / work_leases / work_records / work_nodes），与 Tide 同 PG 实例、独立表前缀
- 运维：三台 WinServer 以 `facet work up --node win-chengsi|win-xinru2|win-xinru3` 接入；PG 只走 Tailscale（127.0.0.1 不放公网）
- 测试：`test/facet-work-store.test.mjs`、`test/facet-work-engine.test.mjs`、`facet/cli/work-commands.test.mjs` 增 PG / 节点 / 并发领取用例（无 PG 时 skip 并如实标注）
- 不回退点：默认 sqlite 后端与既有单机行为零变化；`FACET_WORK_STORE_URL` 未设时与今天一致

## Stories

- `us-facet-work-multi-node`：FACET 多节点任务执行面——一本工作账，多台机器按租约领取、各自执行；Tide / 值守 / 定时任务与任何 pack 的 work 共用同一条领取路径。