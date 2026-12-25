---
stories: [us-collab-attention-queue]
lane: deep
---

# Proposal: facet-collab-attention — 长期协作 O4：统一审批/拍板队列与决策闭环

## Stories

- us-collab-attention-queue

## Why

`product-blueprints/long-term-collaboration.yaml` 把「统一审批/拍板队列与决策闭环」（O4）列为长期协作层第四条故事。需要人拍板的事项目前埋在各条时间线里：Goal 决策包、Tide 合并/落地审批、fleet 值守升级、标准修订与人工请求之间没有统一视图、稳定排序、SLA 升级与统一动作入口，也没有把决策结果自动写回叙事、智语话题与既有 `agent_messages` 义务/决策账本。当前 Tide 无可用 token 无法开泵，按用户授权由 MainAgent 走 Tide 特殊流程直接实现、验证、同步运行树并记账。

## What Changes

1. **统一队列纯核心**：`lib/collab-attention.js` 定义五类来源（goal_decision / tide_landing_approval / fleet_escalation / standard_revision / manual_request）、稳定 itemId、SLA 默认与 profile 解析（含 fallback 标记）、紧迫度与排序、去重、RBAC/owner 权限区分与指标计算。
2. **只读来源采集**：`lib/collab-attention-sources.js` 从 Goal Loop、Tide changes、agent_messages 值守 alert、标准修订与手工请求采集待拍板项；单源失败隔离进 errors，不阻断其余来源。
3. **PG 投影与账本**：`lib/collab-attention-store.js` 在共享 5432 facet 库建立 `collab_attention_items`、`collab_attention_actions`、`collab_attention_escalations` 三表；派生项按 itemId upsert、来源不再 pending 自动取消、元数据稳定比较避免误更新。
4. **决策闭环编排**：`lib/collab-attention-actions.js` 实现 approve/reject/assign（带 actor/time/reason、幂等、冲突/权限错误），写叙事事件并同步智语话题、写/关联 `agent_messages` 账本；来源回写标准修订审批、Goal resume、fleet alert resolve；SLA 超时扫描产生升级记录与叙事事件。
5. **HTTP / CLI / 看板入口**：`facet/collab-attention-routes.js` 提供列表/指标/详情/同步/手动请求/批准/拒绝/指派 API；`facet attention` CLI；`/work-narratives` 增加 attention 视图（KPI、来源/状态/权限筛选、来源/叙事/话题链接、可拍板与只读区分、动作按钮与人工请求）。
6. **蓝图/文档/测试/收口**：蓝图故事挂 `facet-collab-attention`，更新 `docs/work-narrative.md` 与 `docs/long-term-collaboration-metrics.*`；新增纯核心、路由与真实 PG 闭环测试；同步运行树并重启 broker 做真实入口验证；归档 change、写 `tide.changes` 归档行并推送 `gitee main`。

## Out of scope

- 不开启 Tide 泵/不调用 dispatcher（当前无 token），不自动开 Goal Loop round；
- 不做交互 profile 可视化配置/审批（O5）、记忆知识回写（O6）、分世代指标快照对比（O7）；
- 不新建第二套话题/消息/义务/审批账本：长期话题复用智语，义务/决策复用 `agent_messages`，审批权限复用 `lib/rbac-decision.js`；
- 不引入 SQLite 回退；真实 Tide 合并仍由 Tide 合并门执行，本功能只记录落地审批结果。

## 判据

- `TIDE_ALLOW_PG_IN_TESTS=1 node --test test/collab-attention-core.test.mjs test/collab-attention-pg.test.mjs facet/collab-attention-routes.test.mjs` 全绿；
- 既有长期协作/叙事/标准测试基线继续全绿；
- `node scripts/check-product-blueprint.mjs product-blueprints/long-term-collaboration.yaml --strict` 与 `openspec validate facet-collab-attention --strict` 通过；
- 运行树 `paas-tide-local-wt` 同步并重启 `cloud.finddata.facet-broker` 后，真实 `/api/collab/attention` 列表/同步/手动请求/拍板闭环/SLA 升级与 `/work-narratives?view=attention` 看板可见，真实证据写入 tasks.md；
- 归档 change 并写入 `tide.changes` 归档行，提交推送 `gitee main`。
