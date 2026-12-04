# Proposal

## Why

`add-runner-fleet-sharding` 承诺「deploy 选址失败/表空时降级诚实」，但生产上机群表首行指向**已退役的 runner-b（0/0）**，降级路径会把 agent 静默落到死机：

- `fd-infra-deploy/all-services/prod/facet.yaml:142` 的 `AGENT_RUNNER_ROWS` 三行顺序为 **runner-b** / runner-c / runner-serving；DB 行序 = 数组 upsert 序（`packs.js:219-235`）。
- 真机：`kubectl --context cheap get deploy -n fd-prod` → `agent-runner-b 0/0`；fleet board 里 runner-b 完全缺席（只有 runner-serving、runner-c 心跳）。
- `gateway/packs.js:2394-2399` 的 legacy 降级：`runnerIdBody == null && runnerPlacement 空 && fleetRows.length > 0` 时取 `fleetRows[0]` —— 即 runner-b。
- scheduler 武装时（`FLEET_SCHEDULER_ENABLED=1`）picker 只选 board 健康 runner，runner-b 不会中；但 **board 抖动/不可达时** catch 落到死机 runner-b：注册条目 url 指向 `http://100.64.0.13:885x`（无人监听），agent **注册成功、永不可达、无任何报错**——正是该 change 立论要消灭的形态。

## What Changes

- 降级路径按 **board 健康序**选行（首行须为存活 runner），或
- 既然 runner-b 已退役，直接从其 `AGENT_RUNNER_ROWS` 删行（同批核 runner-c/serving 的存活与顺序）。
- 加一条负例：表首行不可达时降级不得选中它。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。实现 `add-runner-fleet-sharding` 的降级诚实，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `gateway/packs.js`（legacy 降级选行）、`fd-infra-deploy/all-services/prod/facet.yaml`（AGENT_RUNNER_ROWS）。
- 影响人群：board 抖动窗口内的未打标部署（静默落死机）。

**Non-goals**：不改调度器 pickPlacement（健康序已正确）；不改分片语义。
