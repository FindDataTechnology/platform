# Tasks

三批可以并行推进，但建议按 B1 → B2 → B3 的顺序验收：B1 单独就能让「副驾看得见板子」成立，
并且它是**补规格欠账**（`web-chat-ui` 的「副驾携带看板上下文」今天只兑现了一半）。

## 1. B1 — 上下文真的进模型

- [x] 1.1 新建 `lib/copilot-context.js`：纯函数 `renderCopilotContextPrefix(ctx)`，输入
  `{line?, page?, board?, viewSummary?, selection?, pack?}`，输出万星同形的「非用户指令」前缀
  （措辞照 `fd-wanxing/wanxing-web/src/chat-core.js:355-366`，不发明新格式）。
  验证：`node --test lib/copilot-context.test.js`，覆盖「全空→空串」「只有 page」「含 board 与视图摘要」
  「注入尝试（换行/伪指令字样）不被当作分隔符逃逸」四种输入。
- [x] 1.2 在 `server/ws.js` 的 `prompt` 分支紧邻 `expandDocRefs` 调用点（`:569` 与 `:652`、`:663`
  三处，三处都要）拼上前缀，开关 `COPILOT_CONTEXT_PROMPT`（缺省关）。
  验证：`node --test server/ws.copilot-context.test.js` —— 用既有 ws 测试夹具断言
  (a) 开关关时不出现前缀，(b) 开关开且上下文非空时前缀出现在送进 `session.prompt` 的文本里，
  (c) 开关开但上下文为空时文本逐字节等于今天。
- [x] 1.3 `web/src/pages/ChatPage.tsx` 补齐 `copilot_context` 接收方（今天 `:74` 只收
  `copilot_pack`），把收到的 `{board, viewId, selection}` 合并进上下文 state；
  `:333` 的上下文条与送出给服务端的上下文读同一份 state。
  验证：e2e `copilot-dock.spec.js` 加一例——dock 打开后触发一次 `copilot_context`（模拟宿主切板），
  上下文条文本随之变化。
- [x] 1.4 清除上下文时同时清 URL 参数与 state；加一条「清除后下一回合前缀为空」的断言。
  验证：同上 e2e 文件加一例：清除 → 发送 → 抓 `/api` 侧收到的 prompt 文本（测试夹具可注入
  `session.prompt` 的 spy）里不含「宿主页面提供的上下文」。
- [x] 1.5 `CopilotDock.tsx:208`/`:252` 的 postMessage 处补注释：**该通道只做界面同步，永远到不了模型**，
  上下文送达走 1.1 的前缀。防止下一个人拿它送上下文。
  验证：读注释即可（`grep -n "只做界面同步" web/src/components/CopilotDock.tsx`）。
- [x] 1.6 在 `action-registry.js` 登记 `board.read`（`risk: read`，`tool: board_read`），
  并实现 `lib/board-read-mcp.js` 的 `board_read` 工具：
  `{line?, blockId?}` → 无 `blockId` 时返回 `{line, title, catalog:[{id,type,tab,title}], view:[{blockId,tab,order}]}`；
  有 `blockId` 时额外返回该块 `data`。
  验证：`node --test lib/board-read.test.js` —— 三种情形（无 blockId 不带 data、有 blockId 带 data、
  未知 blockId 报错不静默返回空）。
- [x] 1.7 确认 `board_read` 进得了副驾可见面：跑既有 `copilot-presets.js` 的形状判定测试，
  断言「白名单含 `board_read` 且不含任何写工具的 pack 会被解析为聚焦助手」。
  验证：`node --test lib/copilot-presets.test.js`（扩一条用例；既有用例必须全绿，证明形状判定没被放宽）。
- [x] 1.8 B1 文档：`docs/` 就地补「副驾上下文怎么送达」一段（前缀形状 + 开关 + 为什么不用 WS 新字段）。
  验证：文档内链接的两个文件路径真实存在。

## 2. B2 — 看板 = catalog × view，加上 chart 块

- [x] 2.1 `lib/board-adapters.js`：把 `fetchBlocks()` 的返回语义在文档与路由层改称 `catalog`
  （函数名不改，避免 5 个适配器逐个改名）；新增纯函数 `defaultViewFromCatalog(catalog)` →
  `[{blockId, tab, order}]`（按原顺序）。
  验证：`node --test lib/board-adapters.view.test.js` —— 对 facet 与 wire 两个适配器的真实返回，
  `defaultViewFromCatalog` 的顺序与 tab 归属逐项等于原 catalog。
- [x] 2.2 新增纯函数 `resolveView({userView, defaultView})`：过滤已不存在的 `blockId`（不报错）、
  按 `order` 排序、去重。留 `shortcut:` 注释说明只支持用户级。
  验证：单测四例（空 userView 等于 default；引用已下线 blockId 被过滤且其余保留；order 生效；重复 blockId 去重）。
- [x] 2.3 `db.js` 增 `getPreference/setPreference` 的 `board.view.<line>` 读写包装（复用既有 k/v，
  不新增表、不加迁移）。验证：`node --test db.board-view.test.js` —— 写入后读回、
  非法 JSON 读作缺省、`null` 删除键。
- [x] 2.4 `server/routes/boards.js`：`GET /api/boards/:line` 返回
  `{...原字段, catalog, view, blocks}`，`blocks` = 合并结果；`view` 为空时 `blocks` 逐字节等于
  今天适配器输出（含 tab 派生顺序）。
  验证：`node --test server/routes/boards.view.test.js` —— 用真实 facet 适配器夹具断言
  「未配置视图时新响应体里的 `blocks` 与改造前快照一致」。
- [x] 2.5 `BoardsPage.tsx` 迁到读 `catalog` + `view`，`tabsOfBlocks` 改读 `catalog`；
  块被视图过滤掉时不渲染但不报错，若过滤掉了 N>0 个块则显示一条板级提示（N 个块已不可用）。
  验证：e2e `boards-view.spec.js` 加两例（默认视图渲染与今天一致；mock 一个引用已下线块的视图 →
  渲染其余块 + 一条提示）。
- [x] 2.6 新增 `chart` 块类型渲染：`BoardsPage` 里用 `chartOption(payload)` +
  `<EChart>`（两者都已存在，只接线）；资源缺失或规格不可解析 → 该块降级为「不可用 + 原因」。
  验证：e2e `boards-chart.spec.js` —— 资源存在时渲染出 canvas/echarts 实例；
  资源缺失时出现降级文案，同板其他块正常。
- [x] 2.7 `action-registry.js` 登记 `board.view.set` / `board.view.reset`（`risk: write`、
  作用域「本人所见」、带可读影响面模板「将出现 X 块、将消失 Y 块」）。
  验证：`node --test lib/action-registry.test.js` 扩两例（两动作已登记且风险档为 write；
  动作的 `tool` 不属于任何写工具白名单 → 断言它根本不声明 `tool`，只经提议通道）。
- [x] 2.8 `lib/action-executor.js` 加两个动作分支：写 `user_preferences` → 广播 `board_changed`。
  越界目标（非本人 / 非本线）直接拒绝。
  验证：`node --test lib/action-executor.board-view.test.js` —— 执行后偏好被写、事件被广播；
  目标指向别的用户时拒绝且偏好不变。
- [x] 2.9 视图动作进副驾可见面：`propose_action` 的注册表里可提议，但**不新增工具**。
  验证：e2e 一例 —— 在副驾里提议 `board.view.set`，出现 ActionCard，确认后看板重排且页签/滚动保持。
- [x] 2.10 B2 文档：README/CONTEXT 里补「看板 = catalog × view」与「chart 块只引用资源」两段。
  验证：文档描述的字段名与 `GET /api/boards/:line` 实际响应逐项对得上（抓一次真实响应核对）。

## 3. B3 — 副驾壳按 card 渲染

- [x] 3.1 `packages/core/src/lib/copilot-card.ts`：`resolveCopilotCard(surface, {deployment, role, user})`
  纯函数 + 类型定义（三轴）。与 `resolveLayout` 同风格、可单测。
  验证：`pnpm -C packages/core test` 或既有 core 测试入口，覆盖「三层全缺省」「只覆盖 shell」
  「用户覆盖单轴不影响另两轴」。
- [x] 3.2 部署层读 env `COPILOT_CARDS`（JSON），非法 JSON 时**降级为无配置并 warn**，不抛出。
  验证：单测三例（合法 JSON 生效、非法 JSON 降级且 warn、缺省无配置）。
- [x] 3.3 `CopilotDock.tsx`：删掉 `:320` 的写死尺寸与 `:69` 的 `DOCK_SIZE_KEY` 单值存储，
  改为读 `resolveCopilotCard("dock")` 的 `shell`；用户手动调整存
  `user_preferences` 的 `copilot.card.dock`（只写 `shell.size`，不写整张 card）。
  验证：e2e `copilot-dock.spec.js` 扩两例 —— 部署层声明非默认尺寸时 dock 以该尺寸打开；
  用户手动拖动后重新打开保持用户值，且部署层配置未被修改（通过 `/api/copilot/cards` 读回断言）。
- [x] 3.4 `GET /api/config` 增加 `copilotCards`（additive）。
  验证：`node --test server/routes/config.test.js` —— 无配置时返回空对象，有配置时返回解析后的 card。
- [x] 3.5 五语 locale：`copilot.card.*` 文案（位置/尺寸/默认展开/助手），避免「这一面的助手」这类
  （实施说明：B3 范围内没有配置 UI，因此没有为不存在的控件造 `copilot.card.*` 键；改为把 dock 上三处硬编码中文——标题/关闭/加载——补成五语 `copilot.title`/`closeLabel`/`loading`。配置面的文案属于 design 的 Open Question 2，随管理面一起做。）
  暗示按面隔离的措辞（cell 级预设限制）。验证：跑既有 locale 覆盖检查脚本，五语无缺键。

## 4. B4 — 四面对齐（本仓只出契约）

- [x] 4.1 在 `docs/` 写《跨面副驾契约》一页：四个面（chat / dock / zhiyu / wanxing）各自声明
  `shell`/`context`/`tools` 三轴的取值来源，以及 asks/answers。
  验证：页面里每个面都点明「由本仓实现」还是「由他仓实现」。
- [x] 4.2 智语面（`surface="zhiyu"`）声明 card：确认按现行 `web-chat-ui` 它**不新增 dock 入口**，
  只声明它递交什么上下文。验证：e2e 断言 `/zhiyu*` 上仍无 dock 入口（已有用例保持绿）。
- [x] 4.3 主对话面（`surface="chat"`）声明 card，v1 默认「无宿主上下文条」。
  验证：e2e 断言 `/chat` 上无上下文条、无 dock 入口（保持今天行为）。
- [x] 4.4 万星接口契约：写一份「壹座将向万星宿主协议提交什么」的说明（`context()` 返回的键集），
  标注为**他仓待办**，不在本变更 tasks 里承诺实现。
  验证：说明中的键集与 `WanxingCopilotHost.tsx` 实际返回的键集一致。

## Workflow follow-up

- 本变更实现完成后按 `/opsx:sync` 把四份 delta 合入主 specs，再 `/opsx:archive`。
- B2 落地后再决定 design 的 Open Question 1（是否加 `board_view_edit` 提议辅助工具）——
  它不改变任何 spec。
- 万星侧实现（undelivered by design）需在 `fd-wanxing` 单独开一个 change，引用 4.4 的契约。
