# 任务：facet-work-multi-node

> 机读派发输入是 `tasks.yaml`；本文件是人读投影。
> 2026-12-25 特殊处置（fix 车道，用户授权「没法等泵了，直接走特殊流程」）：P0（1.1–1.6）与 2.1 由 main-agent 直接实现、真机实证并勾选；2.2 / 2.3 保留未勾并写明阻塞条件。

## 1. P0 共享账本与节点领取（facet 层，与 pack 无关）

- [x] 1.1 **work store 增 PG 后端**：`createWorkStore` 支持 postgres（同构表 tasks / leases / records；租约 CAS 单语句 `INSERT … ON CONFLICT DO NOTHING` + `UPDATE … WHERE expires_at <= now() RETURNING`；时间全部取 DB `now()`）；选择方式 `--store` 或 `FACET_WORK_STORE_URL`，未设时默认 sqlite 不变。**verify**: `node --test test/facet-work-store.test.mjs test/facet-work-engine.test.mjs` 全绿；含 PG 用例（无 PG 环境时 skip 并如实标注）；`work-store.js` 含 postgres 后端与 `now()` 时间裁决。
  - 证据：`packages/facet-kernel/src/work-store.js:40`（`postgres` 后端登记）、`:481-679`（postgres 后端：`work_tasks/work_leases/work_records/work_nodes` 四表 + `acquireLease` 单语句 CAS 取 DB `now()`，`:605-620`）、`:731`（`createWorkStore` 选后端）；零依赖 pg-wire 同步客户端 `packages/facet-kernel/src/pg-wire.js:74`、`pg-wire-worker.js`（trust/cleartext/MD5/SCRAM-SHA-256）；`scripts/build-facet-cli.mjs:441-448` 随 bundle 发布 worker。
  - 复跑（2026-12-25，rebase 后 `db4fe8c1f2`）：`FACET_WORK_STORE_TEST_URL="postgres://chengsishi@127.0.0.1:5432/facet_work_test" node --test test/facet-work-store.test.mjs test/facet-work-engine.test.mjs test/facet-work-session-executor.test.mjs test/facet-work-import-purity.test.mjs` → **58 tests / 58 pass / 0 fail**（含 4 条 PG 用例：CRUD+nodes 重开保留、DB 时钟±5min、两进程竞抢唯一赢、坏 URL 结构化错误 `test/facet-work-store.test.mjs:193,218,247,278`）。
- [x] 1.2 **节点身份与心跳**：work 账本新增 `work_nodes`（node_id / hostname / os / capabilities / concurrency / version / heartbeat_at / status）；`facet work up --node <id> --capabilities a,b` 周期心跳；连续 3 个周期无心跳标 `stale` 且不再被派任务；`facet work nodes` 读面。**verify**: 单测断言 stale 判定与能力快照；`facet work nodes --json` 输出节点状态。
  - 证据：`work-store.js:522`（`CREATE TABLE IF NOT EXISTS work_nodes`）、`:660-673`（putNode/getNode/listNodes）；`packages/facet-kernel/src/work.js` `heartbeat()`/`nodes()` 派生 online/stale（staleAfter 默认 3×tickTtlMs）；`facet/cli/work-commands.mjs:49-51`（fleet options）、`:472`（`nodes` 子命令）、`:207`（`--node-stale-ms`）；`test/facet-work-engine.test.mjs:506`（心跳 + 3 拍 stale）；`facet/cli/work-commands.test.mjs:907`（两节点 `--node` + `nodes` 读面）。
  - 真机：三台 WinServer `facet work up --space tide --interval-ms 30000` 常驻，`work nodes --json` → `count 3`：`win-chengsi(10_0_0_9)`、`win-xinru2(10_1_0_15)`、`win-xinru3(10_1_0_13)`，`win32/x64/v22.24.0/capabilities:["windows"]/status:"online"`，`hb_age_ms` 5–25s 自动续（无须手动 tick）。
- [x] 1.3 **按节点领取**：tick lease 从「全局单驱动」改「每节点一拍」；`facet work up` 在共享账本上直接领到期任务（holder = node_id），`requires`（kinds / harness / capabilities）⊆ 节点能力才可领（复用 `dispatch()`）。**verify**: 两节点（不同 `--node`）并发领取同一到期任务只有一个赢；能力不匹配的任务 0 次落到缺能力节点。
  - 证据：`work.js:1008`（`tickLeaseKey = node:${nodeId}:${space}`）、`:1047`（`nodeCanRun` 复用 `dispatch()`）、`:1333-1334`（`capability_mismatch` 跳过不结算）、`:1747-1750`；`work-commands.mjs:156-166`（`--node/--capabilities/--store` 与 env `FACET_WORK_STORE_URL/FACET_WORK_NODE/FACET_WORK_CAPABILITIES`）、`:221`（tick 时钟取 `store.ledgerNow()`）；测试 `test/facet-work-engine.test.mjs:427`（两节点并发只跑一次）、`:453`（windows 能力闸）、`:476`（duty 卡同路径）、`:494`（无 pack 名静态检查）、`facet/cli/work-commands.test.mjs:960`（真 PG：declare→node tick→ledger 读面）。
  - 真机：space `fleet-smoke` 声明 `fleet-smoke-1`（requires kinds=harness + capabilities=["windows"]），三台同秒并行 tick（2026-12-24T20:57:02–03Z）→ 只有 **win-xinru3** `triggers:1` 且 `settled: not_executed / no_executor`（该机无 harness executor），xinru2/chengsi `triggers:[]`；随后 `fleet-smoke-3` 只让 win-xinru2 tick → `triggers:1 → settled predicate_failed / executor:"harness"`，PG `fleet.work_records` 落 evidence（`"error":"ACP Authentication required: Run doubao login in a terminal and reconnect."`）+ ledger(`fleet-smoke-3:1`, outcome fail) + run + settlement。
- [x] 1.4 **租约回收与隔离**：过期 working 由其它节点接手（lease generation 递增），原节点晚到写入被判 stale 拒绝；任务不永久粘在 working。**verify**: 模拟 kill -9 → 过期满 → 第二节点接管 → 旧节点写被拒。
  - 证据：`work.js:1062`（`ownsTaskLease` 校 holder+generation+未过期）、`:1161-1163`（结算前 fence 失效 → `{skipped:true, reason:"stale_owner"}`）、`:1383-1384`、`:1459-1484`（`recoverStaleWorking` 不再删过期租约行，保留行让 generation+1 围栏生效）；`work-store.js:605-620`（CAS 更新 `generation = l.generation + 1 … WHERE l.expires_at <= PG_NOW`）；测试 `test/facet-work-engine.test.mjs:522`（死亡持有者过期 B 接管 generation+1，A 晚到 stale_owner）。
- [x] 1.5 **Tide 改消费方**：`add-multi-host-fleet` 的 1.1–1.6 改为消费 facet work 的领取（tide 卡 → work card 声明、结算回写），Tide 账本只保留 verdict / merge；`pull_plan` / `pull_claim` / `nodes` 不再由 Tide 自建。**verify**: `openspec/changes/add-multi-host-fleet/tasks.md` 已改口径；`node --test lib/wave-ledger.test.js` 不回归。
  - 证据：`openspec/changes/add-multi-host-fleet/tasks.md` P0 节已按消费方口径重写（1.1/1.2/1.4/1.5 标已由 facet 层交付替代，1.3/1.6 为 Tide 侧待做新卡，1.7 降配作废）；`openspec/changes/add-multi-host-fleet/tasks.yaml` 旧 pull_plan/pull_claim 卡已撤（`tasks: []` + 注释），Tide 台账三条旧卡 `bl-add-multi-host-fleet--1.1/--2.1/--merge` 已 `tide cancel`；`node --test lib/wave-ledger.test.js` → **34 tests / 34 pass / 0 fail**。
- [x] 1.6 **三台 WinServer 接入 runbook**：`docs/facet-work-nodes.md`（Tailscale、facet work up 命令、PG 只走内网、各机 harness 登录）；`win-chengsi / win-xinru2 / win-xinru3` 实跑一条 facet work 任务。**verify**: 任一节点实跑成功，另一节点读得到 ledger。
  - 证据：runbook `docs/facet-work-nodes.md`；三台实跑见 1.3 真机记录（`fleet-smoke-1/2/3` 的 evidence/ledger/settlement 行都在共享 PG `facet_work.fleet.work_records`，任一节点/Mac 侧 `facet work ledger --task <id> --store <url>` 可读）。注：harness 回合未「成功」是因为 doubao CLI 未登录（见 2.2），领取→执行→结算整链已真跑。

**P0 Gate**：1.1–1.4 全绿 ✅；本地 sqlite 后端行为零变化 ✅（既有 58+15 用例全绿，默认后端不变）；两节点抢同一任务无重复执行 ✅（`test/facet-work-engine.test.mjs:427` + 真机 `fleet-smoke-1` 三台同秒并行 tick 只一台 `triggers:1`）。

## 2. P1 三台 WinServer 上线

- [x] 2.1 节点接入：三台 WinServer 装 facet 0.5.6（rebase 后新 bundle 重打包重装，含上游新增依赖 ajv/ajv-formats/dotenv/multer/ws/yaml）+ 计划任务 `FacetWorkNode`（onstart，Administrator）→ `C:\facet\work-node.cmd` 循环 `facet work up --space tide --interval-ms 30000`，心跳可见。
  - 证据：三台 `Get-ScheduledTask FacetWorkNode` → `State=Running`；`facet work nodes --json` 三节点 `online`、心跳 5–25s 自续；日志 `C:\facet\logs\work-node.log`。
- [ ] 2.2 各机 harness 打通：`doubao acp serve` 登录或 provider 凭证，`facet work run-now` 真跑一回合。
  - **BLOCKED(needs-environment)**：`win-xinru2` 的 doubao CLI 2.41.1（`%LOCALAPPDATA%\doubao_cli\app\current\doubao.exe`）`auth status` → exit 4 `login_required`；`doubao login --qr=png` 生成二维码后阻塞等手机扫码（需用户本人，2026-12-25 未扫）。`win-xinru3` / `win-chengsi` 无 doubao CLI（仅 Doubao 桌面端 + Marvis，Marvis 无 facet harness adapter）。**解除条件**：用户扫码完成 `doubao login`（或给另两台装 doubao CLI 并登录）后，在节点上 `facet work run-now fleet-smoke-3 --space fleet-smoke` 真跑一回合。
- [ ] 2.3 Tide 卡实跑：一张 implement 卡经 facet work 落到 WinServer 节点执行、结算回写 Tide 台账。
  - **未做（依赖 2.2 + `add-multi-host-fleet` 1.3 消费方）**：需 doubao 登录（2.2）与 Tide 侧「卡 → facet work 卡声明 / 结算回写」接线。

## 注意

- 1.1 是地基：没有共享账本的原子租约，2.x 一开就是重复执行。
- 领取与执行不得按 pack 名 / tide 名分支；能力匹配是唯一派发依据。
- 不改 `facet work` 既有卡模型与结算口径；默认 sqlite 后端必须零变化。