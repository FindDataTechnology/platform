# 任务：tide-runtime-truth

- [x] 1.1 `server/tide-gate-probes.js`：ci probe 三条件（无 remote ∧ 无 TIDE_CI_VERDICT_FILE ∧ 无 ci-snapshot）→ `{status:"not_applicable", reason:"no CI predicate source for a remote-less repo"}`；`server/tide-gate.js` 把 not_applicable 与 pass 同视为满意（verdict 计算处），读面写真名 — **verify**: 单测三例（无 remote→not_applicable 且整体可 pass；有 remote 但无 run→unknown 不变；有 verdict file→原路径）+ 旧测试全绿
  - 验证（2026-12-12，implementer）：`node --test server/tide-gate-ci-not-applicable.test.js` → **8/8 绿**：①无 remote→`ci=not_applicable`（reason 即上句原文）、`verdict=pass`、`missing=[]`、`inapplicable=["ci"]`；②有 remote 但无 run→`null` 不注入、gh 探针仍 `unknown`、gate `verdict=unknown`/`missing=["ci"]`；③有 verdict file→`null` 不注入、`ci=pass` 原路径。红对照：baseline `cebdc31c1` 的独立 worktree 跑同一测试文件 import 失败；旧 gate 行为脚本输出 `OLD verdict: unknown | ci: unknown | missing: ["ci"]`。
  - 旧测试：`node --test server/tide-gate.test.js server/tide-gate-probes.test.js` → **16/16 绿**（本机无 node_modules，依赖 better-sqlite3 的 `scripts/test-tide-gate-wire.mjs` / `test-tide-gate-settle.mjs` / `tide.test.mjs` 起不来 = 环境缺依赖，非本改动；全量交 CI）。
  - 落点：`server/tide-gate-probes.js`（`ciNotApplicableOf` 纯判定 / `gitRemoteNamesOf`（读不到 remote 返回 null，绝不猜"无 remote"）/ `buildCiNotApplicableProbe`（有任一判据来源返回 null 不注入））；`server/tide-gate.js`（check 保留 `not_applicable` 真名——不改写 pass 也不降格 unknown；verdict 算术仅对 `pass|not_applicable` 同视为满意；`missing` 不含 not_applicable，另出 `inapplicable`；`gateEvidenceComplete`/`assertMergeAllowed` 同步）；`scripts/tide-run-backlog.mjs`（无判据来源的卡注入该探针，其余卡 `gateProbes={}`，dispatch 原 github→snapshot 链不变）。
  - 跨簇待办（本簇文件白名单外，已报调度岗/主理人）：`lib/wave-ledger.js:1898` `allChecksPass = gate.checks.every(c => c.status === "pass")` 会把 ci=not_applicable 的 pass 卡留在 `ready`（不写 done）——G8 的"永远不能 done"要等该行按同一 satisfied 口径折叠；`server/tide-task-plan.js:470` `verifierGateEvidenceOf` 的 required 循环同样只认 `pass`，会让 `tide admit` 拒绝这类卡（保守拒绝，不是假绿）。
- [ ] 1.2 `scripts/tide-run-backlog.mjs`：gate 事件 detail 增 `codeOrigin`（source|bundle，判据同模块 URL） — **verify**: 单测断言事件 detail 含 codeOrigin 且值正确；真跑一次看台账事件
  - **BLOCKED(needs-environment + 跨簇)**：`task.gate` 事件的 `detail` 不在本簇可改文件里——它由 `server/tide-dispatch.js:397 gateEventDetail(gate, evidence, byRole)` 组装、`:692` 写入；`scripts/tide-run-backlog.mjs` 本身不写任何 `task.gate`（全文无 `recordTaskEvent` / `detail:` 写点，只经 `dispatchTask` 派发）。改 `tide-dispatch.js` 越出本簇白名单（允许面只有 `server/tide-gate*.js`、`scripts/tide-run-backlog.mjs`）。
  - 解除条件：①把 `server/tide-dispatch.js` 纳入该 change 的白名单（在 `gateEventDetail` 增 `codeOrigin`，判据沿用 `0be17687e` 的模块 URL 法：`import.meta.url` 是真 `scripts/` 文件→`source`，否则 `bundle`）；②在有真台账的机器上跑一次 `tide dispatch`/backlog，读 `task_events(kind='task.gate').detail.codeOrigin` 复核。
- [ ] 1.3 `openspec validate tide-runtime-truth --strict` + 归档 — **verify**: 退出码 0
  - 2026-12-12：`openspec validate tide-runtime-truth --strict` → **exit 0**（"Change 'tide-runtime-truth' is valid"；`.openspec.yaml` 的 `skip_specs` 生效）。未勾：归档须在合入后由主理人执行（本卡 1.2 仍 BLOCKED，现在归档会把未完成 change 搬进 archive）。

## 注意

- not_applicable **不得**静默升格 unknown 或 pass——读面三个词各自可辨（这是本 change 的判据核心）。
- 真 bundle 场景的 codeOrigin 判定在本机无法真跑（需重装全局包）——单测覆盖判定函数即可，真 bundle 记在 tide-runs-installed-bundle 卡。
