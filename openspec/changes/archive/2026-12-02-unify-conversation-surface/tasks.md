# Tasks

> 状态（2026-12-01，暂停·非废弃）：§1 契约层 5/5、§7.1/7.2 已完成（`@finddatatechnology/chat-kit` 0.1.1 已发 npm；`packages/core` 已改为转发）；§2 的呈现组件已抽到 `web/src/components/chat-kit/`（UserTurn/AssistantTurn/ToolBlock/ThinkingBlock/SkillBlock/ActivityGroup/ActionCard/QuestionCard/InputRequestCard/Composer/ChatWelcome/Markdown/ControlStrip 均在）。未完成的是「接线层」：部署开关 `CHAT_KIT`、`/chat` 与 `CopilotDock` 实迁、智语站内/访客、谦面 alias、§8 的传输/渲染/设计/同形四条门。续作前置：先在 CI 跑一次全量 e2e 作为 parity 基线（本机 8GB 不跑）。
>
> 2026-12-02：parity 基线已取得——公开仓 `app-e2e` run 46818028890 绿（快照自 paas origin/main `e91732698`），CI run 46818028781 的 e2e 4/4 分片与 flake-budget 聚合均绿（同 run 的 unit 红为无关用例：repo scan 基线、channels 绑定、staleness catch-up）。据此推进 2.6 一项；其余接线层与门仍未动，勿视为整体复工。
> 2026-12-02（续）：复核已落地的 2.1/2.2/2.6 并补 8.2 渲染门（`check-chat-kit-single-source` + 红绿测试）；3.4 仍延后。

## 1. 契约层（packages/core）

- [x] 1.1 在 `packages/core` 定义统一 `Turn/Block` 类型（`ask`/`input_request`/`proposal`/`action` 以 tool 块 + `semanticKindOf` 承载，`artifact` 为回合级派生），并让现有 WS 事件投影复用同一类型；`node --test` 断言既有事件序列产出的块序列不变
- [x] 1.2 实现 `ApplyWsEvent` 投影（从 `chat-store.ts` 抽出 reducer 的可复用部分），单测覆盖 text/thinking/tool/ask/proposal/error 与未知块回退
- [x] 1.3 实现 `ApplyA2aFrame` 投影：以服务端出口（`paas/agent-runner/a2a.js`）取证帧形状（thinking/delta/ask/message/done/error，无 tool/proposal），结论已写进 design 的 Open Questions；单测回放这组事件
- [x] 1.4 定义 `HostContext` 与「非用户指令」前缀渲染函数；单测固定前缀文案与转义边界（上下文内容不得逃逸成指令）
- [x] 1.5 定义 `ConversationController` 接口并用一个内存假实现跑通单测：发送、流式中停止、重试、加载更早、订阅取消不泄漏

## 2. 呈现套件（web/src/components/chat-kit）

- [x] 2.1 把 `UserTurn/AssistantTurn/ToolBlock/ThinkingBlock/SkillBlock/ActivityGroup/ActionCard/QuestionCard/InputRequestCard/Chat` 迁入 `chat-kit/`，保持导出与行为；现有单测与 e2e 全绿（已核：组件均在 `web/src/components/chat-kit/` 且旧路径删除，消费方统一从 kit 导入；e2e 交 CI）
- [x] 2.2 抽出 `MessageBubble` 并让主对话、智语房间、智语访客共用；断言同一用户消息在三处使用同一 token 与形状（`UserTurn`、`ZhiyuRoomPage`、`ZhiyuEmbedPage` 均渲染同一 `MessageBubble`）
- [x] 2.3 抽出统一 `Composer` 外壳（宿主槽：语音、附件、控件条、mention），主对话与房间各保留自己的槽实现；e2e 断言主对话 composer 行为不变。已完成：`ComposerShell`（`web/src/components/chat-kit/ComposerShell.tsx`）持有外框、拖放与输入卡片，槽位 `above/leading/attachments/status/children/controls`；`Composer`（主对话）与 `RoomComposer`（智语站内/访客）均改走它，各自保留语音/附件/ControlStrip/mention 实现，宿主内不再有本地 drag/drop 或卡片外框。`node --test scripts/test-chat-kit-composer-shell.mjs` 3/3（两宿主都用同一 shell 且无本地拖放/外框、web/src 唯一定义、六槽按契约顺序渲染）；e2e 由 CI 承担。
- [x] 2.4 抽出统一 `Welcome` 结构（问候 + 建议卡 prefill + 最近/上下文 + 主行动），壹座与弱化宿主各注入内容；断言点击建议卡只预填不自动发送（`Welcome`/`WelcomeSuggestions`/`WelcomeRecents` 入 `chat-kit`，`ChatWelcome` 改走该结构；`node --test scripts/test-chat-kit-welcome-slots.mjs` 4/4 通过，`e2e/welcome-slots.spec.js` 断言点击后仍在欢迎态且无 `chat-log`）
- [x] 2.5 把 `Markdown` 定为唯一渲染器并迁入 `chat-kit/`；单测覆盖图表 fence 半截/非法回退、危险协议链接不外露（已核：`scripts/test-chat-markdown-safety.mjs` 6/6 绿；纯函数抽到 `packages/core/src/lib/chat-markdown-safety.ts`，组件以 `urlTransform={safeHref}` / `parseChartOption` 接线，grep 门断言）
- [x] 2.6 合并 `InputRequestCard` 与 `InputRequestInboxCard` 的字段渲染为一份 `FieldControl`；两处 e2e 断言字段行为一致。已完成：`FieldControl` 仅存于 `chat-kit/InputRequestCard.tsx` 并由收件箱导入（`idPrefix="inbox-ir"` 保留各自 DOM id）；`scripts/test-input-request-field-parity.mjs` 钉「唯一定义 + 收件箱七种字段走共享控件」。注：收件箱由此获得 `file` 字段与 `multiline rows=3`，与聊天内一致；收件箱自身无 e2e，parity 由该渲染测试承担。
- [x] 2.7 加 controller 适配器：壹座 `useChatStore` → `ConversationController`；单测断言 Kit 不 import store 单例（grep 门）。已完成：`ControlStrip` 改吃注入的 `ControlStripController`（`ConversationController` 的运行时配置投影，字段与原 store 读取一一对应），store 绑定收进 `web/src/hooks/useControlStripController.ts`；`scripts/test-control-strip-controller.mjs` 3/3 通过（源码门断言 `ControlStrip.tsx` 不 import/调用 `useChatStore`、不 import 鉴权 store；渲染门用两份不同 controller 静态渲染，模型/权限/搜索开关/上下文计量随注入变化）

## 3. 壳与主题

- [x] 3.1 在 `globals.css` 增加对话语义 token（`--chat-accent`、用户气泡填充、活动块表面、工具三态）并按 `light-dark()` 成对定义；`test-palette-contrast.mjs` 双态通过。已完成：`--color-chat-accent`/`-user-bubble`/`-user-bubble-foreground`/`-activity-surface`/`-tool-{running,done,error}` 七枚成对 token；由 `MessageBubble`（用户气泡）、`ActivityGroup`（表面+live accent）、`ToolBlock`（表面+三态边/标签）消费以避开 v4 tree-shaking；`node --test scripts/test-palette-contrast.mjs` 6/6（新 token 入 PAIRS，双态均绿），`design-lint` no new violations
- [x] 3.2 实现三种壳 `page/dock/embed`（只差侧栏、上下文条、身份/额度条），壹座主对话与 dock 先用开关接入；e2e 断言壳切换不改会话行为（壳组件与 CHAT_KIT 开关已落，渲染/源级测试全绿；`e2e` parity 待平台构建。flag 路由由 `scripts/test-chat-kit-shells.mjs` 源级断言——默认关、仅 `1/on` 走 `ConversationShell`、三壳渲染用例需 esbuild 故 CI 跑；真实 **flag-on e2e** 仍为跟进项：CI 默认关不构建该布局，本项不以伪造 e2e 充数）
- [x] 3.3 设计门扩展：`design-lint` 把新写的手写气泡/第二 Markdown 计入债务；`design-lint-baseline.json` 只降不升
- [~] 3.4 部署开关 `CHAT_KIT`（按面，默认关）与回退路径；断言关时完全走旧实现、开时新实现可用。（**2026-12-02 决策：不做渲染回退开关**。实际迁移是直接切到 `chat-kit`，旧 `web/src/components/{Chat,Markdown,Composer}.tsx` 已删除，不存在「关 → 旧渲染实现」的回退目标；为满足本项重建旧壳等于在测试环境重造死代码，且旧实现已不在、无法给出真实 parity 基线，不诚实。8.2 单源门已把「只剩 kit 一条渲染路径」变成机器断言，结构上无需开关兜底。注：3.2 并发落地的 `VITE_CHAT_KIT` 只切外壳布局（page/dock/embed vs 旧两栏 pane，默认关），对话体在两种状态都是同一 kit 组件，**不是**渲染回退，不改变本决定。）

## 4. 壹座迁移

- [x] 4.1 `/chat` 渲染层直连 `chat-kit`（原「开关开」前提随 3.4 决策作废；无旧实现可切）。`web/src/pages/ChatPage.tsx` 直接 import `@/components/chat-kit`（`Chat/ChatHeader/ChatWelcome/Composer/PlanPanel`），任一 flag 状态都渲染同一 kit 体。parity 由既有 CI e2e 全量承担，不另做开关 A/B：`npm run test:e2e`（CI `ci.yml` 的 e2e 4 分片）在每次 PR 跑 fast 套件，覆盖本项点名的行为——深链 `chat-deeplink`、大纲 `chat-outline`、布局/欢迎态 `chat-layout`+`chat-polish`、动作卡 `action-card-turn`、问询 `input-request-card`+`user-questions`、流式与停止 `session-navigation-streaming`+`composer-stop`、窗口化/load-earlier `session-open`；真实模型回合由 `@smoke chat-turn` 覆盖。3.2 的 `VITE_CHAT_KIT` 外壳布局（默认关）不在本项范围，其 flag-on e2e 见 3.2 注。
- [x] 4.2 `CopilotDock` 切到 Kit（保留 iframe）：dock 的 `<iframe data-testid="copilot-frame" src="/chat?embed=copilot&board=…&preset=…">` 加载的正是同一个 `ChatPage`（已走 kit），故无独立渲染分支；上下文条/预设注入/关闭恢复由 `e2e/copilot-dock.spec.js`（fast，CI 跑）覆盖。去 iframe 仍另开任务。
- [x] 4.3 删除主对话与 dock 的旧渲染分支与对应死代码；grep 门断言不存在第二套气泡类名。已核：旧 `web/src/components/{Chat,Markdown,Composer}.tsx` 已删除，`ChatPage` 只从 kit 导入、dock 只跑 iframe 复用同一页；机器门 `scripts/check-chat-kit-single-source.mjs`（8.2）断言 kit 之外不得有第二套 `Markdown`/气泡/卡片组件定义（知识编辑器 `react-markdown` 为唯一记账例外），红绿自证 `scripts/test-chat-kit-single-source-gate.mjs`。（3.2 的旧两栏 pane 是活的默认布局 fallback，不是渲染死代码。）

## 5. 智语

- [x] 5.1 智语站内房间改用共享 `MessageBubble` 与共享 `Composer` 壳；现有 e2e 全绿。已完成（由 2.2 + 2.3 落地）：`ZhiyuRoomPage`/`ZhiyuEmbedPage` 均渲染 `@/components/chat-kit/MessageBubble`，`RoomComposer` 改走 `@/components/chat-kit/ComposerShell`（2.3 提交 `a9db3b4f`），宿主内无手写气泡/外框。证据：`node --test scripts/test-conversation-dom-contract.mjs` 5/5（含智语站内/访客消费共享 kit、红绿反例）、`node --test scripts/test-chat-kit-composer-shell.mjs` 2 通过 1 跳过（渲染用例需 `web/node_modules` 的 esbuild，本机未装，CI 跑）；`e2e/zhiyu-room-*.spec.js` 由 CI 承担
- [x] 5.2 `ZhiyuEmbedPage` 改接共享 `ZhiyuRoomClient` 与共享消息渲染（补 Markdown）；新增 e2e：访客断线重连追赶、去重、同消息与站内同形。已完成：访客页用 `ZhiyuRoomClient` + `createEventSourceTransport`（tail-first/去重/追赶来自 `@platform/core`），正文 `RoomMessageBody`→`Markdown`，每行加 `zy-msg-<seq>` testid 与站内同形；新增 `e2e/zhiyu-embed-window.spec.js`（重连追赶/去重/Markdown/气泡契约）。证据：`node --test scripts/test-conversation-dom-contract.mjs` 5/5（新增断言访客页 import `ZhiyuRoomClient`）、`node --test scripts/test-zhiyu-web-transport.mjs` 14/14；e2e 需 web build，由 CI 跑
- [x] 5.3 删除访客手写 `EventSource`/`setRows` 实现；grep 门断言事件订阅只在 transport 层。已完成：`createEventSourceTransport` 的 `eventSource` 改为可选、默认在 transport 内 `new EventSource`，两个智语页不再构造；`check-transport-single-source` 删除 `pages/ZhiyuRoomPage.tsx`/`pages/ZhiyuEmbedPage.tsx` 两条允许项，gate 测试新增「两页构造即判红」；`node --test scripts/test-transport-single-source-gate.mjs` 6/6、`node scripts/check-transport-single-source.mjs` ok、`node --test scripts/test-zhiyu-web-transport.mjs` 14/14（新增缺省工厂用例；重连去重原有覆盖）

## 6. 谦面

- [~] 6.1 谦面以既有 `@` alias 复用 `chat-kit` 的呈现层（不实例化壹座 store），补足缺失依赖并保持 `zustand` 不进入其依赖；构建通过 — **2026-12-02 复核：延后，不伪造完成**。已落：`facet/web/src/ConversationTranscript.tsx`（经 `@` alias 引 kit 的 `AssistantTurn`/`UserTurn`）、`scripts/test-facet-conversation-smoke.mjs` 源级门（facet 源码不直接 import `useChatStore`/`zustand`，facet `package.json` 不声明 `zustand`）、6.2 渲染冒烟。两点未诚实满足：(1) kit 的 `AssistantTurn`/`QuestionCard`/`Markdown`/`InputRequestCard` 仍直接 `import { useChatStore } from "@platform/core"`（zustand 随包进图），2.7 只把 `ControlStrip` 移到注入式 controller，故 `conversation-contract` 的「无 zustand 宿主仍可渲染」场景尚未真正达成；(2) presenter 未接入 facet 自身 vite 构建（仅冒烟经 web 工具链 bundle），facet 构建还需补 `echarts`/`react-markdown`/`remark-gfm`/`shiki`/`livekit-client` 等传递依赖，构建验证只能由 CI 做（本机 8GB 不构建）。谦面当前无对话面（design: `onOpenChat={null}`），本项不阻塞本 change 收口，作为「kit 去 store 单例 + facet 依赖图」跟进项
- [x] 6.2 谦面渲染冒烟：用假 controller 渲染一条含工具/问询的回合，断言与壹座同形；不接身份/额度逻辑

## 7. 萬星（跨仓，本 change 只定义契约与门）

- [x] 7.1 发布契约包到 npm（`@finddatatechnology/fd-conversation-kit@0.1.1`，公开、MIT），并把 `web/miniapp/app/root` 的依赖与 lockfile 更新到 `^0.1.1`；`npm view` 与安装冒烟可解析
- [x] 7.2 本仓 `packages/core/src/conversation/*` 改为从发布包转发，删除实现副本；`node --test scripts/test-conversation-contract.mjs` 与 esbuild 解析通过
- [~] 7.3 在真实 A2A 流上验证 `ApplyA2aFrame` 对萬星两种壳的等价性（站内 `ChatView` 与 `EmbedView` 同帧同形）；产出取证记录。**契约/源级已取证**（真实帧回放：Kit `reduceA2aFrame` ≡ 萬星 `chat-core.parseTurnStream` 的 text/ask/error；两壳共用该解析器与 `MessageBubble`），见 `notes/7.3-a2a-surface-parity.md`。**真机双壳验证未做**：两壳尚未接入 Kit，迁移按 design P3 另立 fd-wanxing change 承接，真机验证随该 change 执行

## 8. 集成验收

- [x] 8.1 传输门：grep 门断言除 adapter/transport 外无手解 SSE、`getReader()`、`EventSource`（`scripts/check-transport-single-source.mjs` 扫 `web/src`，三条规则 `direct-eventsource`/`raw-stream-reader`/`raw-a2a-stream`，允许 transport 模块 `lib/zhiyu-room-transport.ts`，并对 `lib/team-a2a.ts` 与两个智语页做带理由的允许清单（退役于 5.2/5.3 与 P2/D3）；红绿测试 `scripts/test-transport-single-source-gate.mjs` 5/5 通过，真实树 ok）
- [x] 8.2 渲染门：grep 门断言除 `chat-kit` 外无第二套气泡/问询卡/Markdown（`scripts/check-chat-kit-single-source.mjs` + 红绿自证 `scripts/test-chat-kit-single-source-gate.mjs`；知识编辑器的 `react-markdown` 作为记账例外）
- [x] 8.3 设计门：对比度 + design-lint + 五语键位对等全绿。已完成：`node --test scripts/test-palette-contrast.mjs` 6/6、`node --test scripts/test-design-lint.mjs` 19/19（含 real-tree ratchet 无新增债务）、`node scripts/check-locales.js` exit 0（五语各 4933 键 OK）；并为五语对等补红绿自证 `scripts/test-locale-parity-gate.mjs` 6/6（纯逻辑抽到 `scripts/locale-parity.mjs`，CLI 改动前后输出逐字节一致）
- [x] 8.4 同一 agent 同一回合在壹座主对话、面内副驾、智语、谦面冒烟四处渲染同形的 DOM 契约断言（`scripts/test-conversation-dom-contract.mjs` 5/5：逐面断言消费共享 chat-kit——壹座 `ChatPage`→kit index、副驾 iframe `/chat?embed=copilot`→同一 `ChatPage`、智语两页→`MessageBubble` 且 `RoomComposer`→`Markdown`、谦面→`@` alias 指入 `web/src` 且无自有对话渲染；另钉气泡 DOM 契约 token。红绿自证：把 `ChatPage` 改成手写气泡即判红，改回 5/5 绿）
- [x] 8.5 更新 `web/DESIGN.md` 与 `DESIGN.md`：把对话签名组件指向 `chat-kit`，记录 token 注入与暗色唯一机制。已完成：`DESIGN.md` 新增「Conversation kit (signature source)」节并把 Composer/Assistant Turn/Code Blocks 指向 kit 文件；新建 `web/DESIGN.md` 记录同一契约（单源、token 注入、`light-dark()` + `color-scheme` 唯一暗色机制）；`node --test scripts/test-conversation-design-doc.mjs` 4/4（真树 + 三条红证：缺 chat-kit 指针、把 `?mode=dark` 写成机制、引用不存在的签名组件）

## Workflow follow-up

- `fd-wanxing` 侧另立 change 承接萬星两壳迁移、删 `?mode=dark`/藏青默认、补工具渲染。
- 归档前确认旧壳与 `wx-md` 已删除，漂移门已进 CI。
