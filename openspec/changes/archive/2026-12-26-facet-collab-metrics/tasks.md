# Tasks — facet-collab-metrics

> 机器可读计划见 `tasks.yaml`。本轮无 token 不开波次，由 MainAgent 走 Tide 特殊流程自实现自验。

## 1. 指标核心与 PG 存储

- [x] 1.1 实现 `lib/collab-metrics.js`：`collab-metric-snapshot/1` 目录校验、必填维度与 cohortKey、窗口解析、35 指标计算（缺失 null/分母 0 为 null/空数据源 count 0）、快照构建、比对与回归规则
- [x] 1.2 实现 `lib/collab-metrics-store.js`：共享 5432 facet 库 `collab_metric_snapshots` 幂等 upsert 与跨 schema 保留、`collab_metric_comparisons` 幂等审计、真实数据源 tenant 过滤、profile 解析

## 2. HTTP / CLI / 看板

- [x] 2.1 新增 `facet/collab-metrics-routes.js`、`facet/cli/collab-metrics-commands.mjs`，挂载 `facet/index.js` 与 `facet cli` early dispatch
- [x] 2.2 `observability.html` 长期协作指标面板（筛选/卡片/族摘要/35 指标表/cohort 对比/回退规则/显式 null 与错误）
- [x] 2.3 `/work-narratives` 头部长期协作指标入口、profile 新鲜度与待拍板数量提示

## 3. 测试、文档与收口

- [x] 3.1 新增 `test/collab-metrics-core.test.mjs`、`test/collab-metrics-pg.test.mjs`、`facet/collab-metrics-routes.test.mjs`、看板静态断言并回归叙事看板测试
- [x] 3.2 更新 `product-blueprints/long-term-collaboration.yaml`（story 挂 change、version 7）、`docs/long-term-collaboration-metrics.yaml`（catalog v4）、`.md`、`docs/work-narrative.md` P6、`openspec/specs/collab-metrics` 与 work-narrative spec
- [x] 3.3 同步运行树、重启 broker、真实 HTTP/CLI/PG/看板验证与截图，归档并写 `tide.changes`、推送 `gitee main`

## 4. 真实运行面证据（2026-12-26，Tide 特殊流程无 token 自实现自验）

- **测试**：`TIDE_ALLOW_PG_IN_TESTS=1 TIDE_PG_HOST=127.0.0.1 TIDE_PG_PORT=5432 TIDE_PG_USER=chengsishi TIDE_PG_DATABASE=facet node --test test/collab-metrics-core.test.mjs test/collab-metrics-pg.test.mjs facet/collab-metrics-routes.test.mjs facet/observability-html.test.mjs test/work-narrative-board-polling.test.mjs` 共 18 项全绿（core 7 / PG 1 / routes 3 / observability-html 5 / board-polling 2）；`npx biome check` 相关文件 0 error 0 warning。
- **静态校验**：`node scripts/check-product-blueprint.mjs product-blueprints/long-term-collaboration.yaml --strict` 通过（7 stories，version 7）；`openspec validate facet-collab-metrics --strict` 通过（Change 'facet-collab-metrics' is valid）。
- **真实运行树**：`/Users/chengsishi/finddata/paas-tide-local-wt` 已同步 O7 文件并重启 broker，`GET /api/health` → `{"ok":true,"service":"facet"}`。
- **真实 HTTP（窗口 2026-12-20 12:00 CST → 2026-12-26 12:00 CST，blueprintVersion=7）**：
  - `GET /api/collab-metrics/catalog` → ok=true，catalog.version=4，metricSchemaVersion=1。
  - default/g1/system-default@v1 快照连续保存两次：cohort `coh:84361f588af8534e2f701bc4`，35 指标、persistedCount=35、两次 values 完全一致、summary present 20 / missing 15、guardrailBreaches=[]；真实计数 narratives=729、events=906、projectionRuns=665、attentionItems=3、standards=675、standardVersions=677、memoryJobs=6、memoryEntries=6、memoryRetrievals=9、tideChanges=1531、workTasks=31。代表值：叙事投影延迟 P95 84136.95s、过期叙事占比 99.86%、自动投影覆盖率 84.72%、记忆覆盖率 50%、记忆复用率 88.89%、知识引用有效率 92.86%、待拍板项 2、待拍板等待时长 P95 5.65h、标准覆盖率 100%、change 已验证率 2.16%、profile 采纳率 55.56%、投影错误预算 1.49min；北极星/access log/notification 等显式 null+missing。
  - default/g2/system-default@v1：`coh:4773199d23bf3e9d16ebc7ec`；default/ops-concise@v2：`coh:858f539015be00e8e8076022`；default/exec-weekly@v1：`coh:438e8cc61c4cfe22020cc660`。
  - `GET /api/collab-metrics/compare?mode=generation&left=coh:84361f588af8534e2f701bc4&right=coh:4773199d23bf3e9d16ebc7ec` → ok=true，comparisonId `cmp:794c1fe182219b7f9801e88d`，summary total 35 / regressed 2 / improved 0 / unchanged 6 / noVerdict 27 / hasRegression true，回退规则 `freshness_or_decision_degradation`；二次同请求 `persisted.idempotent:true` 且 DB 仅 1 行。
  - `GET /api/collab-metrics/compare?mode=profile&left=ops&right=exec` → ok=true，comparisonId `cmp:730f08f7870fdfda3aaeadc0`，同样 2 项新鲜度/决策退化回退。
  - 错误面：未知 cohort 404 `COLLAB_METRICS_COHORT_NOT_FOUND`；bad mode 400 `COLLAB_METRICS_INVALID`；未知 profile 404 `COLLAB_METRICS_PROFILE_NOT_FOUND`；临时租户跨租户 compare 403 `COLLAB_METRICS_CROSS_TENANT`（临时租户 `o7-ct` 已清理）。
- **真实 CLI**（运行树 `facet collab-metrics --url postgres://chengsishi@127.0.0.1:5432/facet`）：`compare --mode generation` → cmp:794c1fe182219b7f9801e88d + idempotent=true；`compare --mode profile` → cmp:730f08f7870fdfda3aaeadc0 + idempotent=true；`cohorts` → ok=true count=4（单行 JSON stdout）。
- **真实 PG**：facet 库 `collab_metric_snapshots` 35 行/cohort；`collab_metric_comparisons` default 2 行（generation/profile，均 has_regression=t）。
- **看板截图（Chrome CDP 真实页面）**：
  - `/Users/chengsishi/Doubao/chats/2026-12-25/new-chat-130/work-narratives-metrics-observability.png`：#collab-metrics 面板（口径 v1 / 目录 v4 / 完整 是 / 缺失 14、北极星与护栏/有值 21/缺失 14 卡片、7 族摘要、35 指标表、缺失显示 —、generation 对比发现回退 2 项、逐指标规则/样本）。
  - `work-narratives-metrics-generations.png`：g1→g2 generation 对比区裁剪（回退 2 项、回退规则 freshness_or_decision_degradation、逐指标 delta/趋势/判定/样本）。
  - `work-narratives-metrics-link.png`：`/work-narratives?profileId=ops-concise` 头部实时显示 `新鲜度 SLO 5 分钟 · 待拍板 2`、`长期协作指标 →` 入口（href `/observability.html#collab-metrics`）与 `ops-concise@v2` profile pill。
