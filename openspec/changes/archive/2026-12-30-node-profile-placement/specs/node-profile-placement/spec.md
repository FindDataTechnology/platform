# node-profile-placement Specification

## Purpose

万星运行时 fleet work 放置的节点画像与资源诉求匹配：节点心跳上报 cpu/mem/disk/gpu/os 画像与派生 labels，卡片声明 requires.resources，调度只把 work 交给满足画像的节点；不满足时 work 保持 queued（pending）并给出无匹配原因；匹配节点领取执行时 run 事件记录 node/labels。

## ADDED Requirements

### Requirement: 节点心跳上报 cpu/mem/disk/gpu/os 画像与 labels

fleet 节点（createWorkEngine 传入 node）MUST 在每次 heartbeat 的节点记录里写入规范化 `profile`（`cpu` 核数、`mem` GiB、`disk` GiB、`gpu` 数量、`os` 平台字符串；未探测字段为 null）以及由画像派生的 `labels` 字符串映射（`{"cpu":"8","mem":"16","disk":"200","gpu":"1","os":"linux"}`）。显式传入的画像 MUST 校验字段与取值，未知字段/负值/空字符串 MUST 以 INVALID_PROFILE 拒绝；未传画像时 MUST 自动探测本机 cpu/mem/disk/os 且 `gpu` 默认 0，不得编造容量。`nodes()` MUST 原样暴露 `profile` 与 `labels`（旧记录回落 `profile:null`、`labels:{}`）。

#### Scenario: 两台无 GPU 节点上报画像

- **WHEN** 节点 profile 为 `{"cpu":4,"mem":8,"disk":100,"gpu":0,"os":"linux"}` 与 `{"cpu":8,"mem":16,"disk":200,"gpu":0,"os":"linux"}` 的引擎各自 tick 一次
- **THEN** `nodes({now})` 列出两台 online 节点，均带上述 profile 与 `labels.gpu === "0"`、`labels.os === "linux"`

### Requirement: 卡片声明 requires.resources 资源诉求并 fail-closed 校验

卡片 MUST 可在 `requires.resources` 声明资源诉求，键限定为 `cpu`/`mem`/`disk`/`gpu`（非负有限数值，按 node 值 >= 请求值匹配）与 `os`（非空字符串，大小写不敏感精确匹配）。未知字段、负值、非数值、空字符串、空对象或非对象 MUST 以 INVALID_CARD 拒绝，不得静默忽略；未声明 `requires.resources` 的卡片 MUST 保持原有行为与卡片形状（无 resources 键）。节点未上报（null）的字段 MUST 视为不满足任何对该字段的请求。

#### Scenario: 非法资源诉求与非法画像被拒绝

- **WHEN** 声明 `resources: {tpu:1}` / `{gpu:-1}` / `{cpu:"8"}` / `{os:""}` / `{}` 的卡片，或创建 profile 为 `{}` / `{gpu:-1}` / `{tpu:1}` 的节点引擎
- **THEN** 分别抛 `INVALID_CARD` / `INVALID_PROFILE`；同一引擎声明合法 `{gpu:1, os:"Linux"}` 后卡片规范化 `resources` 为 `{gpu:1, os:"linux"}`，声明无 resources 的卡片 `requires` 不含 `resources` 键

### Requirement: 按画像放置——无匹配时 work 保持 queued 并给出无匹配原因

fleet 节点放置判定 MUST 先走既有 `dispatch()` 能力/项目/节点过滤（不满足仍为 `capability_mismatch`），再按本节点规范化 profile 校验 `requires.resources`。不满足时 work MUST 保持 `pending`（queued，不推进、不执行、不落 run/ledger/settlement），tick MUST 在 `skipped` 中给出 `reason: "no_matching_node"` 与 `detail: {node, labels, unmatched:[{resource, required, actual}]}`；`executeDue`/`run-now` 同样 MUST 跳过并携带相同 reason/detail。

#### Scenario: A1 声明 gpu=1 的 work 与两台无 GPU 节点

- **WHEN** 一个 `requires.resources = {gpu:1}` 的 work 到期时，两台 profile `gpu=0` 的节点分别 tick
- **THEN** 两次 tick 的 triggers 均为空，skipped 各含 `{taskId, reason:"no_matching_node", detail:{node, labels, unmatched:[{resource:"gpu",required:1,actual:0}]}}`；任务 state 仍为 `pending`、runs=0，executor 未执行，run/ledger/settlement 记录为 0，不落到无 GPU 节点

### Requirement: 匹配画像的节点领取并执行，run 事件记录 node/labels

当一台 profile 满足 `requires.resources` 全部字段的节点 tick 时，MUST 按既有领取路径 claim 并执行 work；`run` 事件 MUST 记录 `node`（领取节点 id）与 `labels`（该节点画像派生的 labels 快照），ledger 与 evidence 各落一条；本地引擎（无 node）行为 MUST 不变且 run 事件不新增 node/labels 字段。

#### Scenario: A2 匹配画像的节点上线后再次调度

- **WHEN** 两台无 GPU 节点 tick 后，一台 profile `{"cpu":8,"mem":16,"disk":200,"gpu":1,"os":"linux"}` 的节点上线并再次调度同一到期窗口
- **THEN** 该节点 tick 的 settled 为 `committed`，任务 state=committed、lastHolder=node-gpu；唯一 run 记录含 `node:"node-gpu"` 与 `labels:{cpu:"8",mem:"16",disk:"200",gpu:"1",os:"linux"}`；ledger 与 evidence 各 1 条
