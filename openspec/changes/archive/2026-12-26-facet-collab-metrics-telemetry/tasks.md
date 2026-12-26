# Tasks — facet-collab-metrics-telemetry

> 机器可读计划见 `tasks.yaml`。本轮无 token 不开波次，由 MainAgent 走 Tide 特殊流程自实现自验。

## 1. 遥测核心与存储

- [x] 1.1 新增 `lib/collab-context-access.js`：`collab_context_pack_access` DDL、记录构建、幂等 store、租户隔离 list、永不抛错的 safe recorder
- [x] 1.2 扩展 `lib/collab-metrics-store.js`：导入 access DDL、事件 refs/evidence、`loadMetricData` 读取 `contextPackAccess`

## 2. 指标与消费面

- [x] 2.1 `lib/collab-metrics.js`：预算合规率、加载率与北极星代理、标准引用扫描/解析/漂移
- [x] 2.2 接线 HTTP context（JSON/Markdown）、CLI narrative context、work-session 注入；记录失败不阻断

## 3. 测试、文档与收口

- [x] 3.1 核心测试追加 3 项、新增 PG access 测试、路由测试追加记录与失败不阻断
- [x] 3.2 蓝图 v8 新故事、指标目录 v5、docs 更新、OpenSpec 变更与 spec
- [x] 3.3 同步运行树、重启 broker、真实 HTTP/CLI/看板验证与截图，归档并写 `tide.changes`、推送 `gitee main`

## 4. 真实运行面证据（2026-12-26，Tide 特殊流程无 token 自实现自验）

- **测试**：`TIDE_ALLOW_PG_IN_TESTS=1 TIDE_PG_HOST=127.0.0.1 TIDE_PG_PORT=5432 TIDE_PG_USER=chengsishi TIDE_PG_DATABASE=facet node --test test/collab-metrics-core.test.mjs test/collab-metrics-pg.test.mjs test/collab-context-access-pg.test.mjs facet/work-narrative-routes.test.mjs test/work-narrative-context-pg.test.mjs facet/collab-metrics-routes.test.mjs facet/observability-html.test.mjs test/work-narrative-board-polling.test.mjs` 共 34 项全绿（core 10 / metrics PG 1 / access PG 1 / narrative routes 7 / narrative context PG 5 / metrics routes 3 / observability-html 5 / board-polling 2）；`npx biome check` 11 文件 0 error；work-session 注入路径在 `test/work-narrative-context-pg.test.mjs` 注入 fake access store 断言 source=work_session、format=injected、taskId=relay-doubao-acp/cdp。
- **静态校验**：`node scripts/check-product-blueprint.mjs product-blueprints/long-term-collaboration.yaml --strict` 通过（8 stories，version 8）；`openspec validate facet-collab-metrics-telemetry --strict` 通过。
- **真实运行树**：`/Users/chengsishi/finddata/paas-tide-local-wt` 已同步 O8 文件（新增 `lib/collab-context-access.js`，同步 `lib/collab-metrics.js`/`lib/collab-metrics-store.js`/`facet/narrative-routes.js`/`facet/cli/narrative-commands.mjs`/`docs/long-term-collaboration-metrics.yaml`/`product-blueprints/long-term-collaboration.yaml`，并对 runtime 版 `facet/index.js` 与 `facet/cli/work-session.mjs` 做最小接线）并重启 broker（pid 39815，`GET /api/health` → `{"ok":true,"service":"facet"}`）；`GET /api/collab-metrics/catalog` → catalog version 5 / metricSchemaVersion 1。
- **真实 HTTP context 遥测**：对 `work:steward-tide-watch` 以 `sessionId=o8-verify-20261226&taskId=o8-task-20261226&tenantId=default&role=agent&harness=doubao-acp&tokenBudget=1500` 调用 JSON 与 `format=md`（均 200）；JSON 响应 `contextAccess:{recorded:true,accessId:"cpa:22cd0821d4761e3b82e1a454"}`；PG `collab_context_pack_access` 实际两行：`cpa:22cd0821...`（json/http/estimated 1388/1500/trimmed=false/within=true）与 `cpa:ecfa1888...`（markdown/http），narrativeId/work:steward-tide-watch、actor owner@local、session/task 透传一致。
- **真实 CLI 遥测**：运行树 `facet narrative context --id work:steward-tide-watch --role agent --harness doubao-acp --token-budget 1500 --tenant-id default --session-id o8-cli-20261226` 退出 0，PG 新增 `cpa:ec0fff6bfdaaca6dba991573`（format=json、source=cli、session=o8-cli-20261226、tenant=default、within_budget=true、estimated 531）。
- **真实快照（窗口 24h，blueprint v8，catalog v5）**：`GET /api/collab-metrics?window=24h&tenantId=default&generation=o8v1&profileId=system-default&profileVersion=v1&harness=all&role=all` → summary 35 指标 / present 26 / missing 9（O7 同窗口为 present 20 / missing 15），sourceCounts.contextPackAccess=3：
  - `context_budget_compliance_rate` = 1（3/3，sourceCounts withinBudget=3/overBudget=0/trimmed=0，status=ok/available）；
  - `context_pack_load_rate` = 0.4（2/5，taskSessions=3/loadedSessions=2/linkedLoads=0/unlinkedLoads=2/qualifiedSessions=5，status=partial/proxy_source）；
  - `north_star_continuation_success_rate` = 0（0/2，accesses=3/handoffOpportunities=2/successes=0/traceable=0，status=partial/proxy_source，24h note 生效）；
  - `standard_reference_resolution_rate` = 0.991266（681/687，narrativeRefs=0/eventRefs=687/contextPackRefs=0，drift=6）；
  - `standard_drift_count` = 6（sourceCounts.drift=6，driftSamples 显示 `spec:collab-standards` 的 `runtime-smoke-v2`/`runtime-smoke-v3` 非 active 版本，reason=non_active_version）；
  - 其余 9 项缺失均是与本 change 无关的显式缺失源（goal rounds/change phase events/token ledger/notification/audit incidents 等），未伪造 0。
- **对比与看板**：用同 24h 窗口 `o8v1` 与 `o8v2` generation 对比 → `cmpErr` 为空，页面显示回退 1 / 改善 1 / 小样本无判定 27；Chrome CDP 真实页面截图 `/Users/chengsishi/Doubao/chats/2026-12-25/new-chat-130/work-narratives-o8-telemetry.png`（1440×1540）：蓝图 v8、catalog v5、完整是、缺失 9、北极星 0.0%（0/2）、加载率 40.0%（2/5）、预算合规 100.0%（3/3）、标准解析率 99.1%（681/687）、标准漂移 6。
- **真实 PG**：facet 库 `collab_context_pack_access` 已有真实 HTTP JSON/Markdown/CLI 三源访问行；`collab_metric_snapshots` 已保存 o8v1/o8v2 快照可用 `/api/collab-metrics/compare?mode=generation&left=...&right=...` 读取。
