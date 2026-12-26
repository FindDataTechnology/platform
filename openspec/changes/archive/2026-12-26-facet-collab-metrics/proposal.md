---
stories: [us-collab-evolution-metrics]
lane: deep
---

# Proposal: facet-collab-metrics — 长期协作 O7：分世代/分企业 profile 的长期协作指标、快照与看板

## Stories

- us-collab-evolution-metrics

## Why

`product-blueprints/long-term-collaboration.yaml` 把「分世代/分企业 profile 的长期协作指标、快照与看板」（O7）列为长期协作层第七条故事。前六条故事已把自动投影、上下文包、长期标准、审批队列、交互 profile 与长期记忆/知识回写接进真实运行面；但用户无法回答“这一代改版或这个企业 profile 到底有没有让连续协作变好”。必须按 `docs/long-term-collaboration-metrics.yaml/.md` 的 35 个指标与必填维度计算可核对快照，落 PG 幂等保存，支持同租户 generation 与 profile 两种对比并按文档化规则标出回退；缺失数据显式 null 而不是伪造 0，跨租户 cohort 屏蔽，接口失败显式报错。按用户授权，本轮 Tide 无可用 token，由 MainAgent 走 Tide 特殊流程直接实现、测试、真实运行面验证、同步运行树并归档记账。

## What Changes

1. **纯核心** `lib/collab-metrics.js`（`collab-metric-snapshot/1`、`collab-metric-comparison/1`）：目录 YAML 校验（catalog v4 / metric_schema_version 1 / 35 指标 / 7 族 / 11 必填维度）、`buildMetricDimensions` + 确定性 `computeCohortKey`、窗口解析、35 指标计算（分母 0→null、缺失源→`value:null, dataQuality.status:"missing"`、空数据源 count 为 0）、`buildMetricSnapshot`、`compareMetricSnapshots`（generation/profile 两模式 + guardrail_breach/freshness_or_decision_degradation/north_star_drop/small_sample + 跨租户/跨口径拒绝）。
2. **PG 存储** `lib/collab-metrics-store.js`：共享 5432 facet 库两表 `collab_metric_snapshots`（唯一键 cohort_key+window_start+window_end+metric_id+metric_schema_version，幂等 upsert、历史维度不覆盖）与 `collab_metric_comparisons`（幂等审计）；`loadMetricData` 从真实叙事/事件/读取/摘要/投影运行/attention/标准/记忆/goal rounds/tide changes/work tasks/comparisons 读取并强制租户过滤；`resolveProfileContext` 解析真实 `collab_profiles` 版本。
3. **HTTP / CLI**：`facet/collab-metrics-routes.js` 提供 `GET /api/collab-metrics`（计算+落快照）、`/compare`、`/cohorts`、`/catalog`；`facet collab-metrics snapshot|cohorts|compare|catalog|show` CLI（`facet/cli/collab-metrics-commands.mjs` + `facet/cli/facet.js`）。
4. **看板消费面**：`observability.html` 新增长期协作指标面板（筛选、口径/目录/完整性/缺失、北极星/护栏卡片、7 族摘要、35 指标明细、cohort 对比与回退规则；null 显示 `—`，失败显式报错）；`/work-narratives` 头部展示 profile 新鲜度/待拍板数量并下钻到指标面板。
5. **蓝图/文档/测试/收口**：蓝图故事挂 `facet-collab-metrics`、version 7；更新 `docs/long-term-collaboration-metrics.yaml/.md` 与 `docs/work-narrative.md` P6；新增核心/PG/路由/看板测试；同步运行树并重启 broker 做真实 HTTP/CLI/看板验证与截图；归档并写 `tide.changes`，推送 `gitee main`。

## Out of scope

- 不开启 Tide 泵 / 不派发 token，不新建第二套数据库（指标快照仅共享 PG 逻辑表，无 SQLite），不新建消息或叙事账本；
- 不改既有指标公式、分母、窗口与必填维度，不提升 `metric_schema_version`（本 change 为 catalog v4 实现记账）；
- 不为无埋点数据源的指标编造数值；不实现跨快照“连续 2 个窗口”的北极星趋势校验（文档已注明边界，由调用方相邻窗口比较或后续迭代补齐）。

## 判据

- `TIDE_ALLOW_PG_IN_TESTS=1 node --test test/collab-metrics-core.test.mjs test/collab-metrics-pg.test.mjs facet/collab-metrics-routes.test.mjs facet/observability-html.test.mjs test/work-narrative-board-polling.test.mjs` 全绿；
- `node scripts/check-product-blueprint.mjs product-blueprints/long-term-collaboration.yaml --strict` 与 `openspec validate facet-collab-metrics --strict` 通过；
- 运行树真实 HTTP/CLI 生成 default 快照两次幂等、cohort 筛选、真实 generation/profile 对比与回退标记、跨租户 403/跨口径 409、看板真实截图；
- 归档 change 并写入 `tide.changes` 归档行，提交推送 `gitee main`。