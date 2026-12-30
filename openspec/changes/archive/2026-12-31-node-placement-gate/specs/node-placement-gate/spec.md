# node-placement-gate Specification

## Purpose

万星运行时 fleet work 放置的旧节点拦截（`us-wxr-node-placement-gate`）：共享账本里没有节点画像的旧 bundle 节点不得领取声明了 `requires.resources` 的卡片（fail-closed 保持 pending，给出含「节点不支持/无画像」的未匹配原因）；已上报画像且满足诉求的节点领取并记录 node/labels；含画像+闸的新 bundle 铺到 fleet 三台 Windows 节点，gpu>0 的卡只落到显式声明 gpu 的节点。

## ADDED Requirements

### Requirement: 账本画像闸——无画像的旧节点对 requires.resources 卡 fail-closed

fleet 节点放置判定时，若卡片声明 `requires.resources`，MUST 以共享账本内本节点记录（`store.getNode(nodeId)` 的 `work_nodes` 行）为准：记录存在但无 `profile` → `reason:"node_profile_missing"`（`detail.message` 含「节点不支持/无画像」，`detail.unmatched` 保留 `{resource, required, actual:null}`），任务保持 `pending`、不落 run/settlement；有 `profile` 按 `matchNodeResources` 判（不满足 `no_matching_node`）。账本无本节点记录或本地引擎（无 node）保持原行为。纯判据 `placementGateForNodeRecord(task, nodeRecord)` MUST 导出。

#### Scenario: A1 旧节点与已上报画像节点同场

- **WHEN** 共享账本里 `legacy-old` 节点记录没有 `profile`，`gpu=1` 的卡 `gpu-work` 到期，`legacy-old` 尝试领取任务租约，随后一台 profile 为 `{"cpu":8,"mem":16,"disk":200,"gpu":1,"os":"linux"}` 的节点 `node-gpu` tick
- **THEN** `legacy-old` 的 `acquireLease` 返回 `{ok:false, code:"NODE_PROFILE_MISSING"}`、`message` 含「节点不支持/无画像」、`detail.unmatched=[{resource:"gpu",required:1,actual:null}]`，`work_leases` 无该任务租约行、任务保持 `pending`、executor 未执行；`placementGateForNodeRecord` 给出同样的 `node_profile_missing`；`node-gpu` tick 后 `settled[0].state === "committed"`，唯一 run 记录 `node:"node-gpu"`、`labels:{cpu:"8",mem:"16",disk:"200",gpu:"1",os:"linux"}`，任务 `lastHolder === "node-gpu"`

### Requirement: work-store 四后端 acquireLease 统一闸

memory / sqlite / jsonl / postgres 四后端的 `acquireLease` MUST 对 `kind==="task"` 且卡声明 `requires.resources` 的租约执行同一放置闸：holder 无节点行（本地引擎 `kernel-<pid>`）放行；节点行无 `profile` → `NODE_PROFILE_MISSING`；有画像不满足 → `NO_MATCHING_NODE` 并带 `detail.unmatched`；普通卡不受影响。

#### Scenario: 四后端一致拒绝旧节点并放行普通卡与本地引擎

- **WHEN** 账本里 `legacy` 节点行没有 `profile`，`acquireLease` 以 `legacy` 为 holder 领取声明 `resources:{gpu:1}` 的卡 `gate-task`，以及领取未声明 resources 的普通卡；另以本地引擎 holder（`kernel-<pid>`，无节点行）领取资源卡（sqlite 后端真跑同一组用例）
- **THEN** 旧节点领取资源卡返回 `{ok:false, code:"NODE_PROFILE_MISSING"}` 且任务保持 `pending`；普通卡与本地引擎 holder 放行（`ok:true`）

### Requirement: postgres 触发器硬闸（懒安装）

postgres 后端 MUST 在 `work_leases` 上维护 `BEFORE INSERT OR UPDATE`（`WHEN NEW.kind='task'`）触发器 `work_task_lease_placement_gate`：按 `NEW.key` 找 task 卡（`id` 或 `card.workbench`），卡声明 `requires.resources` 且 holder 节点行缺 `profile` 时以 `ERRCODE P0001` 抛 `NODE_PROFILE_MISSING`（含「节点不支持/无画像」），裸 SQL 抢租约同样被拒；无资源请求 / 无 task 行 / 无 node 行放行。触发器不存在才建，不得每次打开 store 无条件重跑 DDL。

#### Scenario: postgres 触发器拒绝旧 bundle 的裸 SQL 抢租约

- **WHEN** 账本里 `legacy` 节点行没有 `profile`、卡 `gate-pg-task` 声明 `resources:{gpu:1}`，绕过 JS 闸用裸 `INSERT INTO work_leases … ON CONFLICT …` 以 `legacy` 为 holder 写任务租约
- **THEN** 该 SQL 抛错且错误文本匹配 `NODE_PROFILE_MISSING|节点不支持/无画像`，`store.getLease("task", taskId) === null`；`openPostgres` 打开 store 时若触发器已存在不再重跑 DDL

### Requirement: 三台节点升级画像 bundle，gpu>0 卡只落显式声明 gpu 的节点

fleet 三台 Windows 节点（`win-admin`、`win-xinru2-acp`、`win-xinru3`）MUST 升级到含节点画像能力的 bundle 并重启，三台心跳记录 MUST 带 `profile`（cpu/mem/disk/gpu/os）与派生 `labels`。`gpu>0` 的卡 MUST 只落到显式声明 `gpu` 的节点：默认画像（gpu=0）节点 tick MUST 跳过并给出 `reason:"no_matching_node"`、`detail.unmatched` 含 `{resource:"gpu", required:1, actual:0}`；显式声明 `gpu` 的节点 MUST 领取执行（committed，verdict pass），run 记录 MUST 带 `node` 与 `labels`。拿不到可达节点或凭据时 MUST 如实记阻塞，不得伪造。

#### Scenario: A2 三台升级画像节点，gpu>0 的卡只落显式声明 gpu 的节点

- **WHEN** 三台节点（两台默认画像 gpu=0、一台显式声明 gpu=1）上传心跳记录后，声明 `requires.resources={gpu:1}` 的卡并被三台各自 tick（真机：win-admin / win-xinru2-acp / win-xinru3，临时给 win-xinru3 声明 `FACET_WORK_NODE_PROFILE` 的 gpu=1 并还原）
- **THEN** 两台 gpu=0 节点 `triggers` 为空、`skipped` 含该卡 `reason:"no_matching_node"` 与 `unmatched:[{resource:"gpu",required:1,actual:0}]`；显式 gpu 节点 `settled[0].state === "committed"`、verdict pass，run 记录 `node` 为该节点、`labels.gpu === "1"`；三台节点心跳记录均带 `profile` 与 `labels`
