# Tasks: facet-capset-loop-surface

> 机器可读的任务来源是 `tasks.yaml`；本文件是人读投影 + 勾选进度。
>
> 执行说明（2026-12-25）：本轮无 token 开波次，MainAgent 在 worktree `facet-capset-formalize-20261225-wt`
> 直接手工实现 3 张卡并逐条跑 `tasks.yaml` 全部 14 条验收命令（全部 PASS），未派 Tide 卡、未建 wave、
> 未写入 task_ledger（如实说明，不伪造 done 行）。

## 1. 实现

- [x] 1.1 共享能力闭环库 + collector + 本体
  - 新增 `lib/capability-loop.js`（`capability-loop/1`）：`readCapabilityLoop` 与 `facet work` 同 root/space/store 解析，读同一 work book（tasks/evidence/ledger）+ `catalogFromPacksDir` + 内核 `capabilityAttribution`/`proposeCapabilityRevisions`；`capabilityLoopRound` 纯决策（有草稿才告警、草稿 id 集合不变静默、变化再 emit、dryRun 只打印）；`prevCapabilityLoopKeysOf` 解析上一拍 detail。
  - `facet/cli/capability-commands.mjs` 的 `attribute|propose` 改调 `readCapabilityLoop`（删除本地 `readWorkBook`/`createWorkStore`），输出字段与旧行为一致。
  - 新增 `lib/facet-capability-collector.js`：`capability-loop` collector（L4-outcome）发 6 个 `capability.*` 指标（snapshots / executions / acceptance_pass_rate（无执行 null）/ cost_misaligned / permission_excluded / proposals_draft）；读取失败抛错 → registry `status="error"` 且无 metrics（不写假 0）。
  - `lib/facet-metrics.js` 的 `builtinRegistry` 注册 `capabilityLoopCollector(opts.capability)`；`lib/facet-metric-ontology.js` 增实体 `capability_loop`（L4）、6 条 wired 指标、`measures` 关系（62 指标 / 7 实体 / 15 关系）。
  - 测试：新增 `lib/capability-loop.test.mjs`（4）、`lib/facet-capability-collector.test.mjs`（3）；更新 `lib/facet-metric-ontology.test.mjs`、`facet/cli/metrics-commands.test.mjs`、`lib/facet-platform-collector.test.mjs`（62 指标/7 collector）。
  - 证据：`loop-and-collector-suite-green`、`cli-loop-regression-green`、`capability-loop-wired-in-files` 全 PASS。
- [x] 1.2 HTTP 读面 + 看板面板
  - 新增 `facet/capability-routes.js`：`GET /api/capability/loop?days=N`（`clampCapabilityLoopDays` 1..90 默认 7），`resolveUser` 鉴权（匿名 401 不读库）、CORS 读头、`Cache-Control: no-store`；可读 200 展平 `{ok,schema:"capability-loop-api/1",days,since,until,root,space,backend,packsDir,packs,skipped,attribution,proposals}`；读不到 → 503 `{ok:false,error:"capability_loop_unreadable",detail}` 且无 attribution/proposals。
  - `facet/index.js` 引入并挂载 `registerCapabilityRoutes(app, { resolveUser })`。
  - `facet/web/public/observability.html` 新增「能力装配自迭代闭环（L4）」面板：6 KPI 卡 + 能力归因明细表 + 修订草稿列表（标注「人批 + 独立复核」）；fetch `api/capability/loop?days=7`，并入 `refreshAll()` 与 60s 定时器，失败落 `#caperr`。
  - 测试：新增 `facet/capability-routes.test.mjs`（5）、`facet/observability-html.test.mjs`（2）。
  - 证据：`route-and-dashboard-suite-green`、`route-and-panel-wired` 全 PASS。
- [x] 1.3 tide-drive 巡检接线
  - `scripts/tide-drive.mjs`：导入 `capabilityLoopRound/prevCapabilityLoopKeysOf/readCapabilityLoop`；导出 `CAPABILITY_LOOP_ALARM_KIND="drive.capability_loop_alarm"`、`capabilityLoopAlarmDetailOf`（只含草稿身份无时间）、`capabilityLoopEventSql`（sqlite `IS NOT` / PG `IS DISTINCT FROM ...::jsonb` 原子去重）、`capabilityLoopPatrol`（`read`/`query` 可注入，7 天窗口，`prevRows[0]` 恢复上一拍草稿集合）；`main()` 在 role-quality 巡检后 best-effort 调用，打印 `tide drive: capability-loop 修订草稿 → …` 并 emit 事件，失败只 `warn` 不中断本拍。
  - 测试：新增 `scripts/test-tide-capability-loop-wire.mjs`（4）。
  - 证据：`capability-loop-patrol-wire-green`、`patrol-in-drive-present` 全 PASS。

## 2. 评审与验证

- [x] 2.1 review（tide-reviewer 代审，MainAgent，2026-12-25，无 token 未派 review 卡）
  - 逐条对拍 spec 5 条 Requirement / 12 个 Scenario 与实现：共享 lib 单一实现（CLI 不再自开 store）；collector 6 指标与本体一致、错误隔离无假 0；路由 fail-closed（401/503 无展平伪造）；看板只读展示 + 错误提示；巡检只报告不自动应用、同集合去重、失败只 warn。
  - 证据：`openspec-strict-zero`、`spec-scenario-coverage`（5 req / 12 scenarios）、`all-loop-surface-tests-green` 全 PASS。
- [x] 2.2 verify（tide-verifier 代验，MainAgent，2026-12-25）
  - `real-work-book-loop-readout` PASS：真实 `~/.facet` work book（root 为家目录下 `.facet`、space=local、backend=sqlite、packs=16、snapshots=0、executions=0、proposals=0，如实报告真实台账暂无带快照结算记录）。
  - `real-work-book-collector-six-metrics` PASS：真实 work book 上 collector 发出 6 个指标。
  - `regression-green-verify` PASS；受影响测试全量回归 76 tests / 75 pass / 1 skip（既有 skip）/ 0 fail。
  - 蓝图 `product-blueprints/facet-capability-assembly.yaml` version 4 通过 `check-product-blueprint --strict`（6 stories）；`check-story-acceptance-decl` strict 通过；`check-product-blueprint changes --strict` 通过。