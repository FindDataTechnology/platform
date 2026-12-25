---
stories: [us-collab-standards-registry]
lane: deep
---

# Proposal: facet-collab-standards — 长期协作 P2：长期标准目录、生效版本引用与修订叙事

## Stories

- us-collab-standards-registry

## Why

`product-blueprints/long-term-collaboration.yaml` 把「长期标准目录、生效版本引用与修订叙事」（O3）列为长期协作层第三条故事。长期标准目前散落在 `product-blueprints/`、`openspec/specs/`、工作区 `constraints/`、`skills/`、`packs/*/skills/` 与 `rubrics/` 中：没有统一目录、内容寻址版本、生效指针与修订审批叙事；智能体上下文包只能从叙事 metadata 中拿标准版本，容易引用草稿或过期版本，标准演进也无法进入统一叙事与指标。当前 Tide 无可用 token 无法开泵，按用户授权由 MainAgent 走 Tide 特殊流程直接实现、验证、同步运行树并记账。

## What Changes

1. **标准目录纯核心**：`lib/collab-standards.js` 确定性扫描 `product-blueprints`、`openspec/specs`、工作区约束、`skills`、`packs/*/skills` 与可选 `rubrics`；稳定 id、kind、内容寻址 sha256 版本、`sourceRef/owner/appliesTo/status/contentHash`；重复 id 具名拒收；`refreshStandardsCatalog` 汇总扫描结果。
2. **PG 目录与版本历史**：`lib/collab-standards-store.js` 新增 `collab_standards`、`collab_standard_versions`、`collab_standard_revisions`、`collab_standard_events` 四表；内容不变刷新幂等且不碰 `updated_at`；内容变化生成新版本、旧版本 `superseded` 但内容永不覆盖；每次入目录/变更产生事件。
3. **修订工作流与审批**：`createRevision` 提交草稿（proposed），`rejectRevision` 拒绝，`createRevision` 重新提交，`approveRevision` 显式批准后切换 `active_version`；审批需标准 owner 或 RBAC `update standard:<id>` 允许策略，缺少审批人/权限不足返回明确错误；重复审批、无变化、版本冲突均具名拒收。
4. **标准叙事与审批引用**：Work Narrative 新增 `standard` kind（含现有表 CHECK 约束兼容迁移）；标准入目录、内容变更、修订提交/拒绝/批准写入 `standard:<standardId>` 叙事事件，修订与审批事件携带 `previousVersion/version/revisionId/approval`；看板支持 `standard` 类型与筛选。
5. **上下文包生效版本解析**：`lib/work-narrative-context.js` 支持 `standardsCatalog`/`standardsStore` 将叙事引用的标准解析到目录 active 且 effective 的版本；proposed/rejected/draft/superseded 不进入生效标准；CLI context/HTTP context/MCP context 接入目录解析。
6. **HTTP / CLI / MCP / 看板入口**：新增 `facet/collab-standards-routes.js`（`/api/collab/standards` 列表/详情/修订、refresh、propose、approve、reject），`facet standards` CLI，MCP `work_narrative_list` 支持 `standard`；`/work-narratives` 看板支持标准叙事展示与筛选。
7. **蓝图/文档/测试/收口**：蓝图故事挂 `facet-collab-standards`，更新 `docs/work-narrative.md`；新增纯核心、路由、真实 PG 集成与 CLI 测试；同步运行树并重启 broker 做真实入口冒烟；更新 `openspec/specs`、归档 change、写 `tide.changes` 台账并推送 `gitee main`。

## Out of scope

- 不开启 Tide 泵/不调用 dispatcher（当前无 token），不自动开 Goal Loop round；
- 不做 attention queue（O4）、交互 profile（O5）、记忆/知识回写（O6）、分世代指标（O7），留待后续故事；
- 不新建第二套审批/消息账本：修订审批引用写入标准事件与标准叙事，审批权限复用 `lib/rbac-decision.js`；
- 不引入 SQLite 回退；不调用 LLM 生成目录/版本/摘要（全部确定性扫描与内容哈希）。

## 判据

- `TIDE_ALLOW_PG_IN_TESTS=1 node --test test/collab-standards-core.test.mjs test/collab-standards-pg.test.mjs facet/collab-standards-routes.test.mjs test/work-narrative-core.test.mjs facet/work-narrative-routes.test.mjs test/work-narrative-context.test.mjs test/work-narrative-context-pg.test.mjs` 全绿；
- 既有长期协作/叙事测试基线继续全绿；
- `node scripts/check-product-blueprint.mjs product-blueprints/long-term-collaboration.yaml --strict` 与 `openspec validate facet-collab-standards --strict` 通过；
- 运行树 `paas-tide-local-wt` 同步并重启 `cloud.finddata.facet-broker` 后，真实入口 `POST /api/collab/standards/refresh`、`GET /api/collab/standards`、propose→reject→resubmit→approve、`GET /api/work-narratives/:id/context` 与看板标准叙事可见，真实证据写入 tasks.md；
- 归档 change 并写入 `tide.changes` 归档行，提交推送 `gitee main`。