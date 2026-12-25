# land-fleet-workspace-shared-agent-declaration — Proposal

## Why

`land-fleet-workspace-on-run-domain` 的 tasks 5.1 要求在根 `openspec` 为 `shared-agent-workspace` 提 delta（舰队级声明必须可被运行时消费），但归档时只带上了 `fleet-workspace-convergence`，这条 delta 从未落到 `shared-agent-workspace` 能力规格里。结果：`shared-agent-workspace` 只声明了「盘地址 / 认领 / 隔离」等单 agent 级语义，**没有一条要求说舰队级声明要进运行域存储并被组合环消费**——声明与「运行时真的用它落盘」之间缺了契约。

本变更补上这条缺失的 delta，与已归档的 `fleet-workspace-convergence` 对齐（后者已描述同样的语义，是跨仓能力面；本 delta 把它落到 `shared-agent-workspace` 本体）。

## What Changes

- 在 `shared-agent-workspace` 能力上新增两条要求（一条一事，开启 `--strict` 的 500 字上限）：
  - 「舰队级共享盘声明在运行域同形可读」：`{root, members}` SHALL 在运行域具备同形存储（`fleets.workspace`）与读面透传；读回的 `workspace` 与声明同形，MUST NOT 凭空补 `tenant`/`unit`，旧行读回 `null` 而非 `{}`。MUST NOT 只停在供给域库中。
  - 「舰队声明必须被组合环消费为共享盘参数」：组合成员部署描述符时 SHALL 合成 `descriptor.workspace.shared = {root, tenant, unit}`，驱动组合的 sharedWorkspace 分支；MUST NOT 要求部署者逐 agent 再声明一遍。
- 明确两级优先级：agent 级 `serving.workspace.shared` 与舰队级同时声明且不一致时，更具体的 agent 级胜，组合记录标注 `workspaceSource`，MUST NOT 静默二选一。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `shared-agent-workspace`：新增「舰队级声明必须被运行域存储并被运行时消费」要求族（存储/读面同形一条 + 组合期消费一条）。

## Impact

- 规格为主：delta 落在本变更 `specs/shared-agent-workspace/spec.md`，归档时同步进 `openspec/specs/shared-agent-workspace/spec.md`。
- 配套的一处运行域对齐（本仓已有实现，只改字段名不新造逻辑）：`lib/agent-serving.js` 的组合记录此前发的是 `sharedSource`，而本 delta 与 `fleet-workspace-convergence` 的契约名是 `workspaceSource`。现以 `workspaceSource` 为契约名发出，`sharedSource` 只作为同值兼容别名保留（现有断言读它，且该测试不在本变更写域内），待调用方改读契约名后删除别名。优先级判定抽成纯函数 `resolveSharedWorkspace()`（`enabled` 仍是唯一触发器），组装的三个场景各有对应断言。
- `fleets.workspace` 列、`agent-runner/compose.js` 的 sharedWorkspace 分支均已存在，本变更不改其行为：舰队声明经 `descriptor.workspace.enabled/shared` 驱动组合，材料化 dataDir 落在声明盘根。
- 无迁移；不改数据库形状；不触碰生产 tag。
