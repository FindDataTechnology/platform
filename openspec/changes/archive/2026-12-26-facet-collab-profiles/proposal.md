---
stories: [us-collab-interaction-profiles]
lane: deep
---

# Proposal: facet-collab-profiles — 长期协作 O5：企业/角色交互 profile 与可审计差异

## Stories

- us-collab-interaction-profiles

## Why

`product-blueprints/long-term-collaboration.yaml` 把「企业/角色交互 profile 与可审计差异」（O5）列为长期协作层第五条故事。不同企业内部的人机交互模式不同，改版（世代）也需要 A/B 验证；当前看板密度、默认筛选、通知节奏、静默时段、摘要周期、升级 SLA、语言与上下文预算若写死在代码里，就无法跨企业适配或按世代比较。按用户授权，本轮 Tide 无可用 token，由 MainAgent 走 Tide 特殊流程直接实现、测试、真实运行面验证、同步运行树并归档记账。

## What Changes

1. **纯核心** `lib/collab-profiles.js`（`collab-profile/1`）：版本化数据配置 `board`（density compact/comfortable/executive、layout timeline/cards/digest、defaultView、defaultFilters、visibleFields）、`notifications`（channels、cadence、quietHours、digestPeriod）、`escalationSlaByKind`、`context`（tokenBudget 300–12000、language zh-CN/en）；`validateProfileConfig` 按字段路径/错误码拒收；`normalizeProfileDraft` 校验 profileId/跨租户/作用域；`profileWriteAuthorization` 区分平台管理员、协作 owner、企业管理员；`resolveProfileFromCandidates` 按显式 profileId（可 pin 版本）或 tenant+role+generation 精确匹配度解析，缺失/版本不存在时回退 `system-default@v1` 且 `profileFallback=true`；`compareProfiles` 输出可审计路径 diff；`evaluateQuietHours` 时区/跨午夜感知；`planProfileNotifications` 输出渠道/节奏/摘要窗口/静默抑制；`buildProfileDigest` 输出确定性双语摘要与叙事/拍板引用。
2. **PG 存储** `lib/collab-profiles-store.js`：共享 5432 facet 库三表 `collab_profiles`（active 指针）、`collab_profile_versions`（不可覆盖历史，active/superseded）、`collab_profile_events`（审计事件 + diff）；同 hash 幂等 `unchanged`，合法更新递增版本号且旧版配置永不覆盖；非法保存抛 `COLLAB_PROFILE_INVALID` 带 `fieldErrors` 且不改 active；合法保存写审计事件并投影 `profile` 叙事与 `profile_created/profile_updated` 事件。
3. **HTTP / CLI**：`facet/collab-profiles-routes.js` 提供 list/resolve/validate/save/audit/diff/digest/detail API；`facet profiles` CLI（list/show/resolve/validate/save/diff/audit/digest）。
4. **消费面接入**：`/work-narratives` 看板按 URL `?profileId=&profileVersion=&tenantId=&role=&generation=` 解析并应用密度/布局/默认筛选/可见字段/语言，展示 `profileId@profileVersion` banner 与 `profileFallback=true` 显式提示、profile 切换器；叙事列表/context 路由按 profile 应用默认筛选、语言与 tokenBudget；attention 路由显式 `profileId` 使用 profile 的 escalationSlaByKind。
5. **蓝图/文档/测试/收口**：蓝图故事挂 `facet-collab-profiles`、version 5；更新 `docs/work-narrative.md`、`docs/long-term-collaboration-metrics.md/.yaml`；新增核心/PG/路由/消费面测试；同步运行树并重启 broker 做真实保存/非法拒收/看板/context/digest 验证与截图；归档并写 `tide.changes`，推送 `gitee main`。

## Out of scope

- 不开启 Tide 泵 / 不派发 token，不新建第二套账本或数据库（profile 仅 PG 逻辑表，无 SQLite）；
- 不做可视化 profile 编辑器与审批流（保存 API+CLI+审计+diff 已够本轮验收），不做永忆/知识库回写（O6）、分代快照对比（O7）；
- 不做全站所有页面的 profile 化，仅 `/work-narratives` 与 context pack、attention SLA、digest 消费面。

## 判据

- `TIDE_ALLOW_PG_IN_TESTS=1 node --test test/collab-profiles-core.test.mjs test/collab-profiles-pg.test.mjs test/collab-profiles-consumers.test.mjs facet/collab-profiles-routes.test.mjs facet/work-narrative-routes.test.mjs facet/collab-attention-routes.test.mjs` 全绿；
- `node scripts/check-product-blueprint.mjs product-blueprints/long-term-collaboration.yaml --strict` 与 `openspec validate facet-collab-profiles --strict` 通过；
- 运行树真实 PG 保存两个 profile（`ops-concise`、`exec-weekly`），非法保存 400 且 active 不变，缺失 profile fallback true；看板两种 profile 截图、context pack 预算/语言、digest、diff、attention SLA 真实请求证据写入 tasks.md；
- 归档 change 并写入 `tide.changes` 归档行，提交推送 `gitee main`。
