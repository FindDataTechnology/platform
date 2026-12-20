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

## 4. 复核轮执行记录（2026-12-20，基线 59e6e60c）

- [x] 4.1 基线复核：交付仍在（`lib/agent-serving.js:446` `resolveSharedWorkspace()`；`:650/:655` 组合记录发 `workspaceSource`；`:660` `sharedSource` 同值别名）。delta 计数仍为 2 条 Requirement / 6 个 Scenario；`openspec validate land-fleet-workspace-shared-agent-declaration --strict` → `Change 'land-fleet-workspace-shared-agent-declaration' is valid`（RC=0）。
- [x] 4.2 补负例并修出一个真实缺陷：「只有形状完整的声明才配开盘」这条判据此前没有负例（criterion-must-fire-on-real-data）。新增 `test/fleet-workspace-on-run-domain.test.mjs:265` 用例，喂真实形状的坏声明（`{root:""}` / `{root:"   "}` / `{root:42}` / 缺 root / 非对象 / `null`）。
  - **红**：修前 `{root:"   "}` 被当成声明通过——`descriptor.workspace.shared.root === "   "`，运行时 `dataDir` 会是一块名为三个空格的盘（`agent-runner/compose.js:428` 只判 `root` 真值、不 trim）。断言原文：`AssertionError: 坏声明 {"root":"   "} 不得开盘`。
  - **绿**：`lib/agent-serving.js:451-452`（舰队 root 先 trim 再判空）、`:477-478`（agent 级同判据）后用例转绿；同时用局部变异（把 `typeof fleetRoot === "string" && fleetRoot` 退成只判类型）复跑，用例再次红于 `坏声明 {"root":""} 不得开盘`，证明它不是恒绿断言。变异后按 sha256 逐字节还原（`4856a2b9…` 前后一致，`cmp` 无差异）。
  - 验证：`node --test test/fleet-workspace-on-run-domain.test.mjs` → 10/10 pass；`node --check lib/agent-serving.js` → OK。
- [x] 4.3 受影响五文件 + 探针复跑（逐文件单跑，未跑全量）：`test/fleet-workspace-roundtrip.test.mjs` 4/4、`test/fleet-turn-shared-workspace.test.mjs` 12/12、`test/hosted-workspace.test.mjs` 10/10、`test/facet-fleet-from-cast.test.mjs` 46/46、`agent-runner/test/shared-claim-lifecycle.test.mjs` 0 pass / 1 skip（skip 为该文件自带的既有跳过）；合计 82 pass / 1 skip / 0 fail。`node tmp/verify-land-fleet-ws-probe.mjs` → 8/8 PASS（S1–S6 + B1）。`node --test scripts/test-unit-shard-coverage.mjs` → 8/8（新用例在既有文件内，未动车道）。
- 本轮不动：2.2 仍 BLOCKED(needs-environment)（本机无真 runner / 无声明盘根可 diff，解除条件见上）；1.2 仍留给归档轮（`openspec/specs/` 不在本变更写域）。

## 5. 实施轮执行记录（2026-12-20，基线 c7084a62）

- [x] 5.1 基线归位（先证后改）：本工作树 checkout 在 `main`（`6e4e907ae`），而声明的基线 `c7084a62` 是 `drive/land-fleet-workspace-shared-agent-declaration` 的 tip；`main` 缺该分支两处交付（`e7a0c1915`、`5aa1ca164`）。证据：`git rev-list --left-right --count main...drive/…` → `61 58`；`git log --oneline main -- lib/agent-serving.js` 只有 `9286ca4b2`，而该分支另有两条。结果：`lib/agent-serving.js` 与 `test/fleet-workspace-on-run-domain.test.mjs` 在 `main` 上是**旧版**（测试 307 行 vs 基线 1399 行），若按 `main` 现有内容提交会把基线的收敛判据（turn/runner 同目录、旧行 fail-closed）整段回退。本轮按基线内容归位这两个文件，再在其上补本轮修复。
- [x] 5.2 修出一条真实缺陷：列表读面丢声明。`server/routes/fleets.js:4809` 的 `GET /api/fleets` 逐字段拼行，缺 `workspace`，舰队声明在列表面被静默丢掉（detail/getFleet 有、列表没有）。
  - **红**：`node --test test/fleet-workspace-on-run-domain.test.mjs` → 28 pass / 1 fail，`AssertionError: HTTP 列表读面：workspace 与声明同形（root 原样、members 不丢）`，actual `undefined`（test:1243）。
  - **绿**：补 `workspace: fleet.workspace ?? null` 后同一文件 29/29 pass。
- [x] 5.3 补负例并修出第二条缺陷：agent 级空白 root 开盘（criterion-must-fire-on-real-data）。基线 `lib/agent-serving.js:482` 只判 `typeof root === "string" && root`、不 trim，而 `agent-runner/compose.js:428` 只判真值——`{root:"   "}` 会落一块名为三个空格的盘。
  - 新增 `test/fleet-workspace-on-run-domain.test.mjs:1408` 用例，喂真实形状的坏声明（舰队 `{root:""}` / `{root:"   "}` / `{root:42}` / 缺 root / 非对象 / `null`，agent 空白 root / 缺 root），并钉住「合法夹空白 root 去空白后照旧生效」。
  - **红**：修前 → `AssertionError: agent 空白 root 不得开盘（否则 compose.js 落一块名为三个空格的盘）`（pass 0 / fail 1）。
  - **绿**：`lib/agent-serving.js:484-486`（agent root 先 trim 再判空）后 `node --test test/fleet-workspace-on-run-domain.test.mjs` → 30/30 pass；`node --check lib/agent-serving.js` → OK。
  - **变异证红**：把 `:484` 的 `.trim()` 退掉复跑，同一断言再红（pass 0 / fail 1）；按 sha256 逐字节还原（`095e8754…` 前后一致，`cmp` 无差异）。
- [x] 5.4 受影响单文件复跑（逐文件单跑，未跑全量）：`test/fleet-workspace-on-run-domain.test.mjs` 30/30、`test/fleet-workspace-roundtrip.test.mjs` 4/4、`test/fleet-turn-shared-workspace.test.mjs` 12/12、`test/hosted-workspace.test.mjs` 10/10、`test/facet-fleet-from-cast.test.mjs` 46/46、`agent-runner/test/shared-claim-lifecycle.test.mjs` 0 pass / 1 skip（该文件自带的既有跳过）。合计 102 pass / 1 skip / 0 fail。`node tmp/verify-land-fleet-ws-probe.mjs` → 8/8 PASS；`node --test scripts/test-unit-shard-coverage.mjs` → 8/8（本轮只改既有文件，未动车道）；`node --check server/routes/fleets.js` → OK。
- [x] 5.5 规格面复核：`openspec validate land-fleet-workspace-shared-agent-declaration --strict` → `Change 'land-fleet-workspace-shared-agent-declaration' is valid`（RC=0）；delta 仍 2 条 Requirement / 6 个 Scenario。
- 2.2 仍 BLOCKED(needs-environment)：本机无真 runner、无声明盘根可 diff，只能验到「计算出的落点」（`test/...:1281` legacy-parity 用例已把 turn 路径与 runner 路径对齐到同一 `root`）。解除条件：一台装好依赖的真 runner / CI，在其上 diff 声明盘根与运行时实际 materialized dataDir。1.2 仍由归档轮执行。

