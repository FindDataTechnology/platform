# Tasks — facet-collab-attention

> 机器可读计划见 `tasks.yaml`。本轮无 token 不开波次，由 MainAgent 走 Tide 特殊流程自实现自验。

## 1. 统一队列核心与来源采集

- [x] 1.1 实现 `lib/collab-attention.js`：五类来源、稳定 itemId、SLA/profile 解析、紧迫度排序、去重、owner/RBAC 权限区分与指标
- [x] 1.2 实现 `lib/collab-attention-sources.js`：Goal / Tide landing / fleet alert / proposed 标准修订只读采集与单源错误隔离

## 2. PG 账本、动作闭环与入口

- [x] 2.1 实现 `lib/collab-attention-store.js`：items/actions/escalations 三表、派生项 upsert/自动取消、幂等动作与升级记录
- [x] 2.2 实现 `lib/collab-attention-actions.js`：approve/reject/assign 编排、叙事事件、智语话题同步、agent_messages 账本、标准/Goal/fleet 来源回写、SLA 超时升级、手工请求
- [x] 2.3 新增 `facet/collab-attention-routes.js`、`facet/cli/collab-attention-commands.mjs` 并挂载 `facet/index.js` 与 `facet attention` CLI
- [x] 2.4 `/work-narratives` 增加 attention 视图：KPI、五类筛选、仅我可拍板/只读区分、来源/叙事/话题链接、批准/拒绝/指派、人工请求与 `?narrative=` 跳转

## 3. 测试、文档与收口

- [x] 3.1 新增 `test/collab-attention-core.test.mjs`、`test/collab-attention-pg.test.mjs`、`facet/collab-attention-routes.test.mjs` 并跑通长期协作/叙事回归基线
- [x] 3.2 更新 `product-blueprints/long-term-collaboration.yaml`（故事挂 change、version 4）、`docs/work-narrative.md`、`docs/long-term-collaboration-metrics.md/.yaml`、`openspec/specs/collab-attention` 与 work-narrative spec
- [x] 3.3 `node scripts/check-product-blueprint.mjs product-blueprints/long-term-collaboration.yaml --strict` 与 `openspec validate facet-collab-attention --strict` 通过
- [x] 3.4 同步运行树 `paas-tide-local-wt`，重启 `cloud.finddata.facet-broker`，真实入口验证 `/api/collab/attention`、手工请求/拍板闭环、真实 fleet 来源与看板 attention 视图截图
- [x] 3.5 归档 change、写入 `tide.changes` 归档行、提交并推送 `gitee main`（推送前 fetch/rebase）

## 真实运行面证据（2026-12-26）

- 运行树：`/Users/chengsishi/finddata/paas-tide-local-wt`，broker `cloud.finddata.facet-broker`（`http://127.0.0.1:3155`），`launchctl kickstart -k gui/501/cloud.finddata.facet-broker` 重启后 `/api/health` 200，看板读取 dist 已同步。
- 首次 `POST /api/collab/attention/sync`：`sources={goal:0,tide:0,fleet:2,standard:0}`、`sync={scanned:2,created:2,updated:0,unchanged:0,skippedTerminal:0,cancelled:0}`、`escalations={overdue:1,overdueItemIds:["fleet:amsg_my3k0eil_1"],escalated:1,alreadyEscalated:0}`；真实抓到 2 条 open `steward-duty:tide-watch:*` alert（value-watch 与 pump 停摆），其中 1 条超过 fleet 30 分钟 SLA 自动升级 level=1。
- 第二次 sync 幂等：`sync={scanned:2,created:0,updated:0,unchanged:2}`、`escalations={overdue:1,escalated:0,alreadyEscalated:1}`；真实 `collab_attention_items=3`（2 fleet + 1 manual）、`collab_attention_actions=2`、`collab_attention_escalations=1`。
- 真实人工请求闭环（itemId `manual:my3lfzqa:ecf887`）：`POST /api/collab/attention/manual` 返回 201 并写 `work:attention:manual:my3lfzqa:ecf887` 叙事 + 智语话题 `zy_1feb12f2f2a0aa8294`（`topicSync.synced=1`）；`assign`（目标 `alice@example.com`，agentMessage `amsg_my3lg48n_1`）→ `approve`（reason「冒烟通过，批准关闭」，agentMessage `amsg_my3lg4ko_2`）均 200；重复 `approve` 返回 `idempotent:true` 且不新增动作/事件；批准后 `reject` 返回 `HTTP 409 COLLAB_ATTENTION_ALREADY_DECIDED`；批准后 `permission.reason=item_not_pending`。
- 叙事回读：`GET /api/work-narratives/work%3Aattention%3Amanual%3Amy3lfzqa%3Aecf887` 返回 kind=work、title `人工请求：运行面验证：确认待拍板闭环（可归档）`、`topicSyncState=synced`，事件依次 `attention_requested` → `attention_assigned` → `attention_approved`（均含 actor/reason/agent_messages 引用）；`agent_messages` 表查到 `attention:...:assign:alice@example.com` 与 `attention:...:approve` 两条 notice 且 `state=resolved`，无重复决策通知。
- 真实 fleet 详情 `GET /api/collab/attention/fleet%3Aamsg_my3k0eil_1`：含 owner `agent:facet-steward-team/steward`、deadline `2026-12-26T06:50:19+08:00`、`overdue=true`、`waitedMs=2430510`、`escalationLevel=1`、escalation 行 `esc:fleet:amsg_my3k0eil_1:1`（profile `system-default@v1`, SLA 30m, 升级至 steward）、`topicRoomId=zy_276908b2bc0ee1ad07`、`topicUrl=http://127.0.0.1:3273/zhiyu/zy_276908b2bc0ee1ad07`、12 条叙事事件。待拍板列表 `counts={pending:2,overdue:1,actionable:2}`，按紧迫度把超时项排第一。
- CLI：`TIDE_PG_* node facet/cli/facet.js attention list --limit 5` 输出 `count=2` 与真实项；`attention metrics` 输出 `pending=2, overdue=1, escalated_total=1, actions_total=2, decisions_total=1, overdue_decision_rate=0.5`。
- 看板：headless Chrome 1440×1400 打开 `/work-narratives?view=attention` 截图 `work-narratives-attention.png`（KPI、五类来源筛选、仅我可拍板/只读筛选、真实两条 fleet 升级列表、超时徽标、SLA 升级记录、来源/叙事/话题链接、可拍板项批准/拒绝/指派表单与最近 12 条叙事事件）；`/work-narratives?view=attention&status=all&item=manual:my3lfzqa:ecf887` 截图 `work-narratives-attention-approved.png`（已批准人工请求只读状态、禁用动作按钮、2 条拍板记录含 actor/目标/原因/agent_messages、3 条叙事事件）；真实待拍板列表默认仍只含 2 条 fleet 升级（手工验证项已 approved）。
