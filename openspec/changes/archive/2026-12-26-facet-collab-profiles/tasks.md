# Tasks — facet-collab-profiles

> 机器可读计划见 `tasks.yaml`。本轮无 token 不开波次，由 MainAgent 走 Tide 特殊流程自实现自验。

## 1. 交互 profile 核心与 PG 存储

- [x] 1.1 实现 `lib/collab-profiles.js`：`collab-profile/1` 配置模型与字段校验、作用域/跨租户授权、resolve 匹配度与 system-default fallback、diff、静默时段/通知计划、确定性双语摘要
- [x] 1.2 实现 `lib/collab-profiles-store.js`：PG 三表、幂等 save、不可覆盖版本、审计事件、`profile` 叙事与事件
- [x] 1.3 扩展 `lib/work-narrative.js` / `lib/work-narrative-store.js` 增加 `profile` 叙事 kind 与 CHECK 迁移；`lib/work-narrative-context.js` 支持 profile tokenBudget/language/profileFallback

## 2. HTTP / CLI / 消费面

- [x] 2.1 新增 `facet/collab-profiles-routes.js`、`facet/cli/collab-profiles-commands.mjs` 并挂载 `facet/index.js` 与 `facet profiles` CLI
- [x] 2.2 `facet/narrative-routes.js`：list 显式 profile 默认筛选；`/:id/context` 按 profile 解析并把 config/fallback/language 传入 context pack，响应带 profile meta
- [x] 2.3 `facet/collab-attention-routes.js`：显式 profileId 从 profile store 解析 `escalationSlaByKind` 并返回/使用生效 SLA，保留 O4 默认行为
- [x] 2.4 `/work-narratives` 看板：profile 解析 banner/fallback 提示/切换器、密度/布局/默认筛选/可见字段/中英切换，attention 请求带 profile 参数

## 3. 测试、文档与收口

- [x] 3.1 新增 `test/collab-profiles-core.test.mjs`、`test/collab-profiles-pg.test.mjs`、`test/collab-profiles-consumers.test.mjs`、`facet/collab-profiles-routes.test.mjs` 并回归叙事/attention/context 测试
- [x] 3.2 更新 `product-blueprints/long-term-collaboration.yaml`（story 挂 change、version 5）、`docs/work-narrative.md`、`docs/long-term-collaboration-metrics.md/.yaml`、`openspec/specs/collab-profiles` 与 work-narrative/collab-attention spec
- [x] 3.3 同步运行树、重启 broker、真实 PG 保存 profiles、真实 API/看板验证与截图，归档并写 `tide.changes`、推送 `gitee main`

## 4. 真实运行面证据

- 运行树同步并重启 `cloud.finddata.facet-broker`（健康 `{"ok":true,"service":"facet"}`）。
- 真实 PG/HTTP：创建 `ops-concise@v1` → 原样重复 `unchanged:true` → 更新 `ops-concise@v2`（`previousVersion:1`，`tokenBudget 1800→1600`、`cadence 15m→hourly`）→ 创建 `exec-weekly@v1`；`GET /api/collab/profiles` 返回 2 个 active profile；角色解析 `role=ops&generation=g1` → `ops-concise v2 fallback=false`；缺失 `profileId=ghost` → `system-default v1 fallback=true reason=profile_not_found`。
- 非法保存：`UNKNOWN_CHANNEL`（`carrier_pigeon`）+ `INVALID_SLA`（0）HTTP 400 `COLLAB_PROFILE_INVALID`，`fieldErrors` 按字段返回；此前 active 版本保持 v2。CLI `facet profiles validate --file` 返回 `valid:false`、退出码 1。
- 审计/差异：`GET /api/collab/profiles/audit` 3 条（profile_created exec-weekly v1、profile_updated ops-concise v2、profile_created ops-concise v1）；`diff?left=ops-concise@v1&right=ops-concise@v2` 3 处变更（context.tokenBudget、notifications.cadence、description）；`profile:default:ops-concise` 与 `profile:default:exec-weekly` 叙事已创建。
- 消费面：`GET /api/work-narratives/fleet:tide-watch/context?profileId=ops-concise` → budget.tokenBudget=1600、language=zh-CN、`# 智能体上下文包`；`profileId=exec-weekly` → 1200、language=en、`# Agent context pack`；`GET /api/collab/attention/metrics?profileId=exec-weekly` → `slaSource=store`，`fleet_escalation:7200000`；`GET /api/collab/profiles/digest?profileId=exec-weekly&format=md` 输出 `# Work digest · exec-weekly@v1`、weekly 窗口、en、channels/quiet hours；`GET /api/work-narratives?profileId=exec-weekly` → kind=goal 默认筛选后 1 条。
- 看板真实截图（1440×1400，headless Chrome）：
  - `/Users/chengsishi/Doubao/chats/2026-12-25/new-chat-130/work-narratives-profile-ops-concise.png`（banner `ops-concise@v2 · role=ops · gen=g1 · compact/cards/zh-CN`，中文、紧凑）
  - `/Users/chengsishi/Doubao/chats/2026-12-25/new-chat-130/work-narratives-profile-exec-weekly.png`（英文 chrome、executive/digest、默认 Goal 筛选且仅 1 条目标叙事、精简字段）
- 回归测试：`test/collab-profiles-core.test.mjs`、`test/collab-profiles-pg.test.mjs`、`test/collab-profiles-consumers.test.mjs`、`facet/collab-profiles-routes.test.mjs`、`facet/work-narrative-routes.test.mjs`、`facet/collab-attention-routes.test.mjs`、`test/work-narrative-context.test.mjs` 联合全绿；`node scripts/check-product-blueprint.mjs ... --strict` 通过（version 5）；`openspec validate facet-collab-profiles --strict` 通过。
- 以下原始记录：真实 profile 保存/更新/非法字段拒收、缺失 fallback、diff、digest、context pack、attention SLA 与两张看板截图
