# 任务：mig61-task-flow-reassign

- [x] 1.1 reassign restart 夹具走 6.1 契约（6/7 → 7/7；断言意图保留）
  验证：`node --test scripts/test-task-flow-reassign.mjs` → tests 7 / pass 7 / fail 0。
  红绿对照（不改仓库，基线落 /tmp/rg-base 软链回仓）：`git show HEAD:scripts/...` 基线跑出 6/7，
  唯一红是 `reassign: attribution survives a restart verbatim`（`the card survives the restart`，
  卡在 :106 取不到 reloaded 记录）；修后同文件 7/7。改动只落在夹具的 boot/耐久面，
  `server/**` 与 `task-engine.js` 一行未动。
  收账第 2 轮补强（2026-12-12）：补 `detachEngine()`，与 `bootEngine` 同款「先 drain 写链再解绑」——
  第 7 条用例此前在 cell 仍附着时直接 re-init，fire-and-forget 的写可能落到 teardown 之后。
  断言与实现零改动，同文件复跑 tests 7 / pass 7 / fail 0；`git diff --check` 干净。
- [x] 2.1 review
  验证：`tide review-state bl-mig61-task-flow-reassign--2.1 --verdict pass --reasons "…" --as tide-reviewer`
  → `通过（可合这一段）· 第 1 轮 · reviewer=tide-reviewer`（本波次 taskId，2026-12-12 04:53 本机时区，收账轮重落）。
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
- [x] 3.1 verify（收账：卡片判据过；ci 未覆盖已披露，不冒充绿）
  判据重跑：`node --test scripts/test-task-flow-reassign.mjs` → tests 7 / pass 7 / fail 0
  （项目 node v26.13.0；sandbox 自带 node v20.20.2 跑同一文件 SIGSEGV，是运行时/原生模块 ABI 问题，与本改动无关）。
  `node scripts/tide-regate.mjs bl-mig61-task-flow-reassign--3.1 --role verifier --json` →
  `verdict unknown (missing: ci)`；checks：`file-whitelist: pass — 1 path(s) outside derived scope`（`.facet-acp-sessions.json`，只记录不阻塞）、
  `acceptance: pass`（verify-tests = command-succeeds）、`openspec: pass — valid`、
  `ci: unknown — no CI run for commit deb64bfd1 yet (nor for its pushed base de07f28a3)`。
  verify 结论：`tide review-state bl-mig61-task-flow-reassign--3.1 --verdict pass --as tide-verifier` →
  `通过（可合这一段）· 第 2 轮`；ci 缺口在 reasons 里逐条点名（F11 ci-only 环境门，不是 CI 绿）。
  证据落盘：`openspec/changes/mig61-task-flow-reassign/notes/verify-1797022439110.md`；台账 `task.gate` 事件 2026-12-11T20:53:59Z。
  最终树重判（2026-12-12 收账第 2 轮，夹具补 `detachEngine` 后）：同一 regate 命令 →
  `verdict unknown (missing: ci)`，`file-whitelist: pass`、`acceptance: pass`、`openspec: pass — valid`、
  `ci: unknown — no CI run for commit deb64bfd1 yet (nor for its pushed base de07f28a3)`；
  新证据 note `notes/verify-1797022695276.md`（untracked，随收编）。
  残余（不在本机完成）：ci 真绿仍需 collector 推送 deb64bfd1 → 公网 snapshot 的 CI 在该 sha 上跑过；
  1.1 卡 settle 后若 gate 仅缺 ci，`tide admit` 按 F11 降级为 env_gated_pending。
