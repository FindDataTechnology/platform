# 任务：mig61-task-flow-reassign

- [x] 1.1 reassign restart 夹具走 6.1 契约（6/7 → 7/7；断言意图保留）
  验证：`node --test scripts/test-task-flow-reassign.mjs` → tests 7 / pass 7 / fail 0。
  红绿对照（不改仓库，基线落 /tmp/rg-base 软链回仓）：`git show HEAD:scripts/...` 基线跑出 6/7，
  唯一红是 `reassign: attribution survives a restart verbatim`（`the card survives the restart`，
  卡在 :106 取不到 reloaded 记录）；修后同文件 7/7。改动只落在夹具的 boot/耐久面，
  `server/**` 与 `task-engine.js` 一行未动。
- [x] 2.1 review
  验证：`tide review-state bl-mig61-task-flow-reassign--2.1 --verdict pass --reasons "…" --as tide-reviewer`
  → `通过（可合这一段）· 第 1 轮 · reviewer=tide-reviewer`（本波次 taskId，2026-12-12 04:39 本机时区）。
  审点（逐条对源码，不认口述）：重启用「同一 FACET_ROOT 上第二次 FacetWorkCell」表达，对得上 6.1 契约
  (`task-engine.js:518-527` facetWorkCell 选项：`false` 才脱附、undefined 保留已附 cell；
  `:285-340` saveTasks 无 cell 即 no-op、有 cell 走 `writeChain.mutate`；`:292-303` `whenTasksPersisted()`
  → `writeChain.whenDrained()`；`server/facet-work-cell.js:1125-1132` `resetFacetWorkCell()` 真 close 并置空单例)。
  纯改写类（首条 + trail 末条）用 `facetWorkCell:false` 显式脱附，不跨用例继承 cell；DB-only 的 trail 首条不启引擎。
  断言是加强不是放宽：基线只断言 `stationId === "review"`，现新增 `reloaded.id === t.id`、整 `flow` deepEqual
  到 reassigned、`acceptance` 换成 `["b1"]`。红绿对照独立复跑（reviewer 自己跑，`/tmp/rg-reassign-baseline`
  放 `git show HEAD:scripts/test-task-flow-reassign.mjs`，软链回仓 `server/` 与 `task-engine.js`，未改仓库）：
  基线 6/7，唯一红 `reassign: attribution survives a restart verbatim` / `the card survives the restart`；
  现树同文件 7/7。`git diff` 仅夹具 `scripts/test-task-flow-reassign.mjs`，`server/**`、`task-engine.js` 零改动。
- [ ] 3.1 verify —— BLOCKED（未闭环，待 collector 提交 + CI 判事）
  判据重跑：`node --test scripts/test-task-flow-reassign.mjs` → tests 7 / pass 7 / fail 0。
  `node scripts/tide-regate.mjs bl-mig61-task-flow-reassign--3.1 --role verifier` →
  `verdict unknown (missing: ci)`；checks：`file-whitelist: pass — 1 path(s) outside derived scope`、
  `acceptance: pass`、`openspec: pass`、`ci: unknown — no CI run for commit dd911a41d yet (nor for its pushed base 77aa6ae64)`。
  证据落盘：`openspec/changes/mig61-task-flow-reassign/notes/verify-1797021595483.md`；台账 `task.gate` 事件 2026-12-11T20:39:55Z。
  `tide admit --change mig61-task-flow-reassign` → `不可合`，`缺失: 1.1:gate, 3.1:verify`，`证据来源: verify ← verify 任务行`。
  触 `verification-chain-must-reach-the-judge`（②）：链走到「工作区里有这段代码 + 本机 acceptance 绿」，
  没走到「CI 在 dd911a41d 上判过」这一环；unknown 永不算过。
  解除条件：collector 提交并推送 → CI 在该 sha 上跑绿 → 重跑 `tide-regate …--3.1 --role verifier` 落 pass → `tide admit` 复核。
