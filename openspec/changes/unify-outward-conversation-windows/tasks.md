# Tasks

> 状态（2026-12-01，暂停·非废弃）：§1 的发布包已落地（`packages/chat-kit` → npm `@finddatatechnology/chat-kit@0.1.1`，行为零变化的前提未验）。其余未开始：萬星 `EmbedView`/`ChatView` 重写、四条线删 `SiteCopilot` 副本、AG-UI adapter、`WindowSession` 信封。续作前置：`unify-conversation-surface` 的 `CHAT_KIT` 部署开关先落地——否则外窗重写没有可回退的实现。
> 状态（2026-12-02）：§1.2 有界推进（未完成）。源版本对齐已发布 0.1.1，壹座 `MessageBubble` 改为 import 发布包（parity shim，行为零变化），web 依赖/lock 已接，并加漂移门 `packages/chat-kit/test/consumer.test.mjs`。整体换包仍卡 §1.1：Composer/ChatHeader 等仍与 store 耦合，需先抽 ConversationController。
> 状态（2026-12-02，§1 prerequisite）：`packages/chat-kit` 新增 host-agnostic `SiteCopilot` loader（注入 `${origin}/copilot.js`，`navigate`/`location` 用 props 或 window 兜底，无 react-router/i18n/store 依赖）与 `WindowSession`/`Try` 信封（类型 + 校验构造器）。`node --test packages/chat-kit/test/` 19/19 绿。**仍未发布**：npm publish、版本/lock bump、四条线换一行挂载都未做。

## 1. 发布 ChatKit

- [ ] 1.1 从 `web/src/components/chat-kit` 抽出与宿主无关的组件与 controller，发布包 CI 通过
  - [~] 2026-12-02 有界推进（未完成）：发布包新增宿主无关的 `ConversationController` 契约与 `useConversationSnapshot`（`packages/chat-kit/src/controller.ts`，结构与 `fd-conversation-kit` 兼容、无 store 依赖），并新增一个由注入 controller 驱动的 `Composer`（`src/Composer.tsx`）+ SSR 注入测试（`test/controller.test.mjs`，同进程用两个 controller 渲染出不同 send/stop 态，证明非单例）。壹座现有 store 路径未改。仍待：ChatHeader/ActionCard/turns 等 store-bound 组件改为注入、发布包版本与 CI 接线
  - [~] 2026-12-02 续（未完成）：发布包新增宿主无关 `AssistantTurn`（`src/AssistantTurn.tsx`，从注入 controller 的 snapshot 读 turn 的 `blocks`/`streaming`/`connectionLost`/`interrupted` 与 `status`，宿主经 `renderBlock` 接管 toggleBlock）+ SSR 注入测试（`test/turn.test.mjs`：同进程三个 controller 渲染出不同 streaming/status/断线文案，证明非单例）。壹座 store 路径未改。仍待：ChatHeader/ActionCard/ControlStrip 等改注入、发布包 CI
  - [~] 2026-12-02 续（§1 prerequisite）：新增 `SiteCopilot`（`src/SiteCopilot.tsx`，一行挂载注入 `${origin}/copilot.js`，导航/位置经 `navigate`/`location` props 注入、缺省退回 `window`，未 `enabled` 时零注入）+ `test/site-copilot.test.mjs`（源检查无 react-router/i18n/store、SSR 渲染空节点）；新增 `WindowSession` 校验构造器（`src/window-session.ts`：placement/identityKind/quotaSource/trialEligible/theme，未知身份=anonymous、额度不可得=unavailable、非法枚举/非 `--fd-chat-*` token 直接拒）+ `Try(target, context, firstPrompt)`（`src/try.ts`：target kind/id 校验、context/firstPrompt 只裁剪不分发）+ `test/window-session.test.mjs`。`node --test packages/chat-kit/test/` 19/19 绿。仍待：发布包 CI 接线
- [ ] 1.2 发布 `@finddatatechnology/chat-kit` 并让壹座内窗改用它（行为零变化）
  - [x] 2026-12-02 CI 发布接线：`.github/workflows/chat-kit-publish.yml`（tag `chat-kit-v*` 或手动 dispatch；npm OIDC trusted publishing，手动 dispatch 默认 `npm pack --dry-run`）。发布动作本身未做（未 publish、未 bump 版本）
  - [x] 源版本对齐已发布 `0.1.1`；壹座 `MessageBubble` 改由发布包渲染（宿主 token 经 `className` 注入，行为零变化）；web 依赖/lock 接包；新增 `packages/chat-kit/test/consumer.test.mjs` 漂移门
  - [~] 2026-12-02 有界推进（未完成）：发布包新增宿主无关的 `ChatHeader`（`src/ChatHeader.tsx`，注入 `slice`/`boundCluster`/`onRename`/`onOpenMenu`/`actions`，无 store 依赖）+ 注入渲染测试（`test/chat-header.test.mjs`，同进程两个 slice 渲染出不同标题/集群/菜单态）。壹座 `web/src/components/chat-kit/ChatHeader.tsx` 仍走 `useChatStore` 默认路径、行为未变；整体换包仍待 ActionCard/turns 抽离与发布包版本/CI 接线。
  - [~] 2026-12-02 有界推进（未完成）：发布包新增宿主无关的 `ActionCard`（`src/ActionCard.tsx`，注入 `proposal`/`transport`（approve/reject 由宿主实现，组件不 `fetch`）/`labels`/`onNavigate`，无 i18n/router/store 依赖）+ 注入渲染测试（`test/action-card.test.mjs`，pending 与 executed 两份 proposal 同进程渲染出不同确认面/结果面）。壹座 `web/src/components/chat-kit/ActionCard.tsx` 仍走 `useTranslation`/`useNavigate`/原始 fetch 默认路径、行为未变；整体换包仍待 UserTurn/ToolBlock 等剩余 store-bound 组件抽离与发布包版本/CI 接线。
  - [~] 2026-12-02 续（未完成）：发布包新增宿主无关 `UserTurn`（`src/UserTurn.tsx`，注入 `text`/`onEdit`/`taskSummary`/`labels`，无 i18n/lucide/store）与通用 `ToolBlock`（`src/ToolBlock.tsx`，注入 `block`/`onToggle`/`labels`/`renderName`/`preview`/`footer`/`renderSpecial`，特殊卡与入参标签由宿主 render 注入，无 store/fetch/i18n/icons）+ 两组 SSR 注入测试（`test/user-turn.test.mjs`、`test/tool-block.test.mjs`：同进程不同 props 渲染出不同文案/状态，证明非单例）。壹座 `web/src/components/chat-kit/{UserTurn,ToolBlock}.tsx` 仍走 store 默认路径、行为未变。待：ControlStrip/turns 其余部分抽离、发布包版本 bump 与 CI 接线、壹座实际切到注入路径。
  - [~] 2026-12-02 续（未完成）：发布包新增宿主无关 `ControlStrip`（`src/ControlStrip.tsx`，注入 `controller`（运行时配置投影，含 status/models/current*/pendingConfig/permissionOptions/liveControl 等）、`send`（本地 `ControlStripMessage` 联合，宿主更宽的 `ClientMessage` 可直接赋入）、`onOpenCommands`/`onAttach`/`onVoiceFile`/`pickWorkdir`/`onSignIn`/`trailing`/`labels`；i18n 文案、路由 Link、lucide 图标、shadcn Dialog 全部改为注入或内联字形/原生 dialog，无 `useChatStore`/`@platform/core`/zustand/react-router/react-i18next/lucide）+ SSR 注入测试（`test/control-strip.test.mjs`：同进程 connected 与 disconnected 两份 controller 渲染出不同的禁用态/权限/模型/计量/effort 面）。壹座 `web/src/components/chat-kit/ControlStrip.tsx`（及 `hooks/useControlStripController`）仍走 store 默认路径、行为未变。仍待：发布包版本 bump 与 CI 接线、壹座实际切到注入路径。
  - [~] 2026-12-02 续（§1 prerequisite，**未发布**）：导出新增 `SiteCopilot`、`buildWindowSession`、`Try`（及 `WindowSession`/`TryTarget` 等类型）。**publish still required**：npm publish、版本/lock bump、四条线站点换一行挂载都未做；本步 source-only，壹座默认行为未动。
  - [~] 2026-12-02 有界推进（未完成，**首个壹座切注入组件的开关+适配器证明**）：新增独立渲染开关 `VITE_CHAT_KIT_COMPONENTS`（`web/src/lib/chat-kit-flag.ts::chatKitComponentsEnabled`，默认关，只有 `1`/`on` 开；与外壳开关 `VITE_CHAT_KIT` 分离）。默认关时 `ChatPage` 仍渲染原 `ChatHeader`（该文件未改、不 import 发布包，行为零变化）；开时渲染新 `ChatHeaderKit`（`web/src/components/chat-kit/ChatHeaderKit.tsx`），由纯投影 `chat-header-adapter.ts::toChatHeaderProps` 把 store 的 active-session view（title/presetLabel/boundCluster + 回调/labels/actions）映射为发布包 `ChatHeader` 的注入 props。新门 `scripts/test-chat-kit-components.mjs`（5 项：开关默认关+仅 1/on 开、适配器投影、ChatPage 默认走 legacy/开走 kit、开时 import 发布包+走适配器、关时 legacy 不 import 发布包）本机 `node --test` 5/5 绿。**仍未完成**：其余组件（Composer/ControlStrip/ActionCard/UserTurn/ToolBlock/AssistantTurn）逐一切换、发布包版本/lock bump 与 npm publish、flag-on CSS 变量主题/样式接线、flag-on e2e parity。
  - [~] 2026-12-02 有界推进（未完成，**第二个壹座切注入组件的开关+适配器证明**）：复用 `VITE_CHAT_KIT_COMPONENTS`（仍默认关）。默认关时 `Chat` 仍渲染原 store-bound `AssistantTurn`（该文件未改、不 import 发布包，行为零变化）；开时渲染新 `AssistantTurnKit`（`web/src/components/chat-kit/AssistantTurnKit.tsx`），由纯投影 `assistant-turn-adapter.ts::toAssistantTurnController` 把 store 的单个 assistant turn + 连接状态映射成发布包 `AssistantTurn` 的注入 `ConversationController`（text/error 块改名 `host-text`/`host-error` 让发布包经 `renderBlock` 交回宿主的 `Markdown` 与错误卡，保住 markdown 与凭据 CTA）。新门 `scripts/test-chat-kit-assistant-turn.mjs`（5 项：开关默认关、适配器投影+快照稳定+未知状态降级、Chat 默认走 legacy/开走 kit、开时 import 发布包+走适配器、关时 legacy 不 import 发布包）本机 `node --test` 5/5 绿。**仍未完成**：其余组件（Composer/ControlStrip/ActionCard/UserTurn/ToolBlock）逐一切换；AssistantTurn flag-on 仍缺 turn 级 copy/voice/regenerate/usage/artifact/分组折叠；发布包版本/lock bump 与 npm publish、flag-on CSS 变量主题/样式接线、flag-on e2e parity。
- [x] 1.3 四个 adapter 单测：WS / A2A / room-SSE / AG-UI

## 2. 萬星外窗

- [x] 2.0a 先统一窗口语法（不等 ChatKit 包）：嵌入件默认强调色=印章红（删藏青）、暗色随系统（删 `?mode=dark`）、ask 摘要两端同条、气泡/输入 2xl；已上线 `wanxing-web sha-0d33582`（run 46373404514 绿）
- [ ] 2.1 EmbedView/ChatView 改用 ChatKit + A2A adapter；`wx-md` 退役
- [x] 2.2 loader 回归：宿主零改动、未绑定零注入、上下文/意图不变
  - 2026-12-02：`wanxing-web/test/fixtures/copilot-host-contract.json` 钉宿主契约快照（global=WanxingCopilot、loaderApiKeys、`data-*` 属性集、四个 host→widget + 四个 widget→host 消息类型），`wanxing-web/test/copilot-loader.test.mjs` 钉 3 条 context/intent wire-byte golden；loader 单测 12/12、wanxing-web 全量 154/154；负例漂移 fixture 后自检 exit 1（2 红），还原复绿。源提交 `503fd1248` 已非 force 合入 fd-wanxing `origin/main`（merge `f93aea55d9fd`）。
- [x] 2.3 四条线站点删 `SiteCopilot` 副本，改发布包一行挂载
  - 2026-12-02：五仓（fd-shilun / fd-zhengxin / fd-lex / fd-juchuang / fd-zhesi）均接入发布包 `@finddatatechnology/chat-kit@^0.1.3` 并删本地 `SiteCopilot.tsx`（各 106 行）；实论/政心/剧创/哲思改由 `SiteCopilotMount` 包装发布包 `SiteCopilot` 一行挂载（line/lineName/navTargets），识律无活跃挂载点、只删副本并接依赖。五仓测试 46/33/128/29/36（按上述仓序）全绿，各仓 `tsc` 0 error。`opsx/copilot-kit-23` 已非 force fast-forward 合入 `origin/main`：merge `aa149736`、`26cc46c8`、`0e2fac9d`、`c5b44568`、`2fc3da0e`（按上述仓序）。

## 3. 智语与 law-bench/ERP

- [x] 3.1 智语访客接共享 `ZhiyuRoomClient`/`PollDriver`（transport 支持 token+tty endpoint override），消息改用 `RoomMessageBody`（Markdown）；新增 endpoint override 单测
- [ ] 3.2 law-bench assistant-ui 用 ChatKit 连接 `/copilotkit`（AG-UI），保留 runtime/工具面
- [ ] 3.3 ERP AG-UI interrupt → Ask/Proposal 卡
- [x] 3.4 智语访客片已上线 `sha-7c217dc`（源 paas 2e74d802b，快照 7c217dc）：四份同片滚动完成，0 重启

## 4. 验收

- [ ] 4.1 同一回合在五处 DOM 契约一致
- [x] 4.2 主题对比度、i18n 键位、无第二套 markdown 的 grep 门
  - 2026-12-02：`scripts/test-unify-outward-conversation-windows.mjs`（4/4 绿，单文件 `node --test`）覆盖 `--fd-chat-*` 明暗双主题 AA 对比度（宿主主题 pin，workspace 内可用 `FD_WANXING_CSS` 校真值）、五语 `chat.*`/`copilot.*` 键位相等、`react-markdown`/`renderMarkdown` 第二渲染器扫描。已知例外：`@finddatatechnology/chat-kit@0.1.3` 尚无 Markdown 渲染块，萬星 `wanxing-web/src/chat-core.js` 的 `renderMarkdown` 以显式 allowlist 保留（只认该文件的定义，调用点不算第二实现），发布包补上 Markdown block 后须删此例外。
- [ ] 4.3 首开/重开耗时记录
