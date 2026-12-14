# Proposal

## Why

蓝图硬前提「多机部署 agents」在生产**从未真正发生**：runner-c 零负载，全部 32 个 agent 挤在一台。

- 真机 board：`runner-serving`（cheap-5）children=1 / agents=32 / 预算 3328MB；`runner-c`（cheap-7）children=0 / agents=0 / 预算 768MB。
- `gateway/fleet-scheduler.js:70-84` 的 `pickPlacement` 按**余量降序**取第一名；runner-serving 预算 3328MB 恒大于 runner-c 的 768MB → **只要 serving 有余量，新部署永远落 serving**，runner-c 只当 failover 备胎。
- 于是「分片」在运行态从未被触发；跨机协同（A2A 经 facade→registry→runner 后端 URL，URL 由 fleet 行几何算出 `lib/agent-serving.js:983-988`）因零 agent 在 runner-c 而**未经真实跨机流量验证**。扩容路径写着「加机器+表加行」，实际加的第二台机器不接负载。

## What Changes

- 显式分片策略：水线内不再无限堆 serving——如 serving 车道余量过半即把新 agent 分到 runner-c，或给任务车道（runner-c）预留配额/权重。
- 或按 agent 类型/车道分流（serving 车道 vs 任务车道），使第二台机器真接负载并验证跨机回合。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。实现多机硬前提的运行态分片，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `gateway/fleet-scheduler.js`（pickPlacement 分流/权重）、可能的 runner 预算配置。
- 影响人群：多机部署容量与跨机协同验证。

**Non-goals**：不改 failover（已正确）；不改水线阈值本身（另见水位线校准项）。
