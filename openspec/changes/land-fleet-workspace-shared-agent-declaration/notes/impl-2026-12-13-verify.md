# 实施轮证据 — bl-land-fleet-workspace-shared-agent-declaration（2026-12-13）

基线 `46269d738ad56bbbce7650e0ffdf1759c1459592`（分支 `drive/land-fleet-wor`，波次 `backlog-1797101886060-pimx3g`）。

本轮为复验轮：代码改动（1.1 delta / 1.3 运行域字段名对齐 / compose+manager+local-agent-feed 的认领计划统一）
已在工作树内，本轮不新增代码行为，逐条复跑验收并修正 tasks.md 记录。

## 复跑

```
$ openspec validate land-fleet-workspace-shared-agent-declaration --strict
Change 'land-fleet-workspace-shared-agent-declaration' is valid        # RC=0

$ grep -c '^### Requirement:' openspec/changes/land-fleet-workspace-shared-agent-declaration/specs/shared-agent-workspace/spec.md
2
$ grep -c '^#### Scenario:' （同上）
6
```

```
$ node --test test/fleet-workspace-on-run-domain.test.mjs
ℹ tests 9   ℹ pass 9   ℹ fail 0
  ✔ fleets.workspace round-trips; legacy NULL row reads null
  ✔ template accepts fleet.workspace; malformed is refused, absent is byte-identical
  ✔ provisioning lands the template's workspace on the fleet row
  ✔ convergence: fleet workspace → descriptor → materialized dataDir is the declared root
  ✔ cross-domain cast: request-body workspace overrides; absent falls back; null clears
  ✔ from-template handler wires req.body.workspace into provisionFleetFromTemplate
  ✔ fleet tenant derives from the fleet owner, same derivation as the turn path
  ✔ agent-level declaration alone still drives the disk (no fleet declaration)
  ✔ shared claim plan: tenant → claim; missing tenant fails closed when a service is configured
```

纯函数探针 `resolveSharedWorkspace()` 四场景（`node --input-type=module -e '...'`）：

```
fleet-only:      {"ws":"fleet","alias":"fleet","root":"/srv/shared"}
agent-override:  {"ws":"agent","alias":"agent","root":"/srv/agent"}
agent-only:      {"ws":"agent","alias":"agent","root":"/srv/solo"}
no-decl:         {"workspace": undefined}    # descriptor.workspace 键缺席
pure-fn:         {"source":"fleet","shared":{"root":"/srv/shared","tenant":"","unit":"fleet_1"}}
```

契约名 `workspaceSource` 与兼容别名 `sharedSource` 同值，与 delta 一致。

## 受影响单文件测试（compose.js / manager.js / local-agent-feed.js 消费面）

```
node --test test/fleet-workspace-roundtrip.test.mjs          → 4/4 pass
node --test test/fleet-turn-shared-workspace.test.mjs       → 12/12 pass（turn 路径同一份 tenant 派生）
node --test test/hosted-workspace.test.mjs                  → 10/10 pass
node --test test/facet-fleet-from-cast.test.mjs             → 46/46 pass
node --test agent-runner/test/shared-claim-lifecycle.test.mjs → 1 skip
  跳因：`python3 -c "import fd_workspace_mcp.service"` 非 0（本机未装 fd-workspace-service），
  测试自身的环境门跳过，非本轮改动引入。
```

## 验证器探针（真实判据，非 mock）

```
$ node tmp/verify-land-fleet-ws-probe.mjs
── summary: 8/8 PASS, 0 FAIL
  PASS S3 舰队声明驱动运行时落盘（real DB provisioner → compose → real FS）
  PASS S4 agent 级覆盖胜且 workspaceSource=agent
  PASS S4b 旧 tenant 不得盖过 owner；owner 缺失时 fail-closed 为空
  PASS B1 声明内无 tenant 不再被静默跳过：claim 而非跳过；无 owner 则 refuse 且不给租约键
  PASS S5 agent 单独声明照旧生效（与基线 3a6976f 逐字节相同）
  PASS S6 未声明不改变行为（descriptor 无 workspace 键）
```

## tasks.md 记录修正

- 1.1 验证注：Scenario 计数由「5」修正为「6」（实际 delta 为 2 Requirement / 6 Scenario）。
- 1.3 验证注：测试计数由「6/6」更新为「9/9」（新增 tenant 派生、agent 单独声明、sharedClaimPlan 三例）。
- 2.1 验证注：复跑日期补 2026-12-13。

## 未勾（保持）

- 1.2：归档轮 `openspec archive land-fleet-workspace-shared-agent-declaration --yes` 执行（本变更写域外）。
- 2.2：BLOCKED(needs-environment)——本机无真 runner / 无 `/srv/shared` 盘 / 无 workspace 服务，
  量不到运行时实际 materialized dataDir 与声明盘根的 diff；解除条件见 tasks.md。
