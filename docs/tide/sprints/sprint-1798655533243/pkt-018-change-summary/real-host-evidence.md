# pkt-018 真机实测证据（us-wxr-node-placement-gate）

采集时间：2026-12-31 03:17–03:26 CST（UTC+8，时间为 UTC 的原始记录保留 `Z` 写法）。共享账本：
`fleet.work_leases` 所在 `facet_work?schema=fleet`（`postgres://fleetwork@100.64.0.2:5432/facet_work`）。

## 0. 待部署 bundle

- 新 bundle：`facet/cli/dist/facet.js` 4,640,090 B，sha256 前 24 位 `58ccb4b10da469279714b516`，v0.5.6，65 个文件（含 `dsh-profile-template/guides/schemas/package.json/pg-wire-worker.js`）。
- 旧 bundle：4,634,608 B，sha256 前 24 位 `a3f21c0127ad4b2429d37d88`，部署时改名保留为各节点 dist 同级的 `dist.bak-a3f21c01`。
- 打包：`COPYFILE_DISABLE=1 tar -czf /tmp/pkt018-dist-58ccb4b1-clean.tgz --exclude '._*' -C <dist> .`（`COPYFILE_DISABLE=1` 必须，否则 macOS tar 会带 `._*` AppleDouble 文件；win-admin 首版曾清理过 `._*`）。

## 1. 三台 Windows 节点升级画像能力（A2 前置）

| 节点 | 登录 | dist 路径 | 计划任务 / 启动 | 升级后 pid |
| --- | --- | --- | --- | --- |
| `win-admin` | `ssh -i ~/.ssh/windows-admin-control -o IdentitiesOnly=yes Admin@100.64.0.5`（hostname `desktop-f05d818bf8004192-20260821161137715`，node v24.20.0 `C:\Program Files\nodejs\node.exe`） | `C:/facet/app/node_modules/@finddatatechnology/facet/dist` | `facetwork`（`conhost.exe --headless C:/facet/root/node-run.cmd` → `C:/facet/root/start-node.sh`，间隔 30000） | 16572 |
| `win-xinru2-acp` | `ssh xinru2-win`（134.175.147.84，Administrator；hostname `10_1_0_15`） | `C:\facet\facet-app\node_modules\@finddatatechnology\facet\dist` | `facetwork-xinru2`（`conhost.exe --headless C:/facet/root-acp/node-run.cmd`，launcher `C:\facet\root-acp\start-node.cmd`） | 2008 |
| `win-xinru3` | `ssh -i ~/.ssh/windows-admin-control -o IdentitiesOnly=yes Administrator@111.230.147.208`（hostname `10_1_0_13`；密码 ssh 不通，用 key） | 同 xinru2 | `facetwork`（launcher `C:\facet\root\start-node.cmd`） | 7860（实验期曾 7428） |

每台步骤（PowerShell 脚本 `/tmp/pkt018-deploy.ps1 -TaskName <t> -PackageDir <pkg> -TgzPath <tgz>`，scp 到 `C:/facet/` 后以 `powershell -NoProfile -ExecutionPolicy Bypass -File` 执行）：
杀 `facet.js` / `work up` 的 node 进程 → `Stop-ScheduledTask` → 旧 `dist` 改名 `dist.bak-a3f21c01` → `tar.exe -xzf` 到新 `dist` → `Get-FileHash` 校验 `facet.js` sha256 → `Start-ScheduledTask` → 打印新 pid。

- win-admin 重启瞬间曾出现 `bash dofork … exit 0xC0000142 / fork: Resource temporarily unavailable`（conhost 任务拉起瞬间），随后 03:17:11 自动拉起 pid 16572；以台账新 pid + 心跳为准。
- 同机旧 cdp 节点 `win-xinru2`（pid 2560，任务 `FacetWorkNode`，日志 `C:\facet\logs\fleet-node.log`）**未停未杀**，保持旧 bundle 在跑（见 §3）。
- 升级不写 `FACET_WORK_NODE_PROFILE`，三台均自动探测画像（`gpu` 保守默认 0）。

升级后共享账本节点记录（脚本读 `work_nodes`，`ageS` 为心跳距今秒数；采集时三台均 fresh）：

```json
{"id":"win-admin","hostname":"desktop-f05d818bf8004192-20260821161137715","pid":16572,"runtime":"v24.20.0","ageS":30,"caps":["doubao-acp","lean","ngspice","windows"],"spaces":["tide"],"harness":"doubao-acp","profile":{"cpu":8,"mem":15,"disk":79,"gpu":0,"os":"win32"},"labels":{"cpu":"8","mem":"15","disk":"79","gpu":"0","os":"win32"}}
{"id":"win-xinru2-acp","hostname":"10_1_0_15","pid":2008,"runtime":"v22.24.0","ageS":17,"caps":["doubao-acp","windows","xinru2"],"spaces":["tide"],"harness":"doubao-acp","profile":{"cpu":4,"mem":3,"disk":39,"gpu":0,"os":"win32"},"labels":{"cpu":"4","mem":"3","disk":"39","gpu":"0","os":"win32"}}
{"id":"win-xinru3","hostname":"10_1_0_13","pid":7860,"runtime":"v22.24.0","ageS":21,"caps":["doubao-acp","windows"],"spaces":["tide"],"harness":"doubao-acp","profile":{"cpu":4,"mem":3,"disk":39,"gpu":0,"os":"win32"},"labels":{"cpu":"4","mem":"3","disk":"39","gpu":"0","os":"win32"}}
```

## 2. gpu>0 的卡只落到显式声明 gpu 的节点（A2）

实验手法：临时在 `win-xinru3` 的 `C:\facet\root\start-node.cmd` 的 `cd /d` 之前插入一行
`set "FACET_WORK_NODE_PROFILE={"cpu":4,"mem":3,"disk":39,"gpu":1,"os":"win32"}"`（脚本 `/tmp/pkt018-setgpu.ps1`，备份 `start-node.cmd.bak-pkt018`）并重启为 pid 7428；台账 `win-xinru3` 画像变为 `gpu:1`，另两台仍 `gpu:0`。

声明卡片（`work declare --card /tmp/pkt018-gpu-card.json --space tide --store $FACET_WORK_PG_URL --json`）：

```json
{
  "schema": "run-card/1",
  "id": "us-wxr-node-placement-gate-gpu-20261231",
  "title": "placement gate A2: gpu>0 卡只落到显式声明 gpu 的节点",
  "input": {
    "prompt": "实际执行命令：cmd /c \"hostname\"，把输出贴回来；最后单独输出一行：GPU-NODE-OK",
    "harness": "doubao-acp",
    "requestedBy": "pkt-018"
  },
  "requires": { "capabilities": ["doubao-acp"], "kinds": ["harness"], "project": "facet", "resources": { "gpu": 1 } },
  "acceptance": [
    { "id": "ran", "kind": "command-succeeds" },
    { "id": "token", "kind": "output-contains", "expect": "GPU-NODE-OK" }
  ],
  "deadline": { "seconds_max": 240 },
  "allowed_harnesses": ["doubao-acp"]
}
```

### 2.1 两台 gpu=0 节点：跳过并给出 no_matching_node

`win-admin` / `win-xinru2-acp` 的 tick 日志里该卡的 skipped 条目（`work-up.log`）：

```json
{"taskId":"us-wxr-node-placement-gate-gpu-20261231","reason":"no_matching_node","detail":{"node":"win-admin","labels":{"cpu":"8","mem":"15","disk":"79","gpu":"0","os":"win32"},"unmatched":[{"resource":"gpu","required":1,"actual":0}]}}
```

`win-xinru2-acp` 同形（`node` 为自己，`labels` 为 `{"cpu":"4","mem":"3","disk":"39","gpu":"0","os":"win32"}`），两台 `triggers` 均不含该卡。

### 2.2 显式 gpu=1 的 win-xinru3：领取并执行（committed / verdict pass）

`win-xinru3` 于 `2026-12-30T19:20:12.521Z` 的 tick：`triggers` 含 `us-wxr-node-placement-gate-gpu-20261231`，`settled` 为
`{"taskId":"us-wxr-node-placement-gate-gpu-20261231","state":"committed","verdict":"pass","executor":"harness"}`。

`facet work show us-wxr-node-placement-gate-gpu-20261231 --space tide --json`（最终状态）：

```text
state="committed"  runs=1  lastHolder="win-xinru3"  lastRunAt="2026-12-30T19:20:12.521Z"  lastRunState="committed"
verdict={"outcome":"pass","items":[{"id":"ran","kind":"command-succeeds","outcome":"pass"},{"id":"token","kind":"output-contains","outcome":"pass"}],"failed":[],"unknown":[]}
evidence.executor="harness"
```

共享账本 run 记录（`work_leases` / ledger，seq 2157，唯一一条）：

```json
{"seq":2157,"taskId":"us-wxr-node-placement-gate-gpu-20261231","executor":"harness","node":"win-xinru3","labels":{"cpu":"4","mem":"3","disk":"39","gpu":"1","os":"win32"}}
```

（`windowStart` 19:19:55.265Z、`startedAt` 19:20:54.801Z、`endedAt` 19:21:14.803Z；output 含主机名 `10_1_0_13` 与 `GPU-NODE-OK`。）

实验后还原：`/tmp/pkt018-setgpu.ps1 -Action revert` 还原 `start-node.cmd` 并重启 → pid 7860，台账画像回到 `{"cpu":4,"mem":3,"disk":39,"gpu":0,"os":"win32"}`（见 §1 采集结果）。

## 3. 老 bundle 节点（账本无画像）在真账本里被拒（A1 真账本旁证）

同机旧 cdp 节点 `win-xinru2`（`fleet node up --config C:\facet\fleet.json`，pid 2560，账本记录 `"profile":null,"labels":null`）是仍在心跳的旧 bundle 节点（tick 每 30s `ok:true`），`tide` 空间里只有它的 `doubao-cdp` 能力能过 dispatch。

声明卡片 `us-wxr-node-placement-gate-legacy-20261231`（`input.harness:"doubao-cdp"`，`requires:{capabilities:["doubao-cdp"],kinds:["harness"],project:"facet",resources:{gpu:1}}`，`deadline.seconds_max:120`，acceptance `ran command-succeeds`）。

- 该卡 pending 期间，`win-xinru2` 的 tick 每 30s 输出：

```json
{"event":"tick","trigger":"interval","ok":false,"error":{"code":"TICK_ERROR","message":"Cannot read properties of null (reading 'kind')"}}
```

- 卡片始终 `pending`：`leaseHolder:null`、`runs:0`、无 run/ledger 记录（`work show` 最终 `state:"abandoned", runs:0, lastHolder:null, verdict:null`）。
- 因果确认：`facet work cancel us-wxr-node-placement-gate-legacy-20261231` 将其置 `abandoned` 后，`win-xinru2` 下一次 tick 立刻恢复 `ok:true`（无新卡时不再报错）。
- 说明：这是旧 bundle 节点自己的旧版 `nodePlacementVerdict` 不认 `requires.resources`、且读不到自身节点画像（`null.kind`）导致的 tick 报错而非领取；账本层 `acquireLease` 闸 + postgres 触发器的拒绝由 §4 的本地真跑用例与 §5 的 PG 触发器探针直接证明。

## 4. 本地复跑判据（macOS，2026-12-31 03:26 前后）

```text
$ node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-node-placement-gate --scenario A1
pass us-wxr-node-placement-gate.A1: 真跑：旧 bundle 节点（账本无画像）领取 requires.resources 卡被拒（node_profile_missing，保持 pending），已上报画像且满足诉求的节点领取并记录 node/labels

$ node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-node-placement-gate --scenario A2
pass us-wxr-node-placement-gate.A2: 真跑：三台升级画像节点心跳带 profile/labels，gpu>0 卡只落显式声明 gpu 的节点（其余 no_matching_node）
```

```text
$ FACET_WORK_STORE_TEST_URL="postgres://chengsishi@127.0.0.1:5432/facet_work_test" node --test test/facet-work-node-placement-gate.test.mjs
✔ A1 …（旧节点被拒 + node-gpu 领取执行记录 node/labels）
✔ A2 …（三台升级节点：心跳带 profile/labels，gpu>0 卡只落显式声明 gpu 的节点）
✔ placement gate: 账本闸只拦 requires.resources 卡 —— 普通卡与本地引擎（无节点记录）照旧
✔ placement gate: 有画像但不满足诉求的节点同样被账本闸拒绝（NO_MATCHING_NODE + unmatched）
✔ placement gate: sqlite 后端同样生效（旧节点领取被拒、保持 pending）
✔ placement gate: postgres 触发器拒绝旧 bundle 的裸 SQL 抢租约（账本级硬闸）
ℹ tests 6 / pass 6 / fail 0 / skipped 0
```

facet-work 全家族回归（`/tmp/pkt018-family-summary.txt`）：`rc=0；ℹ tests 183 / pass 183 / fail 0 / skipped 0`。

## 5. 共享账本 PG 触发器探针

脚本 `/tmp/pkt018-trigger-probe.mjs`（`createSyncPgClient(FACET_WORK_PG_URL)` 查 `pg_trigger` / `pg_proc`）：

```json
[{"tgname":"work_task_lease_placement_gate","tbl":"fleet.work_leases","tgenabled":"O"}]
[{"proname":"work_task_lease_placement_gate"}]
```

## 6. 留下的现场与清理说明

- 账本里留着两张真卡：`us-wxr-node-placement-gate-gpu-20261231`（committed / verdict pass）、`us-wxr-node-placement-gate-legacy-20261231`（abandoned，runs 0）。
- 三台节点各留有：`dist.bak-a3f21c01`（旧 bundle 备份）、`C:/facet/pkt018-*.ps1`、`C:/facet/pkt018-dist-*.tgz`；win-xinru3 的 `start-node.cmd.bak-pkt018` 为实验前备份（已还原，`gpu=0`）。
- 本机 PG 测试库 `facet_work_test` 有测试残留 schema（如 `gate_probe_1`），可忽略/清理。
