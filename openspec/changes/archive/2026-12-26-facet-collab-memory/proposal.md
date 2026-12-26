---
stories: [us-collab-memory-knowledge]
lane: deep
---

# Proposal: facet-collab-memory — 长期协作 O6：长期记忆与知识库回写/检索（永忆 fd-memory + 文档库）

## Stories

- us-collab-memory-knowledge

## Why

`product-blueprints/long-term-collaboration.yaml` 把「长期记忆与知识库回写/检索（永忆 fd-memory + 文档库）」（O6）列为长期协作层第六条故事。长期协作要以天/月计，不能只依赖当前叙事窗口：已验证的里程碑、周报/摘要与决策必须按 `digestId` 幂等沉淀到永忆（fd-memory）与文档库，携带 `narrativeId/eventIds/standardVersions/tenant/as_of/digestId` provenance；内容修订必须按 supersede-not-delete 关联旧页；context pack 与看板必须按租户/权限检索并显式标记 degraded/unavailable，适配器失败要可审计可重试且不破坏叙事同步。按用户授权，本轮 Tide 无可用 token，由 MainAgent 走 Tide 特殊流程直接实现、测试、真实运行面验证、同步运行树并归档记账。

## What Changes

1. **纯核心** `lib/collab-memory.js`（`collab-memory/1`）：digest 归一与稳定 metadata、内容 hash、稳定引用 `memory:collab:<tenant>:<digestId>` / `knowledge:collab:<tenant>:<digestId>`、写回 payload、租户/权限校验、相关性排序与 superseded 降权、引用与检索 descriptor（ok/degraded/unavailable）。
2. **PG 存储** `lib/collab-memory-store.js`：共享 5432 facet 库三表 `collab_memory_jobs`、`collab_memory_entries`、`collab_memory_retrievals`；唯一键幂等、所有读写强制 tenant 过滤、失败记录可重试、supersede 不删除、检索审计。
3. **服务编排与真实适配器** `lib/collab-memory-service.js`、`lib/collab-memory-adapters.js`：facet 库 fd-memory MCP 适配器（`memory_write_page`/`memory_query`，steward 岗位令牌）与本地 PG 文档库适配器；`writebackDigest` 幂等/同 digestId 冲突拒收/内容修订旧页 supersede/适配器失败 partial+retriable；`retryWritebackFromStore`；`retrieveMemoryKnowledge`（健康探测、显式 descriptor、租户隔离、写审计）。
4. **HTTP / CLI**：`facet/collab-memory-routes.js` 提供 writeback/retry/writebacks/retrievals/search/stats API；`facet collab-memory` CLI（writeback/retry/search/list/retrievals/stats）。
5. **消费面接入**：`lib/work-narrative-context.js` 与 `facet/narrative-routes.js` 的 context pack 自动/可选接入长期记忆与知识引用、合并 citations、Markdown 新段、显式 degraded/unavailable、审计信息稳定化；`/work-narratives` 看板新增「长期记忆与知识引用」面板与摘要回写按钮。
6. **蓝图/文档/测试/收口**：蓝图故事挂 `facet-collab-memory`、version 6；更新 `docs/work-narrative.md` P5、`docs/long-term-collaboration-metrics.md/.yaml`；新增核心/PG/路由/消费面测试；同步运行树并重启 broker 做真实 PG + fd-memory + 看板验证与截图；归档并写 `tide.changes`，推送 `gitee main`。

## Out of scope

- 不开启 Tide 泵 / 不派发 token，不新建第二套账本或数据库（记忆账本仅 PG 逻辑表，无 SQLite），不新建消息系统；
- 不做跨窗口指标快照与世代/企业对比 API（O7 `us-collab-evolution-metrics`）；
- 不重写 fd-memory 内核与文档库内核，只做适配与 provenance/租户/幂等/supersede 契约。

## 判据

- `TIDE_ALLOW_PG_IN_TESTS=1 node --test test/collab-memory-core.test.mjs test/collab-memory-pg.test.mjs test/collab-memory-consumers.test.mjs facet/collab-memory-routes.test.mjs` 与叙事/profile/attention/context 回归全绿；
- `node scripts/check-product-blueprint.mjs product-blueprints/long-term-collaboration.yaml --strict` 与 `openspec validate facet-collab-memory --strict` 通过；
- 运行树真实 PG + 真实 fd-memory 写回同一 digestId 两次幂等 duplicate、新 digestId 使旧页 superseded 不删除、metadata 含 required provenance；适配器不可用显式 failed/retriable 与检索 degraded/unavailable；跨租户不泄露；检索审计可查；context pack 含引用且降级显式；看板真实截图；证据写入 tasks.md；
- 归档 change 并写入 `tide.changes` 归档行，提交推送 `gitee main`。
