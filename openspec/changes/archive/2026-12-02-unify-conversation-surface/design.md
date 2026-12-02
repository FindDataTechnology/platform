# Design

## Context

见 proposal「Why」。实现现状的关键约束：

- 对话状态机在 `packages/core`（纯 TS、无 DOM、传输注入），但呈现组件住在 `web/src/components`，只有壹座自己能用；谦面靠 Vite alias 零拷贝复用源码。
- `useChatStore` 是模块单例，这是 `CopilotDock` 必须用同源 iframe 的原因；任何共享呈现层都不能反向依赖它。
- 萬星是独立仓（`fd-wanxing/wanxing-web`，React 19 + Tailwind 4），有自己的 `chat-core.js`、SSE 解析、Markdown 白名单、身份阶梯与额度模型；它与壹座没有构建依赖。
- 谦面与壹座同镜像、不同入口；谦面**没有对话面**（`onOpenChat={null}`）。
- 壹座设计系统有机器门：`test-palette-contrast.mjs`、`design-lint.mjs`、五语 i18n 键位对等。

## Goals / Non-Goals

**Goals:**

- 一个对话模型、一个呈现套件、三种挂载壳，覆盖壹座/谦面/萬星。
- 迁移期间行为可回退：每面保留旧实现，开关切到新套件，parity 全绿后删旧。
- 品牌差异只由 token 注入，不产生第二套组件。
- 跨仓接入可验证、可防止就地改副本。

**Non-Goals:**

- 不统一身份与额度链。
- 不把智语房间事件时间线改成 turn 对话。
- 不做「构建/试用」语法升级（下一 change）。
- 不引入运行时外部依赖（CDN、私有 registry 拉取）作为构建前提。

## Decisions

### D1 契约放 `packages/core`，呈现放 `web/src/components/chat-kit/`

契约（turn/block/adapter/controller/HostContext）留在 `packages/core`：它是纯 TS、无 DOM，已有 WS 事件与 store 的先例，且谦面/小程序/萬星都该只依赖这一层。契约现已发布为公开 npm 包 `@finddatatechnology/fd-conversation-kit`（MIT，源码仓 `github.com/FindDataTechnology/fd-conversation-kit`，GitHub CI 绿）。本仓 `packages/core/src/conversation/` 只做转发，不再保存实现副本。React 呈现放进 `web/src/components/chat-kit/`：它是 壹座 的源码树，谦面用既有 alias 直接复用，无需新包与新构建。

**考虑过的替代**：新建 npm 包 `@finddata/chat-kit` 发布到私有 registry。否决：工作区无根 monorepo，发布链与配额成本高；先做单源，跨仓用源码包按需带出即可。

### D2 控制器注入，不依赖单例 store

`ChatKit` 只吃 `ConversationController`（`send/stop/retry/loadEarlier/subscribe` + 只读快照）。壹座用 `useChatStore` 实现它；智语访客用 `ZhiyuRoomClient`；萬星用自有 `chat-core` 包装。这样 `CopilotDock` 未来可以去掉 iframe（不再需要为隔离开新文档），谦面与萬星也能直接接入。

**替代**：继续 iframe 隔离。否决：新宿主无法 iframe 壹座（跨域/身份），且每开一个 dock 就多一整个 App 实例。

### D3 两个 adapter，不做通用事件总线

`ApplyWsEvent`（壹座）与 `ApplyA2aFrame`（萬星 `message/stream`）各自把原生帧投影到同一模型；adapter 之外禁止手解流。A2A 侧需补 tool/proposal 映射——先以一条真实响应验证帧形状，再决定映射表，不在设计期假设。

**替代**：让服务端统一输出一种事件。否决：跨仓、跨运行时（dsh vs wanxiang facade），改动面远大于客户端投影。

### D4 视觉：一套语法 + 各站强调色

结构、间距、字号、圆角、活动组、问询/提案卡、流式指示完全统一；强调色与品牌 chrome 由宿主 token 注入。壹座维持灯泡蓝与 `light-dark()`；萬星维持印章红。暗色只认 `color-scheme`（或宿主显式主题），删除嵌入件 `?mode=dark` 与藏青默认。

**替代**：三站全收敛到壹座蓝。否决：会动萬星既有设计系统文档与全站色，收益是把「不同产品」做成「同一产品」，与产品线品牌定位冲突；且用户诉求是交互奇怪，不是品牌统一。

### D5 跨仓分发：版本化源码副本 + 哈希漂移门

契约与（后续的）呈现层都以公开 npm 包发布；所有宿主用普通依赖 + lockfile 锁版本，升级＝改版本号，不再保存源码副本，也不再需要哈希漂移门。萬星侧改动另立 fd-wanxing change，本 change 只定义契约与接入方式。

**替代**：源码副本 + 漂移门（web-shell-kit 旧法）。否决：副本必然漂移、门只能事后报警；npm + lockfile 让版本可解析、可回滚。

### D6 迁移策略：双壳 + 开关 + parity 矩阵

每个宿主保留旧渲染，新增 `chatKit` 开关（部署配置，默认关）；按「契约 → 壹座主对话 → dock → 智语 → 谦面 → 萬星」顺序切换。每步以同一组真实回合（文本 + 工具 + 问询 + 提案 + 中断）跑 parity：DOM 契约（testid/结构）与截图一致才删旧壳。

**替代**：一次性替换。否决：对话面是主路径，回归面积过大；用户处于测试环境但仍需可回退。

### Decision (2026-12-02): 放弃渲染层 `CHAT_KIT` 回退开关

实际迁移**直接**切到 `chat-kit`，旧 `web/src/components/{Chat,Markdown,Composer}.tsx` 已删除——不存在「开关关 → 旧渲染实现」的回退目标（D6 的双壳+开关方案在本仓不可行）。为此重建旧壳等于在测试环境重造死代码，且旧实现已不在、拿不到真实 parity 基线，不诚实，故**放弃渲染层 `CHAT_KIT` 开关**（tasks 3.4 记 `[~]`）。替代证据：

- **parity**：由既有 CI e2e 全量承担（4.1/4.2）；fast 套件随每个 PR 在 CI 4 分片跑，覆盖深链/大纲/布局/动作卡/问询/流式/窗口化，真实模型回合由 `@smoke chat-turn`。不再有开关 A/B。
- **单一来源**：旧渲染死代码删除后，8.2 机器门 `scripts/check-chat-kit-single-source.mjs`（红绿自证 `scripts/test-chat-kit-single-source-gate.mjs`）断言 kit 之外无第二套 Markdown/气泡/卡片（4.3）。
- **范围澄清**：3.2 并发落地的 `VITE_CHAT_KIT` 只切**外壳布局**（`page/dock/embed` vs 旧两栏 pane，默认关），对话体在两种状态都渲染同一 kit 组件；它是布局切换，不是渲染回退，也不改变本决定。其 flag-on e2e 仍归 3.2 的独立跟进。

## Risks / Trade-offs

- **`useChatStore` 单例是最大耦合** → 先在 `packages/core` 定义 controller 接口，壹座用适配器包住 store；禁止 Kit 直接 import store。
- **A2A 流可能不含工具/提案事件** → P0 用真实 agent 响应取证；若确实没有，先只统一文本与问询，工具渲染留到服务端补帧后再开，不在客户端造假。
- **跨仓副本漂移/被就地改** → 哈希门 + 只读副本目录约定 + CI 失败可见；发布前跑门。
- **谦面无 `zustand`** → 谦面只接呈现层与自有 controller（不实例化壹座 store），依赖清单按实际需要补，不复制整套。
- **品牌差异被「统一」误伤** → 明确把额度、身份、matters、导出、大纲、计划面板列为宿主槽；代码评审以「同一语义是否有两种形状」为判据，而不是「像素是否相同」。
- **图省事继续 iframe** → 设计上允许 iframe 作为过渡，但契约测试要求 iframe 内外渲染同形，避免两代并存被遗忘。

## Migration Plan

1. **P0 契约**：在 `packages/core` 增补模型与两个 adapter、controller 接口、HostContext；不接线任何宿主。验收：单测 + 一条真实 A2A 响应回放。
2. **P1 抽 Kit**：把现有呈现组件搬进 `chat-kit/`，加 controller 适配器，壹座主对话先用开关切过去。验收：e2e 行为零变化。
3. **P1b Dock**：`CopilotDock` 切到 Kit（先保留 iframe，再评估去 iframe）。
4. **P2 智语**：站内与访客共用气泡/渲染；访客改用共享状态机。
5. **P2b 谦面**：alias 复用 Kit；不给谦面加速器身份/额度逻辑。
6. **P3 萬星**：另立 fd-wanxing change，接版本化 Kit、对齐两种壳、删 `?mode=dark` 与藏青默认、补工具渲染。
7. **收尾**：删旧壳、删 `wx-md`、设计门与漂移门进 CI。

回滚：每步独立开关 + 旧实现保留到删旧步骤；任何 parity 红即回滚该面开关。

## Open Questions

- ~~A2A 流是否已稳定携带工具与提案事件？~~ **已取证（P0）**：服务端 `paas/agent-runner/a2a.js` 的流式出口只发 `thinking`、`delta`（累计全文）、`ask`、`message`、`done`、`error` 六种事件；**没有 tool/proposal 事件**。因此 A2A 首期只渲染文本、思考心跳、问询与错误；工具卡的补齐需要服务端先发事件，客户端不得造假。萬星 facade 是字节透传，不改变这一事实。
