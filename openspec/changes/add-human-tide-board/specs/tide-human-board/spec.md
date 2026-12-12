# tide-human-board — spec delta

## ADDED Requirements

### Requirement: 注意力队列读面

系统 SHALL 提供只读 `GET /api/tide/attention`，把 task_ledger 与最新 gate / wave_reviews 判词投影成四组待关注项，组序 MUST 为 failed → blocked → 待裁决（review/verify 卡未判）→ 在跑；failed 行 MUST 带判词摘要与恢复路径，blocked 行 MUST 带缺失项，在跑行 MUST 带进度；响应 MUST 带 `sources`、`sampledAt` 与 `intervention`（`available` / `reason`，只由服务端 posture 决定，前端 MUST NOT 自行推断）。

#### Scenario: 排序在真实台账上成立

- **WHEN** 台账同时存在 failed、blocked、待裁决与在跑四类行（`tide status` 可复现同一集合）
- **THEN** 响应按 failed → blocked → 待裁决 → 在跑 返回四组，且每组条数等于台账同状态行数（不多不少）

#### Scenario: 可读但无待关注项

- **WHEN** 台账可读且没有任何 failed / blocked / 待裁决行
- **THEN** 响应 `ok:true`、四组均为空数组，并带 `empty.reason`，不是错误响应

#### Scenario: 台账不可读不冒充无事

- **WHEN** `~/.facet/tide.db` 不可读（权限、损坏或驱动缺失）
- **THEN** 响应 `ok:false` 与 `error.reason`，MUST NOT 返回空队列或 0 计数冒充「无待关注项」

#### Scenario: 介入能力随 posture 如实上报

- **WHEN** 同一台账分别由 local 与托管 posture 的进程提供 attention 读面
- **THEN** local 响应 `intervention.available=true`；托管响应 `intervention.available=false` 且带 `intervention.reason`；两次队列内容一致，不因 posture 增删行

### Requirement: 故事全景读面

系统 SHALL 提供只读 `GET /api/tide/stories`，复用 `scripts/tide-blueprint.mjs` 的 `buildBoard` 作为判词唯一真源，返回全部产品故事（含领域分组、关联 change、场景覆盖与判词）；路由 MUST NOT 自行重算 verdict。

#### Scenario: 全量故事不丢

- **WHEN** `product-blueprints/*.yaml` 解析出 N 条故事
- **THEN** 响应里的故事总数等于 N，且每格带其声明的领域（无领域如实为空分组）

#### Scenario: 无证据不显示成 pass

- **WHEN** 某故事挂着 change 但其场景没有任何覆盖证据
- **THEN** 该场景 `covered:false`，该故事的 verdict MUST NOT 为 pass

#### Scenario: 声明状态与台账判词分开

- **WHEN** 故事在蓝图里声明 `status: ready` 而台账判词为 blocked
- **THEN** 行内同时给出 `declaredStatus` 与 `verdict`（含 reasons），不把声明当成结果

### Requirement: 活动流读面

系统 SHALL 提供只读 `GET /api/tide/activity`，把 task_events 投影成按 `at` 倒序的活动流（行含岗位、change、任务 id、事件 kind、判词），MUST 支持 `change=` 过滤与 `limit`（默认 ≤200、有硬上限）与 `since`；响应 MUST 带 `sources` 与 `sampledAt`。

#### Scenario: 倒序且同源

- **WHEN** 台账存在事件
- **THEN** 返回行按 `at` 降序，首行 `at` 为最大，条数 ≤ 生效 limit，且 `sources` 含 `task_events`

#### Scenario: 过滤与总数同口径

- **WHEN** 请求带 `change=<id>`
- **THEN** 每一行的 `changeId` 都等于该 id，`total` 等于同条件下未截断的计数

#### Scenario: 上限生效

- **WHEN** 请求的 `limit` 超过硬上限（或未给）
- **THEN** 实际条数 ≤ 硬上限，响应注明生效的 limit，不返回全量

### Requirement: ask 轮次入账

`tide ask` MUST 在发起会话回合前写一条 `task.ask` 台账事件（taskId、sessionId 或 `missing_session`、harness、cwd、prompt 摘要 ≤200 字符）；写入失败 MUST NOT 阻断 ask，但 MUST 在 stderr 留下一行原因。

#### Scenario: 有会话的 ask 可追溯

- **WHEN** 对一有记录 sessionId 的任务执行 `tide ask`
- **THEN** 该任务 task_events 出现 `task.ask`，detail 含同一 sessionId 与 taskId

#### Scenario: 无会话也如实记录

- **WHEN** 任务没有记录 sessionId
- **THEN** `task.ask` 事件带 `missing_session: true`，且既有「无 sessionId」提示照常输出

#### Scenario: 台账不可写不阻断

- **WHEN** 台账只读或损坏导致事件写不进去
- **THEN** ask 仍按既有路径执行，stderr 有一行说明写入失败的原因（不静默丢失）

### Requirement: 人介入写面（仅 local 模式）

系统 SHALL 提供 `POST /api/tide/intervene`（body：taskId、action=`rework`|`ask`、可选 text），且该路由 MUST 只在 `localPosture.localMode` 下挂载——托管模式该路由 MUST 不存在（404）。写面 MUST 先落台账事件（rework → `task.rework`，ask → `task.ask`）再触发动作，成功返回 202 与事件 id；无会话的 ask MUST 返回 409 并说明，MUST NOT 假装已投递。看板 MUST 依据读面 `intervention.available` 决定是否渲染介入入口，MUST NOT 在前端另算 posture。

#### Scenario: 返工落台账事件

- **WHEN** local 模式下对一条 blocked/failed 卡 POST `action=rework`
- **THEN** 响应 202 且带 eventId；该卡 task_events 出现 `task.rework`，detail 含触发它的失败项

#### Scenario: 无会话的追加指令被如实拒绝

- **WHEN** 对没有 sessionId 的卡 POST `action=ask`
- **THEN** 响应 409 与 reason，且不产生任何「已投递」事件

#### Scenario: 托管模式路由不存在

- **WHEN** facet 以托管 posture（配置了登录）启动
- **THEN** POST `/api/tide/intervene` 返回 404（路由未挂载），不是 401/403 的 in-route 拒绝

#### Scenario: 非 loopback 模式不渲染介入按钮

- **WHEN** facet 以非 loopback 的托管 posture 提供看板，attention 队列里存在 failed / blocked 卡
- **THEN** 响应 `intervention.available=false`，界面不渲染「要求返工」「追加指令」按钮（负例：不能因为卡片本身可返工就显示入口）

### Requirement: 诚实读面

人看板的每条读面响应 MUST 带 `sources`（读取的表名数组）与 `sampledAt`；投影失败 MUST 以 `ok:false` + `error.reason` 表达，MUST NOT 用 0 计数或空集冒充；台账可读但无行 MUST 以 `empty.reason` 表达，与错误态可区分。

#### Scenario: 来源与新鲜度齐备

- **WHEN** 任一读面成功返回
- **THEN** `sources` 非空且只列真实读过的表，`sampledAt` 与该次查询同一时刻，界面可展开看到两者

#### Scenario: 失败不落成零

- **WHEN** 投影因 DB 不可读失败
- **THEN** 响应无任何 KPI 数值（或为 null）并带 `error.reason`，界面渲染 ErrorState

#### Scenario: 空态与错误态可区分

- **WHEN** 台账可读但没有行
- **THEN** 响应 `ok:true` 带 `empty.reason`（如 `tide_db_missing`），界面渲染空态，与 ErrorState 不是同一组件

### Requirement: 人看板三视图

facet dashboard SHALL 提供三个可切换视图（attention 首屏、故事热力网格、活动时间轴），attention MUST 为默认首屏；视图 MUST 按响应给定的次序渲染，MUST NOT 在前端重算排序或判词。

#### Scenario: 首屏即注意力队列

- **WHEN** 打开看板且未指定视图
- **THEN** 首屏渲染 attention 视图并请求 `/api/tide/attention`，不先渲染任务平表

#### Scenario: 视图可深链

- **WHEN** 以 `?view=stories` 或 `?view=activity` 打开
- **THEN** 直接渲染对应视图并请求对应读面，刷新后仍停在同一视图

#### Scenario: 前端不重排

- **WHEN** 后端给出的次序与前端默认排序不同
- **THEN** 前端按响应次序渲染（同一响应渲染两遍次序一致），不在前端重排
