# 实施轮证据 — bl-land-fleet-workspace-shared-agent-declaration（2026-12-12）

基线 `e920769a37c364358ac8f5a153e4956cc6d463c6`（分支 `drive/land-fleet-wor`）。代码侧 1.3 已在基线内（`resolveSharedWorkspace`），本轮复跑验收 + 补证据，不改代码行为。

## 复跑

```
$ openspec validate land-fleet-workspace-shared-agent-declaration --strict
Change 'land-fleet-workspace-shared-agent-declaration' is valid        # RC=0

$ node --test test/fleet-workspace-on-run-domain.test.mjs
ℹ tests 6   ℹ pass 6   ℹ fail 0
  ✔ fleets.workspace round-trips; legacy NULL row reads null
  ✔ template accepts fleet.workspace; malformed is refused, absent is byte-identical
  ✔ provisioning lands the template's workspace on the fleet row
  ✔ convergence: fleet workspace → descriptor → materialized dataDir is the declared root
  ✔ cross-domain cast: request-body workspace overrides; absent falls back; null clears
  ✔ from-template handler wires req.body.workspace into provisionFleetFromTemplate
```

纯函数探针（`node --input-type=module -e`，无文件落盘）：

```
fleet-only       {"enabled":true,"shared":{"root":"/srv/shared","tenant":"","unit":"fleet_1"},"workspaceSource":"fleet","sharedSource":"fleet"}
agent-overrides  {"enabled":true,"shared":{"root":"/srv/agent","tenant":"t"},"workspaceSource":"agent","sharedSource":"agent"}
agent-alone      {"enabled":true,"shared":{"root":"/srv/solo"},"workspaceSource":"agent","sharedSource":"agent"}
none             null
disabled-agent-shared-ignored   null
```

读面同形（需求 1）由 `test/fleet-workspace-roundtrip.test.mjs` + `fleets-db.js:3533`（`row.workspace ? JSON.parse : null`）覆盖：旧行 `null`、不补 `tenant`/`unit`。

## 本轮发现（超出本簇写域，报回调度岗，未改）

### F1 认证链在「认领」这一环断掉（constraint ②）

`fleets.workspace` 只存 `{root, members}`（`server/fleet-template.js:70`、`fleets-db.js:3533`），没有 tenant；`resolveSharedWorkspace` 的舰队分支因此恒发出 `tenant: ""`（`lib/agent-serving.js:443`）→ `compose.js:429-434` 归一成 `""` → `manager.js:2191/2893` 的 `if (spec.sharedWorkspace && spec.sharedWorkspace.tenant)` 为假，**认领被静默跳过**：盘被 materialized，租约没拿。
同一份声明在 turn 路径用 `fleet.ownerEmail` 做 tenant（`server/fleet-shared-workspace.js:57`，缺失即 fail-closed）。两条路径对同一声明给出两种判法。
修法（跨文件，需另立 change 或在 `land-fleet-workspace-on-run-domain` 内补）：`composeDescriptor` 收 `fleetTenant`（由调用方给舰队 ownerEmail）并透传；`manager` 在 workspace 服务已配置而 tenant 为空时 fail-closed 而非跳过。

### F2 ACP harness 组合不吃 `workspace.shared`

`agent-runner/compose-acp.js:121-124` 只认 `descriptor.workspace.enabled`，恒把 dataDir 落在 `<workspace>/data`，完全不看 `shared`。舰队声明经 descriptor 到 ACP 通道的成员不会落声明盘。本变更 proposal 明确只对齐 `agent-runner/compose.js`，故按「不改其行为」处理，仅登记。

## 2.2 仍 BLOCKED(needs-environment)

单测断言的是计算出的 `spec.dataDir`，不是运行时实际目录。本机无真 runner、无声明盘、无 workspace 服务，收敛判据（diff 声明盘根 vs materialized dataDir）跑不了。
