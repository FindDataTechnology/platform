# 任务：facet-work-multi-node

> 机读派发输入是 `tasks.yaml`；本文件是人读投影。
> **当前只挂 1.1 一张卡（PG work store 后端，单卡验证协议）**——1.2–1.6 待 1.1 落地后再加卡；本文件里的勾选不代表已交付。

## 1. P0 共享账本与节点领取（facet 层，与 pack 无关）

- [ ] 1.1 **work store 增 PG 后端**：`createWorkStore` 支持 postgres（同构表 tasks / leases / records；租约 CAS 单语句 `INSERT … ON CONFLICT DO NOTHING` + `UPDATE … WHERE expires_at <= now() RETURNING`；时间全部取 DB `now()`）；选择方式 `--store` 或 `FACET_WORK_STORE_URL`，未设时默认 sqlite 不变。**verify**: `node --test test/facet-work-store.test.mjs test/facet-work-engine.test.mjs` 全绿；含 PG 用例（无 PG 环境时 skip 并如实标注）；`work-store.js` 含 postgres 后端与 `now()` 时间裁决。
- [ ] 1.2 **节点身份与心跳**：work 账本新增 `work_nodes`（node_id / hostname / os / capabilities / concurrency / version / heartbeat_at / status）；`facet work up --node <id> --capabilities a,b` 周期心跳；连续 3 个周期无心跳标 `stale` 且不再被派任务；`facet work nodes` 读面。**verify**: 单测断言 stale 判定与能力快照；`facet work nodes --json` 输出节点状态。
- [ ] 1.3 **按节点领取**：tick lease 从「全局单驱动」改「每节点一拍」；`facet work up` 在共享账本上直接领到期任务（holder = node_id），`requires`（kinds / harness / capabilities）⊆ 节点能力才可领（复用 `dispatch()`）。**verify**: 两节点（不同 `--node`）并发领取同一到期任务只有一个赢；能力不匹配的任务 0 次落到缺能力节点。
- [ ] 1.4 **租约回收与隔离**：过期 working 由其它节点接手（lease generation 递增），原节点晚到写入被判 stale 拒绝；任务不永久粘在 working。**verify**: 模拟 kill -9 → 过期满 → 第二节点接管 → 旧节点写被拒。
- [ ] 1.5 **Tide 改消费方**：`add-multi-host-fleet` 的 1.1–1.6 改为消费 facet work 的领取（tide 卡 → work card 声明、结算回写），Tide 账本只保留 verdict / merge；`pull_plan` / `pull_claim` / `nodes` 不再由 Tide 自建。**verify**: `openspec/changes/add-multi-host-fleet/tasks.md` 已改口径；`node --test lib/wave-ledger.test.js` 不回归。
- [ ] 1.6 **三台 WinServer 接入 runbook**：`docs/facet-work-nodes.md`（Tailscale、facet work up 命令、PG 只走内网、各机 harness 登录）；`win-chengsi / win-xinru2 / win-xinru3` 实跑一条 facet work 任务。**verify**: 任一节点实跑成功，另一节点读得到 ledger。

**P0 Gate**：1.1–1.4 全绿；本地 sqlite 后端行为零变化；两节点抢同一任务无重复执行。

## 2. P1 三台 WinServer 上线（待 P0 Gate 通过后再加卡）

- [ ] 2.1 节点接入：三台 WinServer 装 facet 0.5.5（已装）后 `facet work up --node <id>` 常驻（计划任务/服务），心跳可见
- [ ] 2.2 各机 harness 打通：`doubao acp serve` 登录或 provider 凭证，`facet work run-now` 真跑一回合
- [ ] 2.3 Tide 卡实跑：一张 implement 卡经 facet work 落到 WinServer 节点执行、结算回写 Tide 台账

## 注意

- 1.1 是地基：没有共享账本的原子租约，2.x 一开就是重复执行。
- 领取与执行不得按 pack 名 / tide 名分支；能力匹配是唯一派发依据。
- 不改 `facet work` 既有卡模型与结算口径；默认 sqlite 后端必须零变化。