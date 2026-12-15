# land-fleet-workspace-shared-agent-declaration — Tasks

## 1. 补 delta

- [x] 1.1 在根 `openspec` 为 `shared-agent-workspace` 补「舰队级声明必须被运行域存储并被运行时消费」delta（本变更 `specs/shared-agent-workspace/spec.md`）。一条要求拆成两条（`--strict` 顶到 500 字上限）：存储/读面同形一条（`fleets.workspace` 与声明同形、不凭空补 `tenant`/`unit`、旧行读回 `null`），组合期消费一条（`descriptor.workspace.shared` + `workspaceSource`），另补「agent 单独声明照旧生效」场景。

  验证：`openspec validate land-fleet-workspace-shared-agent-declaration --strict` → `Change 'land-fleet-workspace-shared-agent-declaration' is valid`（rc=0）；delta 计 2 条 Requirement / 6 个 Scenario（`grep -c '^### Requirement:'` / `'^#### Scenario:'`）。
- [ ] 1.2 归档时把 delta 同步进 `openspec/specs/shared-agent-workspace/spec.md`。

  > 不手抄：`openspec archive` 会把 delta 套进正本，手抄一遍会让归档再套一次、产出重复 requirement；且 `openspec/specs/` 不在本变更写域。留给归档轮执行 `openspec archive land-fleet-workspace-shared-agent-declaration --yes`。
- [x] 1.3 让运行域发出的字段名与 delta 一致：`lib/agent-serving.js` 的组合记录以 `workspaceSource` 为契约名发出（原 `sharedSource` 留作同值兼容别名——现有断言读它、且那个测试文件不在本变更写域内），优先级判定抽成纯函数 `resolveSharedWorkspace()`，`enabled` 仍是唯一触发器。

  验证：`node --test test/fleet-workspace-on-run-domain.test.mjs` → 9/9 pass（含 convergence 用例读 `workspace.sharedSource`、`workspaceSource` 契约名断言、tenant 派生与 `sharedClaimPlan` 认领计划用例）；纯函数探针 `node --input-type=module -e '...'` 四场景：fleet-only → `workspaceSource:"fleet"`、agent 覆盖 → `"agent"`、agent 单独 → `"agent"`、未声明 → `descriptor.workspace === undefined`（契约名与兼容别名同值）。

## 2. 验收

- [x] 2.1 `openspec validate land-fleet-workspace-shared-agent-declaration --strict` 绿。

  验证：2026-12-12/13 复跑 → `Change 'land-fleet-workspace-shared-agent-declaration' is valid`，`RC=0`；openspec 根 `openspec context --json` = 本仓（`role: openspec_root`）。
- [ ] 2.2 真机/组合级判据沿用 `fleet-workspace-convergence`「收敛必须可判」：比较运行时实际目录，而非库里的声明值。

  > BLOCKED(needs-environment)：本工作树有 `node_modules`，单测能跑（2026-12-12 实测 `node --test test/fleet-workspace-on-run-domain.test.mjs` 6/6 pass），但那两条断言读的是**计算出的落点**（`spec.dataDir`），不是「运行时实际目录」——本机没有真 runner、没有 `/srv/shared` 这个盘、也没有 workspace 服务，量不到 materialized dataDir 与声明盘根的 diff。
  > 解除条件：一台装好依赖的真 runner / CI 仓（`node --test test/fleet-workspace-on-run-domain.test.mjs` 只是回归，不算收敛判据），在其上按 `fleet-workspace-convergence`「收敛必须可判」diff 声明盘根与运行时实际 materialized dataDir。

## 3. 重派轮执行记录（2026-12-15，基线 8d11ce884）

- [x] 3.1 交付在基线复核：`lib/agent-serving.js:446` `resolveSharedWorkspace()` 纯函数（`enabled` 唯一触发器）、`:650/:655` 组合记录以 `workspaceSource` 契约名发出、`:660` `sharedSource` 同值兼容别名。五文件受影响测试：`node --test test/fleet-workspace-on-run-domain.test.mjs` → 9/9 pass；`node --test test/fleet-workspace-roundtrip.test.mjs test/fleet-turn-shared-workspace.test.mjs test/hosted-workspace.test.mjs test/facet-fleet-from-cast.test.mjs agent-runner/test/shared-claim-lifecycle.test.mjs` → 72 pass / 1 skip / 0 fail。
- [x] 3.2 纯函数四场景探针（`enabled` 契约，按真实形态传参）：fleet-only → `{"shared":{"root":"/srv/shared/fleet-A","tenant":"t1","unit":"f1"},"source":"fleet"}`；agent 覆盖（`enabled:true`）→ `source:"agent"` 且取 agent 值；agent 单独 → `source:"agent"`；未声明 → `null`（组合侧 `composeDescriptor` 未声明时 `descriptor.workspace === undefined`，不产空 `workspace.shared`）。第一轮探针曾传无 `enabled` 的裸 `{root}` 被正确丢弃——`enabled` 是唯一触发器，非缺陷。
- [x] 3.3 delta 第一条场景对拍：`test/fleet-workspace-on-run-domain.test.mjs:31` 旧行读回 `null`（断言原文「旧行必须是 null，不是 {}」）；`:223` 缺 owner 时 tenant 为空、绝不凭空补；cross-domain cast 用例覆盖「未携带回落模板 / null 显式清空」。
- 1.2 仍由归档轮执行 `openspec archive land-fleet-workspace-shared-agent-declaration --yes`（`openspec/specs/` 不在本变更写域）；2.2 仍 BLOCKED(needs-environment)，解除条件见上。
