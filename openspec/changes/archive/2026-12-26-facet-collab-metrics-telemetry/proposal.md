---
stories: [us-collab-metrics-telemetry]
lane: deep
---

# Proposal: facet-collab-metrics-telemetry — 长期协作 O8：遥测补齐与标准引用扫描

## Stories

- us-collab-metrics-telemetry

## Why

O7 `facet-collab-metrics` 已把 35 个长期协作指标 × 7 族、快照/对比与看板接入真实运行面，但首次真实快照暴露 15 个缺失指标中 `north_star_continuation_success_rate`、`context_pack_load_rate`、`context_budget_compliance_rate` 均因 `context_pack_access_log_unavailable` 为空，`standard_reference_resolution_rate`、`standard_drift_count` 因 `reference_scan_unavailable` 为空。缺少 context pack 加载遥测与标准引用扫描，指标无法验证“改版/企业 profile 是否真的让连续协作和标准遵从变好”。按用户授权沿蓝图继续迭代，由 MainAgent 走 Tide 特殊流程（无 token）自实现、自验、同步运行树并归档。

## What Changes

1. **访问日志账本** `lib/collab-context-access.js`（`collab-context-access/1`）：共享 5432 facet 库新增 `collab_context_pack_access` 表（access_id 主键、tenant/narrative/context_pack_version、token_budget/estimated_tokens/trimmed/within_budget、format/source/actor/session_id/task_id/role/harness/profile_id/profile_version、standards JSONB、metadata、created_at 与三索引）；`buildContextPackAccessRecord`、`createCollabContextAccessStore`（ensureSchema/record 幂等/list/close）与永不抛错的 `recordContextPackAccessSafe`。
2. **四路接线**：`facet/narrative-routes.js` GET context（JSON+Markdown）注入 `createContextAccessStore` 记录（JSON 成功附 `contextAccess:{recorded,accessId}`）；`facet/index.js` 传入真实 PG store 工厂；`facet/cli/narrative-commands.mjs` 记录 source=cli；`facet/cli/work-session.mjs` 记录 source=work_session（format=injected, sessionId/taskId=task.id）。记录失败不改变 context pack 字节稳定性和返回码。
3. **指标计算** `lib/collab-metrics.js` + `lib/collab-metrics-store.js`：`loadMetricData` 读取窗口内访问日志并补事件 refs/evidence；`context_budget_compliance_rate` 真实比值（available）；`context_pack_load_rate` 与 `north_star_continuation_success_rate` 代理口径（partial，24h 内同叙事进展事件+可追溯 pack 版本）；`scanStandardReferences` 扫描叙事/事件/访问日志标准引用，`standard_reference_resolution_rate` 与 `standard_drift_count` 支持生效版本/哈希前缀解析、旧版本漂移与未知引用，无源显式 missing、无引用显式 null/真实 drift 0。
4. **蓝图/目录/文档/测试/收口**：蓝图 `long-term-collaboration` version 7→8 新增故事 `us-collab-metrics-telemetry`；指标目录 version 4→5（metric_schema_version 保持 1）；更新 `docs/long-term-collaboration-metrics.yaml/.md` 与 `docs/work-narrative.md`；核心/PG/路由测试；同步运行树、重启 broker、真实 HTTP/CLI/看板验证与截图；归档、写 `tide.changes` 并推送 `gitee main`。

## Out of scope

- 不开启 Tide 泵/不派发 token；不新建第二套数据库（仅共享 PG 逻辑表，无 SQLite）；不改变 context pack 内容寻址与既有响应结构（仅在成功记录时附加可审计 `contextAccess`）；
- 不伪造缺失遥测为 0 或 100%；北极星与加载率保持明确 partial 代理口径并返回 sourceCounts/note；
- 不改既有 35 指标大纲与必填维度，不提升 `metric_schema_version`。

## 判据

- `TIDE_ALLOW_PG_IN_TESTS=1 node --test test/collab-metrics-core.test.mjs test/collab-metrics-pg.test.mjs test/collab-context-access-pg.test.mjs facet/work-narrative-routes.test.mjs test/work-narrative-context-pg.test.mjs` 全绿；
- `node scripts/check-product-blueprint.mjs product-blueprints/long-term-collaboration.yaml --strict` 与 `openspec validate facet-collab-metrics-telemetry --strict` 通过；
- 运行树真实 HTTP context 调用产生访问行（JSON+Markdown）、CLI 记录、真实快照中预算合规率为真实比值且标准扫描不再全部 unavailable；看板真实截图；
- 归档 change、写入 `tide.changes`、推送 `gitee main`。
