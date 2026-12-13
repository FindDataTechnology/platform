# 任务：add-human-tide-board

> 机器判据在 `tasks.yaml`；本文件是人读投影。勾选不是交付判据，gate 才是。
> 依据：`openspec/changes/tide-dashboard/notes/2026-12-12-human-board-requirements.md`（用户 18:30 交办）。

## 1. 数据面（三读面 + ask 入账 + 诚实性）

- [x] 1.1 新增 `facet/tide-human-board.js` 三个纯投影：`buildAttentionQueue`（failed → blocked → 待裁决 → 在跑；failed 带判词摘要与恢复路径、blocked 带缺失项、在跑带进度）、`buildStoryPanorama`（复用 `scripts/tide-blueprint.mjs::buildBoard`，按 domains 分组，透出 declaredStatus/verdict/场景覆盖）、`buildActivityFeed`（task_events 倒序 + change 过滤 + limit 默认 100 / 硬上限 200 + since）。三个 builder 都返回 `{ok, sources, sampledAt, ...}`，DB 不可读返回 `{ok:false, error:{reason}}`，可读无行返回 `empty.reason`。
  - 路由：`facet/tide-overview-routes.js` 挂 `GET /api/tide/attention`、`GET /api/tide/stories`、`GET /api/tide/activity`，沿用既有 `corsRead` + `resolveUser`；两个既有端点响应形状只增不改。
  - `task.ask` 入账：`lib/wave-ledger.js` 导出 `recordAskEvent`（截断 200 字符），`scripts/tide.mjs` 的 ask 分支在 `execFileSync` 前调用；无 sessionId 记 `missing_session: true`；写入失败 stderr 一行原因、不阻断 ask。
  - 新增 `scripts/probe-human-board.mjs --db <path> --json`：真台账跑一遍三投影并打印组序/计数/sources/sampledAt（b7 ② 的证据入口）。
  - 介入能力开关（b7 巡检①的纯函数层）：`buildAttentionQueue` 接收注入 posture，输出 `intervention: {available, reason}`；`available` 只在 `localMode===true` 时为 true。测试名固定含 `intervention availability`，托管/缺省 posture 必须为 false（负例）。
  - 验证：`node --test facet/tide-human-board.test.mjs`（16/16 通过）；`node --test --test-name-pattern='intervention availability' facet/tide-human-board.test.mjs`（1/1）；`node --test facet/board-dispatch.test.mjs`（7/7）；`node scripts/probe-human-board.mjs --db "$HOME/.facet/tide.db" --json`（真台账：failed 4 / blocked 7 / running 7 与 ledger 同集合，stories 6 产品 55 故事，activity total 5288，rc=0）。

## 2. 前端三视图 + 介入写面（仅 local）

- [x] 2.1 前端：`facet/web/src/HumanBoardView.tsx`（attention 首屏 / 故事热力网格 / 活动时间轴，`?view=` 深链，按响应次序渲染、不重排），`facet/web/src/App.tsx` 的 `viewFromHash` 接纳 `#/fleets?view=stories|activity`，`FleetsView.tsx` 接线入口；五语 copy 落 `web/src/locales/*/common.json`。
  - 固定文案（验收与 copy 都按这三条）：attention 标题 **我现在该关心什么**、故事视图 **产品故事全景**、活动流 **系统活动**。
  - 写面：`facet/tide-intervention-routes.js` 的 `POST /api/tide/intervene`（`{taskId, action: "rework"|"ask", text?}`），只在 `facet/index.js` 的 `if (localPosture.localMode)` 块内挂载（route-not-present）；顺序固定：校验 → 落事件（`task.rework` / `task.ask`）→ 触发 → `202 {eventId}`；无会话的 ask 返回 409。
  - **非 loopback 负例**（b7 巡检①）：按钮可见性只读 attention 响应的 `intervention.available`（服务端 posture 决定）；托管/非 loopback 下该值为 false，视图不渲染「要求返工」「追加指令」入口——不能因为卡片可返工就显示按钮。静态判据：`HumanBoardView.tsx` 含 `intervention.available`；行为判据：`node --test --test-name-pattern='hosted' facet/tide-intervention-routes.test.mjs`（托管 app 上路由 404）。
  - 验证：`node --test facet/tide-intervention-routes.test.mjs`（含 hosted app 上该路径 404、rework 落事件、无 session ask 409）；`node --test --test-name-pattern='hosted' facet/tide-intervention-routes.test.mjs`
  - 实施证据（2.1 卡，2026-12-12）：`node --test facet/tide-intervention-routes.test.mjs` → 15/15 pass（事件先于触发：注入 trigger 在运行时读回 `task.rework` 已在；implementer 路由 blocked→ready、coordinator 路由只记不动；无 session ask 409 且零 `task.ask`）；`--test-name-pattern='hosted'` → 2/2；`node scripts/check-locales.js` → all 7 bundles OK；`node --test scripts/test-unit-shard-coverage.mjs` → 8/8（`facet/*.test.mjs` 在车道内）；旁证 `facet/tide-human-board.test.mjs` 16/16、`facet/board-dispatch.test.mjs` 7/7。
  - ⚠ 未决（不属本卡白名单）：`node scripts/check-facet-image-modules.mjs` rc=1，点名 `facet/tide-human-board.js` 与 `facet/tide-intervention-routes.js` 未进 Dockerfile facet COPY 行（运行期 ERR_MODULE_NOT_FOUND）。需派一张改 Dockerfile 的卡，见 2.1 收尾汇报。

- [x] 2.2 审核 BLOCK2/BLOCK4 修复（2026-12-13 03:20 operator 立卡）：stories 读面 TTL 缓存 + probe 定时读者。
  - `facet/tide-overview-routes.js`：`createStoriesCache`（TTL 30s，命中 `sampledAt` = 缓存时刻、响应 `cached:true`；并发未命中共享一次 build，不叠加重算）。真台账实测：冷 5859ms → 热 3–5ms，stories=60 不变。
  - `scripts/tide-inspect.mjs`：`runBoardProbe` —— inspect 就是读者（`tide drive` 每 15s `--apply`）；节流 `TIDE_BOARD_PROBE_EVERY_MS`（默认 30min），判词落 `~/.facet/tide-board-probe.state.json`（坏了一次不只在窗口内可见，下一轮重印）；`--json` 带 `boardProbe`，失败时退出码 1。
  - 验证：`node --test facet/tide-human-board.test.mjs` → 20/20（含 TTL 命中/过期/并发合并 3 条、路由缓存断言、probe 读者节流与坏台账负例 2 条）。红绿对照：拆缓存命中 → 2 条打红；坏探针吞错 → 1 条打红；还原回绿。真台账 `node scripts/tide-inspect.mjs --json` → `boardProbe.ok:true rc:0`；真台账路由延迟 5859ms → 3–5ms（`cached:true`）。


## 3. 验收（真数据 + 真浏览器）

- [x] 3.1 真数据：`node scripts/probe-human-board.mjs --db "$HOME/.facet/tide.db" --json` —— attention 组序与计数必须与 `tide status` 同集合（现存 blocked/failed/running 行数逐项对上）。
  - 真浏览器：本地 `facet dashboard` 起在 :8080，`http://127.0.0.1:8080/#/fleets` 首屏出现「我现在该关心什么」；`?view=stories` 出现「产品故事全景」；`?view=activity` 出现「系统活动」；各留截图。
  - 诚实性：人为让 `TIDE_DB` 指向不可读路径，三读面均 `ok:false` + `error.reason`，界面是 ErrorState 不是 0。
  - 介入：真点一次 rework（或 ask），台账出现对应事件且返回 202/409 与 reason。

## 4. 审核

- [x] 4.1 审核岗按 spec delta 逐条对拍实现与证据，结论落 `openspec/changes/add-human-tide-board/notes/review.md`（`verdict: pass` 或 block + 理由），并复跑 `openspec validate add-human-tide-board --strict`。
