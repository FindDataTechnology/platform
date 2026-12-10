# land-fleet-workspace-shared-agent-declaration — Tasks

## 1. 补 delta

- [x] 1.1 在根 `openspec` 为 `shared-agent-workspace` 补「舰队级声明必须被运行域存储并被运行时消费」delta（本变更 `specs/shared-agent-workspace/spec.md`）。一条要求拆成两条（`--strict` 顶到 500 字上限）：存储/读面同形一条（`fleets.workspace` 与声明同形、不凭空补 `tenant`/`unit`、旧行读回 `null`），组合期消费一条（`descriptor.workspace.shared` + `workspaceSource`），另补「agent 单独声明照旧生效」场景。
- [ ] 1.2 归档时把 delta 同步进 `openspec/specs/shared-agent-workspace/spec.md`。

  > 不手抄：`openspec archive` 会把 delta 套进正本，手抄一遍会让归档再套一次、产出重复 requirement；且 `openspec/specs/` 不在本变更写域。留给归档轮执行 `openspec archive land-fleet-workspace-shared-agent-declaration --yes`。
- [x] 1.3 让运行域发出的字段名与 delta 一致：`lib/agent-serving.js` 的组合记录以 `workspaceSource` 为契约名发出（原 `sharedSource` 留作同值兼容别名——现有断言读它、且那个测试文件不在本变更写域内），优先级判定抽成纯函数 `resolveSharedWorkspace()`，`enabled` 仍是唯一触发器。

## 2. 验收

- [x] 2.1 `openspec validate land-fleet-workspace-shared-agent-declaration --strict` 绿。
- [ ] 2.2 真机/组合级判据沿用 `fleet-workspace-convergence`「收敛必须可判」：比较运行时实际目录，而非库里的声明值。

  > BLOCKED(needs-environment)：本机没有 `node_modules`（`better-sqlite3` 原生绑定未装、`agent-runner/compose.js` 还依赖私有包），没有 runner 能真落盘，量不到「运行时实际目录」。
  > 解除条件：在装好依赖的 CI 仓或一台真 runner 上跑 `node --test test/fleet-workspace-on-run-domain.test.mjs`（`spec.dataDir === "/srv/shared"` 与 `spec.sharedWorkspace.unit === "fleet_1"` 两条即「实际目录」断言），或按 `fleet-workspace-convergence` 的收敛判据在真机上 diff 声明盘根与 materialized dataDir。
