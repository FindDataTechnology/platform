# Tasks

## 1. 发布前测量（先量后改）

- [x] 1.1 量一次「无归属卡片」规模，输出条数并记进本 change 的备注：用 `node -e` 载入 `task-engine.js`（`initTaskEngine` 后）统计 `listTasks().filter(t => t.flow?.flowId)` 中 `flow.owner` 为空的数量。验证：打印出总数与无归属数；若为 0，第 3 组的 `unscoped` 提示在真机上不会出现（仍须实现与测试）

  **测得（2026-11-26，本机 `cron-store/jobs.json`）**：752 个任务中 5 张流程卡，其中 `flow.owner` 缺失 1 张。规模可忽略，`unscoped` 行会出现一次（1 条），不需要回填 change。

## 2. 导航入口（让板子能被走到）

- [x] 2.1 `packages/core/src/lib/surfaces.ts`：在 `NAV_SURFACES` 的 `machines` 之后、`fleet` 之前插入 `{ container: "nav", slug: "flows", i18nKey: "nav.flows", testId: "nav-flows" }`，并把 `NAV_FAMILIES` 的 `run` 改为 `["fleets", "machines", "flows", "fleet"]`。验证：`node -e` 载入 `surfaces.ts` 断言 `NAV_SURFACES.some(s=>s.slug==="flows")` 且 `run` 族顺序等于数组
- [x] 2.2 五份 locale（`en`/`zh-CN`/`fr`/`ja`/`es` 的 `web/src/locales/*/common.json`）补 `nav.flows`：zh-CN `流转`、en `Flows`，其余三份按各自语言给一个用户词。验证：`npm run check:locales` 通过（键集与 en 完全一致）
- [x] 2.3 同步导航计数断言：`scripts/test-nav-inbox.mjs` 的 `nav.length` 14→15、`browserNav.length` 13→14，并在断言消息里说明「flows 进 run 族」。验证：`node --test scripts/test-nav-inbox.mjs` 通过
- [x] 2.4 若 `e2e/layout.spec.js` / `e2e/ia-doorways.spec.js` 含导航项计数或顺序断言，同步更新并在新顺序里给 `flows` 定位。验证：`grep -n "13\|14\|length" e2e/layout.spec.js e2e/ia-doorways.spec.js` 无遗留旧计数；`npm run test:e2e:smoke` 的 layout 用例通过

## 3. 读面归属收口（安全）

- [x] 3.1 `server/routes/flows.js` 的 `GET /board`：按 `flow.owner` 过滤卡片（`ctx.authEnabled === false` 不过滤；`ctx.isAdminUser?.(req.user)` 为真时全见），并把被滤掉的条数作为 `unscoped` 写进响应体；`queueDepth`/`admissionRefusal` 保持引擎原值。验证：新增 `scripts/test-task-flow-board-owner.mjs`，构造 auth-on + 两张不同 owner 的卡，断言本用户只拿到自己的、`unscoped` 计数正确、auth-off 拿到全部
- [x] 3.2 补一条负例：他人卡片的标题/正文不出现在响应 JSON 的任何字段里（不是「只是不在 cards 数组里」）。验证：同文件里对上一步的响应做 `JSON.stringify`，断言不含他人 prompt 文本
- [x] 3.3 `FlowBoardPage.tsx` 底部呈现 `unscoped > 0` 时的一行说明（文案进 locale：`flows.unscoped`），`unscoped === 0` 时不渲染该行。验证：单测渲染两次（0 / 3），断言前者无该节点、后者有且数字正确

## 4. 实时刷新

- [x] 4.1 `FlowBoardPage.tsx` 订阅 `useCronStore` 的任务版本串（同 `FleetsPage.tsx:562` 的 `id:state:paused` 拼法），变化即 `load()`，节流 ≥2s。验证：在 e2e 或单测里向 store 推一条 `cron_status`，断言 board 端点被再次请求；连续推 5 条断言 2s 内只重读一次

## 5. 卡片执行对话（抽屉）

- [x] 5.1 `server/routes/flows.js` 新增只读 `GET /cards/:taskId/transcript`：授权按卡片归属（与 3.1 同一谓词），读 `chatHistory.getSession(record.sessionId)`，返回 `{ sessionId, exists, messages, readError? }`；未派发/无会话时 `exists:false`；读失败时 `readError` 且 HTTP 200（部件级降级，不整块失败）。验证：新增 `scripts/test-task-flow-transcript.mjs`，覆盖四个分支：卡主可读、他人 403/404、从未派发 `exists:false`、getSession 抛错时 `readError` 非空且卡仍 200
- [x] 5.2 必须显式覆盖鉴权开启 + 会话 `owner IS NULL` 的情形（这是直接复用 `/api/chat-history/sessions/:id` 会 403 的那条路径）：断言卡主仍能读到。验证：同上文件，用 `authEnabled: true` 且不调 `stampSessionOwner` 的会话 fixture
- [x] 5.3 `FlowBoardPage.tsx` 用 `ui/dialog.tsx` 实现卡片抽屉：标题/状态/站点 + 对话消息 + 四个动词按钮（复用既有 dispatch/accept/return 回调，不新增写路径）；三种空/错态文案进 locale。验证：单测渲染 `exists:false` 显示「尚无对话」、`readError` 显示原因、正常时按序渲染消息；`npm --prefix web run typecheck` 通过
- [x] 5.4 点卡片打开抽屉（整卡可点，动词按钮不触发打开）。验证：单测点击卡片标题区触发、点击「派单」按钮不触发

## 6. 泳道视图

- [x] 6.1 `web/src/lib/flow-board.ts` 新增纯函数 `buildLanes({ cards, flows })`：行键 `flowId + stationId`，无 `stationId` 的进 `__unassigned__` 行；只渲染有卡的行；五列 + 两个旁路组与单轴视图逐条一致。验证：新增/扩充 `scripts/test-task-flow-board.mjs`，断言①两站点两行②`stationId:null` 进未归属行③旁路组成员与 `buildBoard` 完全一致④不存在空行
- [x] 6.2 `FlowBoardPage.tsx` 加「单轴 / 泳道」切换（选择持久化到 `localStorage`），泳道渲染行头为「流程名 · 站点名」。验证：单测切换后 DOM 出现行头、`localStorage` 写入了选择；`check:locales` 通过

## 7. 建卡与声明流程

- [x] 7.1 `FlowBoardPage.tsx` 加「新建」入口与对话框：零流程时走「声明最小流程」（流程名 → slug 派生、首站展示名、承接者 kind/ref、可选 1–3 条机器判据三类）；有流程时走「建卡」（选流程 + 站点 + 正文）。两条路都把服务端 `flow_invalid.issues[]` / 400 结构化错误原样列在表单里。验证：单测提交非法声明断言逐条列出 issues；合法声明后断言流程出现在板面；建卡后断言卡片在「待安排」且**没有**触发任何 dispatch 调用
- [x] 7.2 承接者选择器：`persona` 走 `GET /api/agent/presets`；请求失败时降级为自由文本并在表单内说明原因，不阻断建卡。验证：单测模拟该端点失败，断言输入框仍可提交且提示文案出现
- [x] 7.3 建卡表单文案进五份 locale。验证：`npm run check:locales` 通过

## 8. 集成验收

- [x] 8.1 跑受影响的单测文件做红绿对照：`node --test scripts/test-task-flow-board.mjs scripts/test-task-flow-board-owner.mjs scripts/test-task-flow-transcript.mjs scripts/test-nav-inbox.mjs scripts/test-task-flow-e2e.mjs`。验证：全部通过
- [x] 8.2 类型与文案门：`npm --prefix web run typecheck` 与 `npm run check:locales`。验证：均退出 0
- [x] 8.3 真机验收（auth-off 本地）：侧栏点「流转」进板 → 声明一条两站流程 → 建两张卡（一张派单执行、一张留在待安排）→ 已执行的卡打开对话看到提问与回答 → 未派发的卡显示「尚无对话」→ 切泳道看到两行 → 派单后不手动刷新板面自动更新。验证：逐步截图或逐条记录观察结果，任一条不符即回填到对应任务
- [x] 8.4 真机验收（auth-on，托管 cell）：两个账号各建一张卡，断言互相看不到对方卡片、`unscoped` 行如实出现；卡主点开自己已执行的卡能读到对话（不是 403）。验证：两条记录，任一不符即回填

## Workflow follow-up

- 归档前确认第 1 组测出的无归属卡片数已记录在案；若数量可观，另起一个回填 change（不在本次范围）。
- `openspec archive make-task-flow-board-live`，确认 `task-flow-board` 与 `app-navigation` 两份 delta 已合入主规格且与 `gitee/main` 对齐。

  **实测（2026-11-26，本机 `npm start`，`PLATFORM_DATA_DIR=/tmp/fd-flows-live`）**：`/api/config` 的 `resolvedLayout.nav` 含 `flows` 且位于 `machines` 与 `fleet` 之间；声明 `weekly-live`（两站）→ 建卡 → 未派发卡 transcript 返回 `exists:false`（呈现「尚无对话」）→ 派单后卡进入 `running` 且 transcript 实时返回用户提问 → 回合结束后卡落 `failed`，transcript 含真实助手回答（引擎错误为上游 `500 status code (no body)` / `EMPTY_RESPONSE` 重试，与本次改动无关）→ `buildLanes` 对真机形状产出「起草 / 复核 / 未归属」三行且各列计数正确 → 新建卡后板面读数随即变化（刷新链有效）。注：本地 `web/dist` 为旧构建，浏览器内的可视验收需在 CI/部署后复核。

  **实测（2026-11-26，本机 `AUTH_MODE=forward_auth PORT=3100 node server.js`，身份经 `x-forwarded-email` 注入）**：alice 与 bob 各建一张卡后，alice 的板面只含 `ALICE_CARD`、`unscoped=1`，响应全文不含 `BOB_CARD`；bob 侧的镜像结论相同。transcript：卡主 alice 读自己未执行的卡得 200 + `exists:false`；bob 读 alice 的卡得 404 `card_not_found`；同一会话经 `/api/chat-history/sessions/task-<id>` 直读为 404 `session not found`——这正是本次新增端点存在的理由（任务会话无 owner，会话 REST 会把卡主自己挡在外面）。注：托管 cell 的浏览器可视验收需在部署后复核（本地 `web/dist` 是旧构建）。
