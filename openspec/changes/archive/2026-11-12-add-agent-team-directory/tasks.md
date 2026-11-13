## 1. 数据与派生内核

- [x] 1.1 新增 `server/team-card.js`：`team_cards` 建表（`CREATE TABLE IF NOT EXISTS`，列：`cell_id`、`handle`、`fleet_id`、`display_name`、`visibility`、`callers`、`quota_calls_per_day`、`quota_tokens_per_day`、`quota_usd_per_day`、`published_by`、`published_at`、`updated_at`，`UNIQUE(cell_id, handle)`），验证=连续启动两次不报错且 `PRAGMA table_info(team_cards)` 列出全部列
- [x] 1.2 实现白名单投影 `deriveCard(fleet, members, publication)`：只输出白名单字段（a2a 通用五项 + `posts[]`/`pricing`/`availability`/`trust`），验证=`scripts/test-team-directory-publish.mjs` 的「新字段不进卡」用例绿（往团队行塞一个非白名单字段后派生结果不变）
- [x] 1.3 实现卡校验：`visibility ∈ {private,listed,open}`、`handle` 形状（kebab、≤64）、三项配额必须为正整数（空/无限回落默认并在响应里带 `fallback` 说明），验证=同一脚本的「非法可见性 / 负配额 / 无限回落」三用例各自返回结构化错误或回落标注
- [x] 1.4 实现发布/改/撤：`POST|PATCH|DELETE /api/teams/cards/:handle`，全部 owner 闸（非主人与不存在同形），验证=「非主人发布」用例返回同形 404 且无发布行
- [x] 1.5 实现驾驶舱留痕（谁/何时/改了什么），验证=发布与撤回各产生一行可读留痕，改可见性只产生一行且含前后值

## 2. cell 侧读面

- [x] 2.1 新增 `GET /api/teams/cards`（本 cell 全部已发布卡，供网关采样），返回 `{v, sampledAt, cards[]}`，验证=`curl` 在未登录/非主人身份下不返回他人卡，在 cell 主人身份下返回全部已发布卡
- [x] 2.2 卡派生只读 DB、不读记忆、不调模型（纯函数），验证=断网（禁用出站）时派生仍成功，且同一行两次派生字节一致
- [x] 2.3 `skills[]` 只取岗位对外名与一句话职责，验证=给某岗位塞含客户名与内部口径的提示词，派生结果中两者均不出现（脱敏断言按全文子串检索）

## 3. 网关目录面

- [x] 3.1 新增 `gateway/team-directory.js`：按 `cell_registry` 逐 cell 采样 `GET /api/teams/cards`，验证=两个已发布 cell + 一个无该端点的老 cell 时，老 cell 进 `degradedCells[]` 且查询 200
- [x] 3.2 实现 60s TTL 缓存 + single-flight + 过期取旧值，验证=并发 20 次目录查询只产生 1 次上游采样（用计数桩断言）；缓存过期且上游慢时返回 `stale: true` 且不等上游
- [x] 3.3 新增 `GET /api/teams/directory`（登录态必需；guest/匿名/widget 令牌 401 或同形 404），返回卡摘要 + `sampledAt` + `degradedCells[]` + 稳定排序（最近发布优先）+ 单次上限 200 且超限标注
- [x] 3.4 新增 `GET /api/teams/directory/:cellId/:handle`（按可见性与调用者关系过滤；`private` 与他人的不可见卡一律同形 404），验证=`scripts/test-team-directory-visibility.mjs` 的三级可见性 × 调用者矩阵逐格绿
- [x] 3.5 目录端点拒绝一切写/任务形状（只接受 GET），验证=向目录端点 POST 一个带任务体的请求返回 405/400 且无任务行、无计费行

## 4. 面

- [x] 4.1 新增 web 目录面 `/teams/directory`（「智能体团队」导航内的第三视图，不破既有 `/fleets/:id` 深链），验证=书签打开 `/fleets/<id>` 仍进驾驶舱；视图切换不改变 slug 语义（`e2e/team-directory.spec.js` 第三条）
- [x] 4.2 卡片渲染复用 `agent-spec-sheet` 的 compact 三桶组件（不新造视觉），验证=组件快照与既有规格书 compact 形态一致，五语言键齐（`scripts/check-locales.js` 绿，3363 键 × 5）
- [x] 4.3 驾驶舱新增「发布到目录」对话框：完整卡预览（所见即所发）+ 可见性三选 + 配额三项（默认值可读）+ 白名单编辑 + 切 `open` 的二次确认文案，验证=e2e 走一遍发布流程，确认前不产生写入、确认后目录可见（最多 60s，界面如实提示）——e2e 断言 confirm 前零写入：preview 是服务端干跑，`POST /api/teams/cards/<handle>` 在保存前一次都没发生
- [x] 4.4 撤回入口与「撤回即消失」的如实回执，验证=e2e 撤回后目录不再出现，团队本体仍在（回执明说「团队本体、成员与数据一条没动」）

## 5. 回归与验收

- [x] 5.1 既有 fleet 套件零扰动：团队表无列变更，验证=跑既有 fleet 单测套件全绿且无快照 diff（除新增端点）——实测 504 条 501 绿；3 条红（fleet-runs/report-lane/context-pressure）在**纯净 HEAD worktree** 上同样红，属基线，与本变更无关
- [x] 5.2 老库升级：以一份旧 schema 的 cell 库副本跑一次启动，验证=`team_cards` 建出且为空，既有读面逐字节一致（`scripts/test-team-directory-upgrade.mjs`：建表 + 0 行 + fleet 读面 JSON 逐字节相等 + 二次启动幂等）
- [x] 5.3 一致性门：`openspec validate add-agent-team-directory --strict` 绿
