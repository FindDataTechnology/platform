# land-fleet-workspace-shared-agent-declaration — Tasks

## 1. 补 delta

- [x] 1.1 在根 `openspec` 为 `shared-agent-workspace` 补「舰队级声明必须被运行域存储并被运行时消费」delta（本变更 `specs/shared-agent-workspace/spec.md`）。一条要求拆成两条（`--strict` 顶到 500 字上限）：存储/读面同形一条（`fleets.workspace` 与声明同形、不凭空补 `tenant`/`unit`、旧行读回 `null`），组合期消费一条（`descriptor.workspace.shared` + `workspaceSource`），另补「agent 单独声明照旧生效」场景。

  验证：`openspec validate land-fleet-workspace-shared-agent-declaration --strict` → `Change 'land-fleet-workspace-shared-agent-declaration' is valid`（rc=0）；delta 计 2 条 Requirement / 6 个 Scenario（`grep -c '^### Requirement:'` / `'^#### Scenario:'`）。
- [ ] 1.2 归档时把 delta 同步进 `openspec/specs/shared-agent-workspace/spec.md`。

  > 不手抄：`openspec archive` 会把 delta 套进正本，手抄一遍会让归档再套一次、产出重复 requirement；且 `openspec/specs/` 不在本变更写域。留给归档轮执行 `openspec archive land-fleet-workspace-shared-agent-declaration --yes`。
- [x] 1.3 让运行域发出的字段名与 delta 一致：`lib/agent-serving.js` 的组合记录以 `workspaceSource` 为契约名发出（原 `sharedSource` 留作同值兼容别名——现有断言读它、且那个测试文件不在本变更写域内），优先级判定抽成纯函数 `resolveSharedWorkspace()`，`enabled` 仍是唯一触发器。

  验证：`node --test test/fleet-workspace-on-run-domain.test.mjs` → **11/11 pass**（该文件当前状态，见 §6.4；本节早先记的 9/9 是当时的文件规模）。含 convergence 用例读 `workspace.sharedSource`、`workspaceSource` 契约名断言、tenant 派生、`sharedClaimPlan` 认领计划，外加 §6.2/§6.3 两条读面与形状判据用例。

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

## 6. 实施轮执行记录（2026-12-20，基线 10b0604993 = origin/main）

- [x] 6.1 基线事实先证后改（不动别人的分支）：本工作树 `HEAD == origin/main == 10b0604993`（`git rev-list --left-right --count HEAD...origin/main` → `0 0`）。远端车道分支 `origin/drive/land-fleet-workspace-shared-agent-declaration` 比本基线多 **68 个交付提交**（`git rev-list --left-right --count` → `125 68`），其 tip `aec603a864` 已含 §4/§5 描述的两处修复（`git show aec603a864:lib/agent-serving.js | grep -c rawFleetRoot` = 2；同 commit 测试文件 `grep -c 不得开盘` = 3）。
  - **后果（须主理人裁决，本岗不合并）**：`main` 上的本 `tasks.md` §4.2/§5.2/§5.3 描述了 `:451-452`/`:484-486` 的 trim 与列表读面的 `workspace: fleet.workspace ?? null`，但**这些代码不在本基线的任何提交里**（`git show HEAD:lib/agent-serving.js | grep -c rawFleetRoot` = 0；`git show HEAD:server/routes/fleets.js | grep -c 'workspace: fleet.workspace'` = 0）。即：prose 在 main、代码只在车道分支 —— `git log --all -S rawFleetRoot -- lib/agent-serving.js` 只命中 `e7a0c1915d`（lane），`-S 不得开盘` 只命中 `c5f05de5e0`/`aec603a864`（lane）。本轮按**本基线**重落同样两处，取 lane 已证成的同一修法（同一字段、同一 trim 判据），不自行改基线。
- [x] 6.2 修出第一条真实缺陷：列表读面丢声明。`server/routes/fleets.js:4810` 的 `GET /api/fleets` 逐字段拼行、无 `workspace`，舰队声明在列表读面静默消失（detail/`getFleet` 有、列表没有）——正撞 delta「读面透传 / 读回同形」。
  - **红**：`node --test test/fleet-workspace-on-run-domain.test.mjs` → 9 pass / **2 fail**；`AssertionError [ERR_ASSERTION]`，`actual: undefined`，`expected: { root: '/srv/disk', members: [ 'm1', 'm2' ] }`（test:280）。
  - **绿**：补 `server/routes/fleets.js:4810` `workspace: fleet.workspace ?? null`（同处注释：列表也是读面、`tenant`/`unit` 是组合期派生不得在此凭空补、未声明读回 `null`）。
  - **变异证红**：把该行删掉复跑 → 同一断言再红（`列表读面必须透传与声明同形的 workspace（root 原样、members 不丢）`，10 pass / 1 fail）；`cmp` 逐字节还原，sha256 `31e65a7d…` 前后一致。
- [x] 6.3 修出第二条真实缺陷：空白 root 开盘（criterion-must-fire-on-real-data）。`lib/agent-serving.js` 的 `resolveSharedWorkspace()` 自述「only a well-formed object with a non-empty string root is a declaration」，但舰队级只判 `typeof fleetRoot === "string" && fleetRoot`、agent 级只判 `&& agentShared.root`，都不 trim；而唯一开盘守卫 `agent-runner/compose.js:428-430` 是 `if (root)`——`{root:"   "}` 通过真值判断，`dataDir` 落一块名为三个空格的盘。agent 级 `serving.workspace.shared` **不经** `lib/pack-manifest.js::validateWorkspace`（`WORKSPACE_KEYS = ["enabled","quotaMb"]`，`shared` 是 unknown key），只由 `composeDescriptor` 兜底——所以这是运行时真实可达形状，不是构造出来的。
  - 新增 `test/fleet-workspace-on-run-domain.test.mjs:298` 用例：舰队级 `{root:""}` / `{root:"   "}` / `{root:"\t\n"}` / `{root:42}` / `{root:null}` / `{}` / `"not-an-object"` / `null`，agent 级 `{root:""}` / `{root:"   "}` / `{root:42}` / `{}` / `null`，并钉住「合法盘根夹空白 trim 后照旧生效」。
  - **红**：修前 → `AssertionError: 坏声明 {"root":"   "} 不得开盘`，actual `{ enabled: true, shared: { root: '   ', tenant: 'o@x', unit: 'f1' }, workspaceSource: 'fleet', sharedSource: 'fleet' }`（test:311）。
  - **绿**：`lib/agent-serving.js:453-454`（`rawFleetRoot` → `trim()` → 空即无声明）、`:480`（agent 级同判据、`root: agentRoot`）后 11/11 pass；`node --check lib/agent-serving.js` OK。
  - **变异证红**：把 `:454` 的 `.trim()` 退成裸字符串复跑 → 同一断言再红（`坏声明 {"root":"   "} 不得开盘`，10 pass / 1 fail）；`cmp` 逐字节还原，sha256 `919e1454…` 前后一致。
- [x] 6.4 受影响单文件复跑（逐文件单跑，**未跑全量**）：`test/fleet-workspace-on-run-domain.test.mjs` 11/11、`test/fleet-workspace-roundtrip.test.mjs` 4/4、`test/fleet-turn-shared-workspace.test.mjs` 12/12、`test/hosted-workspace.test.mjs` 10/10、`test/facet-fleet-from-cast.test.mjs` 46/46、`agent-runner/test/shared-claim-lifecycle.test.mjs` 0 pass / 1 skip（该文件自带的既有跳过）。因 6.2 动了共享列表投影，加跑挂 `createFleetRoutes` 的邻居：`test/trial-residue-filter.test.mjs` 2/2、`test/fleets-room-decision-route.test.mjs` 3/3、`test/fleets-overview-coverage.test.mjs` 3/3、`test/fleet-promotion-running-state.test.mjs` 3/3、`test/acp-report-lands-rows.test.mjs` 5/5、`test/fleets-overview-owner-identity.test.mjs` 4/4、`test/fleet-service-write-allowlist.test.mjs` 7/7。合计 **107 pass / 1 skip / 0 fail**。
- [x] 6.5 探针补两场并复跑：`tmp/verify-land-fleet-ws-probe.mjs` 新增 `S7`（真 express 路由 + 真 sqlite 文件 + 真 HTTP `GET /api/fleets`，断言列表读面同形、不凭空补 `tenant`/`unit`、未声明为 `null`）与 `S8`（坏声明形态两级都丢弃、合法盘根 trim 后照旧）。`node tmp/verify-land-fleet-ws-probe.mjs` → **10/10 PASS**（S1–S8 + B1；其中 S5/S6 仍与基线 `3a6976f` 逐字节相同 —— 证明 trim 对合法声明是空操作）。
- [x] 6.6 规格面与车道面：`openspec validate land-fleet-workspace-shared-agent-declaration --strict` → `Change 'land-fleet-workspace-shared-agent-declaration' is valid`（RC=0）；delta `grep -c '^### Requirement:'` = 2、`'^#### Scenario:'` = 6。`node --test scripts/test-unit-shard-coverage.mjs` → 8/8（本轮只在既有测试文件内加用例，未新增文件、未动 `UNIT_DIRS`）。
- 未勾：**1.2** 留给归档轮（`openspec/specs/` 不在本变更写域，手抄会让归档再套一次）；**2.2** 仍 BLOCKED(needs-environment)——本机无真 runner、无声明盘根可 diff，解除条件见 §2。

## 7. 实施轮执行记录（2026-12-20，基线 6a0ccd7da8 = origin/main 已并入车道）

- [x] 7.1 基线复核（先证后改）：本工作树 `HEAD = 6a0ccd7da8`（`Merge remote-tracking branch 'origin/main' into drive/land-fleet-workspace-shared-agent-declaration`），§5/§6 描述的两处修复在本基线已有：`lib/agent-serving.js:453-454`（`rawFleetRoot` → `trim()`）、`:480` 附近 agent 级同判据、`server/routes/fleets.js:4810`（`workspace: fleet.workspace ?? null`）；`test/fleet-workspace-on-run-domain.test.mjs` 起跑 11/11 pass，`node tmp/verify-land-fleet-ws-probe.mjs` → 10/10 PASS。故本轮不重复落旧修，改找未覆盖的一环。
- [x] 7.2 修出第三条真实缺陷：**同一块盘上两个租约命名空间**。tenant 是租约**命名空间**（`/v1/tenants/<tenant>/claim/<unit>`），而派生规则只有一处 `lib/agent-serving.js::normalizeWorkspaceTenant`（trim+lower，注释自述「both claim paths must agree on」）。舰队级走它；agent 级声明却把部署者手写的 tenant **原样**下发：
  - **红**：新增 `test/fleet-workspace-on-run-domain.test.mjs:236` 用例，喂真实形状的手写声明 `shared: {root:"/srv/shared", tenant:"  Owner@Example.COM "}` → `AssertionError: agent 级 tenant 必须走同一归一（trim+lower），不得把名片写法原样下发`，actual `'  Owner@Example.COM '` / expected `'owner@example.com'`（12 条里 11 pass / 1 fail）。同一份声明的 runner 认领键为 `tenant:"Owner@Example.COM"`，而 cell turn 路径（`server/fleet-shared-workspace.js` 用 `fleet.ownerEmail.trim().toLowerCase()`）在同一 root 上认 `owner@example.com`——两人各自都以为自己持锁，撞「并发认领只有一个成功」。
  - **绿**：`lib/agent-serving.js:492`（agent 分支 `tenant: normalizeWorkspaceTenant(agentShared.tenant)`，`:483-491` 是同处注释；空白归一后仍是空白，runner 照旧 `refuse`）→ 该文件 **12/12 pass**；`node --check lib/agent-serving.js` → OK。
  - 用例同时钉住「舰队级派生 tenant 与 agent 级同值声明必须是同一个认领键」与「空白 tenant 归一后仍判缺失（配服务即拒写）」，不是只断言一个字符串。
- [x] 7.3 探针补一场并复跑：`tmp/verify-land-fleet-ws-probe.mjs` 新增 `S9`（agent 级手写 tenant → `sharedClaimPlan` 的 `tenant` = `owner@example.com`，与舰队级派生同键；空白仍 `refuse`）。`node tmp/verify-land-fleet-ws-probe.mjs` → **11/11 PASS**（S1–S9 + B1），其中 S5/S6 仍与基线 `3a6976f` 逐字节相同（归一对手写小写照旧是空操作）。
- [x] 7.4 受影响单文件复跑（逐文件单跑，**未跑全量**）：`test/fleet-workspace-on-run-domain.test.mjs` 12/12、`test/fleet-workspace-roundtrip.test.mjs` 4/4、`test/fleet-turn-shared-workspace.test.mjs` 12/12、`test/hosted-workspace.test.mjs` 10/10、`test/facet-fleet-from-cast.test.mjs` 46/46、`agent-runner/test/shared-claim-lifecycle.test.mjs` 0 pass / 1 skip（该文件自带的既有跳过）、`agent-runner/test/workspace.test.mjs` 1/1、`scripts/test-agent-serving.mjs` 79/79、`test/compose-resident-view.test.mjs` 4/4。合计 **168 pass / 1 skip / 0 fail**。
- [x] 7.5 闸与规格面：`node --test scripts/test-unit-shard-coverage.mjs` → 8/8（本轮只在既有测试文件内加用例，未新增文件、未动 `UNIT_DIRS`）；`openspec context --json` → 根为本工作树（`role: openspec_root`）；`openspec validate land-fleet-workspace-shared-agent-declaration --strict` → `Change 'land-fleet-workspace-shared-agent-declaration' is valid`（RC=0）；delta 仍 2 条 Requirement / 6 个 Scenario。
- 未勾：**1.2** 留给归档轮；**2.2** 仍 BLOCKED(needs-environment)——本机无真 runner、无 `/srv/shared` 声明盘根可 diff，只能验到「计算出的落点」，解除条件见 §2。




## 8. 实施轮执行记录（2026-12-21，基线 5f430f9607 = origin/main 已并入车道）

- [x] 8.1 基线复核（先证后改）：本工作树 `HEAD = 5f430f9607`（`Merge remote-tracking branch 'origin/main' into drive/land-fleet-workspace-shared-agent-declaration`）。§6/§7 的交付在基线里：`lib/agent-serving.js:495` 舰队 arm `unit`、`:509-512` agent arm 的 trim + tenant 归一、`server/routes/fleets.js:4810` 列表读面 `workspace: fleet.workspace ?? null`。起跑 `node --test test/fleet-workspace-on-run-domain.test.mjs` → 13/13 pass，`node tmp/verify-land-fleet-ws-probe.mjs` → 11/11 PASS。故本轮不重落旧修，改找未覆盖的一环：**租约键 `unit` 仍按 agent 身份分叉**。
- [x] 8.2 修出第四条真实缺陷：同一块盘两个认领键（`unit` 不是盘的函数）。认领键是 `/v1/tenants/<tenant>/claim/<unit>`；`tenant` 已在 §7 归一到一处，`unit` 没有。`resolveSharedWorkspace` 的 agent 级 arm 在声明没写 `unit` 时**不发这个键**（`...(typeof agentShared.unit === "string" ? { unit } : {})`），而 `agent-runner/compose.js:439` 兜底是 `descriptor.workspace.shared.unit || descriptor.agentId || agentKey`——于是同一块盘上的两个人各持一把锁：
  - 队友 A（只有舰队声明）→ `unit = fleetId`；队友 B（同根 agent 级声明，部署者只写 `root`+`tenant`，`unit` 是内部租约键、声明面从没要求填）→ `unit = agentId`。两人 root/tenant 相同、unit 不同 ⇒ **各自都以为自己持锁**，同一目录并发写无互斥（正是 `shared-agent-workspace`「写入以认领租约为前提」要挡的那件事）。
  - 反向也坏：两支无关的队若都落了 `unit` 常量（`lib/agent-serving.js` 旧兜底 `|| "fleet"`，桌面席位加载声明时没有 `fleetId`），两块不同的盘会挤在**一个** unit 上，互不阻塞的两块盘互相阻塞。
  - **红**：新增 `test/fleet-workspace-on-run-domain.test.mjs:460` 用例，走真实链路（`composeDescriptor` → `materializeAgentHome` → `sharedClaimPlan`）比对认领键，不比对中间变量 → `AssertionError: 同一块盘只能有一个 unit——否则两人各自以为自己持锁`（14 条里 13 pass / 1 fail）。
  - **绿**：`lib/agent-serving.js:461` 新增纯函数 `deriveSharedWorkspaceUnit(root)`（`ws-` + `sha256(path.resolve(root))` 前 16 位；只吃盘根，agent 身份进不来）、`:495` 舰队 arm 去掉常量兜底、`:511-512` agent arm 恒发 `unit`（声明写了就用，同盘沿用舰队的键，自己的盘按盘根派生）；`agent-runner/compose.js:439` 与 `:1021` 的兜底从 `agentId/agentKey` 换成同一个 `deriveSharedWorkspaceUnit`（单成员与同宿多成员两条路径同一规则）。→ 14/14 pass；`node --check lib/agent-serving.js` / `agent-runner/compose.js` → OK。
  - **变异证红**：把两处改动回退到原状（agent arm 改回条件性发键、compose 兜底改回 `descriptor.agentId || agentKey`）复跑 → 同一断言再红（13 pass / 1 fail）；按 sha256 逐字节还原（`lib/agent-serving.js` `c6dcfb9d…`、`agent-runner/compose.js` `6e5e2fe0…` 前后一致，`cmp` 无差异），还原后 14/14。
- [x] 8.3 探针补一场并修订一场：`tmp/verify-land-fleet-ws-probe.mjs` 新增 `S10`（真 `composeDescriptor` + 真 `materializeAgentHome` + 真 `sharedClaimPlan`：同盘两人同键、两名独立 agent 同盘同键、不同盘不同键、unit 不等于 agent 身份）；`S5` 从「与基线 3a6976f 逐字节相同」改为「**除 `shared.unit` 外**逐字节相同 + unit 由盘根派生」——agent 级声明现在恒发租约键，逐字节相同这句话已不成立，写清楚而不是留着让读者误判。`node tmp/verify-land-fleet-ws-probe.mjs` → **12/12 PASS**（S1–S10 + B1）。
- [x] 8.4 受影响单文件复跑（逐文件单跑，**未跑全量**）：`test/fleet-workspace-on-run-domain.test.mjs` 14/14、`test/fleet-workspace-roundtrip.test.mjs` 4/4、`test/fleet-turn-shared-workspace.test.mjs` 12/12、`test/hosted-workspace.test.mjs` 10/10、`test/facet-fleet-from-cast.test.mjs` 46/46、`agent-runner/test/shared-claim-lifecycle.test.mjs` 0 pass / 1 skip（该文件自带的既有跳过，需 fd_workspace_mcp）、`agent-runner/test/workspace.test.mjs` 1/1、`test/compose-resident-view.test.mjs` 4/4、`scripts/test-agent-serving.mjs` 79 pass / 0 fail。合计 **170 pass / 1 skip / 0 fail**。
- [x] 8.5 闸与规格面：`node --test scripts/test-unit-shard-coverage.mjs` → 8/8（只在既有文件内加用例，未新增文件、未动 `UNIT_DIRS`）；`openspec validate land-fleet-workspace-shared-agent-declaration --strict` → `Change 'land-fleet-workspace-shared-agent-declaration' is valid`（RC=0）；delta 仍 2 条 Requirement / 6 个 Scenario。
- [!] 8.6 对 proposal「Impact」的一处偏差，须主理人知悉（不自行改提案）：proposal 写「`agent-runner/compose.js` 的 sharedWorkspace 分支均已存在，本变更不改其行为」。本轮为让 `unit` 成为盘的函数，改了该分支的兜底键（`agentId/agentKey` → 盘根派生）并给 agent 级 arm 恒发 `unit`。理由：`unit` 是 delta 点名的 `descriptor.workspace.shared = {root, tenant, unit}` 的一员，而唯一真正认领的是 runner，只修 `lib/agent-serving.js` 会把手写/旧注册表条目留在「按 agent 身份分键」上。行为差集只有一条：agent 级声明（未写 `unit`）此前没有租约键、runner 退回 agent 身份，现在键由盘根派生——**同一块盘的认领键变了**（旧 claim 不会自动迁移，renew 会以新键重新认领一次）。若主理人认为该偏差应另立 change，请打回本节，`lib/agent-serving.js` 的增量可原样回退。
- 未勾：**1.2** 留给归档轮（`openspec/specs/` 不在本变更写域）；**2.2** 仍 BLOCKED(needs-environment)——本机无真 runner、无声明盘根可 diff，只能验到「计算出的落点」，解除条件见 §2。

## 9. 实施轮执行记录（2026-12-21，基线 a535987bbf）

- [x] 9.1 基线复核（先证后改）：本工作树 `HEAD = a535987bbf`（`Merge origin/main into drive/land-fleet-workspace-shared-agent-declaration`），§6/§7/§8 的交付都在：`lib/agent-serving.js:474`（舰队 root trim）、`:512`（agent unit 恒发）、`server/routes/fleets.js:4810`（列表读面 `workspace: fleet.workspace ?? null`）、`agent-runner/compose.js:439/:1021`（`deriveSharedWorkspaceUnit` 兜底）。起跑 `node --test test/fleet-workspace-on-run-domain.test.mjs` → **14/14 pass**，`node tmp/verify-land-fleet-ws-probe.mjs` → **12/12 PASS**。故本轮不重落旧修，改找未覆盖的一环：**舰队级 arm 的租约键仍带身份**。
- [x] 9.2 修出第五条真实缺陷：舰队级 `unit` 是队名的函数，不是盘的函数（criterion-must-fire-on-real-data）。§8 把 agent 级 arm 的键改成了「盘的函数」，舰队级 arm 仍是 `unit: String(fleetWorkspace.unit || fleetId || deriveSharedWorkspaceUnit(fleetRoot))`——`fleetId` 是身份，而认领键是 `/v1/tenants/<tenant>/claim/<unit>`。同一位 owner 的同一块盘会拿到两个键，各持一把别人看不见的锁：
  - **红**：新增 `test/fleet-workspace-on-run-domain.test.mjs:495` 用例（走真实链路 `composeDescriptor` → `materializeAgentHome` → `sharedClaimPlan`，并调真 `resolveTurnFleetWorkspace`），喂真实形状：同一 root、两支舰队（`fleet_A`/`fleet_B`）→ `AssertionError: 同一块盘的两支舰队必须认同一个 unit——否则各以为自己持锁`，actual `'fleet_B'` / expected `'fleet_A'`（15 条里 14 pass / 1 fail）。
  - 同一断言族还钉住两条同类分叉：同一块盘的**桌面席位**（加载声明时没有 `fleetId`，§8 注释自己写着它只能按盘根派生）→ 键与舰队 runner 不同；**turn 路径** `server/fleet-shared-workspace.js` 取 `unit: fleetId` → 与 runner 必须同步，否则同一支队的 turn 与 runner 各锁一把。
  - **绿**：`lib/agent-serving.js:495-516`（`declaredFleetUnit` 去空白后为空即无声明，键 = `deriveSharedWorkspaceUnit(fleetRoot)`；`fleetId` 留在签名里但不再参与任何判定，附注说明原因）、`server/fleet-shared-workspace.js:78`（`unit: deriveSharedWorkspaceUnit(root)`）→ 该文件 **15/15 pass**；`node --check lib/agent-serving.js` / `server/fleet-shared-workspace.js` → OK。
  - **变异证红**：把 `:505` 的 `unit: declaredFleetUnit || deriveSharedWorkspaceUnit(fleetRoot)` 退回 `unit: String(fleetId || …)` 复跑 → 同一用例与 convergence 用例同时再红（13 pass / 2 fail，`同队成员必须落到同一 unit（且该键由盘根派生，不由队名）`）；按 sha256 逐字节还原（`lib/agent-serving.js` `278a3ffc…` 前后一致，`cmp` 无差异），还原后 15/15。
  - 探针独立复现：`node tmp/verify-land-fleet-ws-probe.mjs` 在改前 **11/12**（`FAIL S3 舰队声明驱动运行时落盘`，因其断言 `unit === row.id`）——探针不是被改绿才绿的。
- [x] 9.3 探针补一场并修订两处：新增 `S11`（同一 root 的两支舰队 / 桌面席位 / turn 路径与 runner，四者同一个 unit；`unit !== fleetId`；不同 root 不同 unit）；`S3` 的两处 `unit === row.id` 改成 `deriveSharedWorkspaceUnit(root)` 并注明「同队同一 unit」这条属性不变、变的是键的推导源。`node tmp/verify-land-fleet-ws-probe.mjs` → **13/13 PASS**（S1–S11 + B1）。
- [x] 9.4 受影响单文件复跑（逐文件单跑，**未跑全量**）：`test/fleet-workspace-on-run-domain.test.mjs` 15/15、`test/fleet-workspace-roundtrip.test.mjs` 4/4、`test/fleet-turn-shared-workspace.test.mjs` 12/12（其中两处 `unit === "fleet_1"` 改成派生键并加 `notEqual(fleetId)` 断言）、`test/hosted-workspace.test.mjs` 10/10、`test/facet-fleet-from-cast.test.mjs` 46/46、`agent-runner/test/shared-claim-lifecycle.test.mjs` 0 pass / 1 skip（该文件自带的既有跳过，需 fd_workspace_mcp）、`agent-runner/test/workspace.test.mjs` 1/1、`test/compose-resident-view.test.mjs` 4/4、`test/release-claims-on-cell-stop.test.mjs` 5/5（turn 路径的邻居）、`scripts/test-agent-serving.mjs` 79/79。合计 **176 pass / 1 skip / 0 fail**。
- [x] 9.5 闸与规格面：`node --test scripts/test-unit-shard-coverage.mjs` → 8/8（只在既有文件内加用例，未新增文件、未动 `UNIT_DIRS`）；`openspec validate land-fleet-workspace-shared-agent-declaration --strict` → `Change 'land-fleet-workspace-shared-agent-declaration' is valid`（RC=0）；delta 仍 2 条 Requirement / 6 个 Scenario。
- [!] 9.6 与 §8.6 同源的偏差扩大一处，须主理人知悉（不自行改提案）：proposal「Impact」写「本变更不改 `agent-runner/compose.js` 的 sharedWorkspace 分支行为」。本轮让舰队级 `unit` 也由盘根派生，因此 **turn 路径（`server/fleet-shared-workspace.js`）的认领键也变了**（`fleetId` → `deriveSharedWorkspaceUnit(root)`）。行为差集：同一块盘的认领键换了 —— **旧 claim 不会自动迁移**，下一次 turn 会以新键重新认领一次（期间旧键上的 claim 由其自身 heartbeat/release 收尾）。这是 §8.6 已登记的同一类后果（agent 级臂），本轮把它补到舰队级臂；若主理人认为应另立 change，请打回本节，两处增量（`lib/agent-serving.js:495-516`、`server/fleet-shared-workspace.js:73-78`）可原样回退。
- 未勾：**1.2** 仍留给归档轮——`openspec/specs/` 不在本变更写域（本轮可写面只有本 change 目录与上列代码/测试文件），手抄会让归档再套一次、产出重复 requirement。**2.2** 仍 BLOCKED(needs-environment)：本机无真 runner、无声明盘根可 diff，只能验到「计算出的落点」，解除条件见 §2。
