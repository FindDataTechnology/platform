---
stories:
  - us-st-three-faces
---

# Proposal

## Stories

- `us-st-three-faces`

## Why

`unify-conversation-surface` 收口了「对话怎么渲染」。但「用对话来构建」和「用对话来试用」这两件核心操作，今天仍是五种构建语法、四种试用语法：

- 构建：主对话切 architect 预设聊 / 空态按钮打开另一个 iframe 副驾 / 工作室单次 prompt + 侧栏采用 / 舰队模板表单 / 萬星五步部署表单（完全没有 AI）。
- 试用：市场装包后深链进对话 / 领域页「一句话试法」只给一段命令行 + 外链沙箱 / 萬星 `?q=` 预填直接进登录墙 / 工作室蓝图试跑一轮。
- 谦面更直接：装完 pack 的「下一步进对话」被 `onOpenChat={null}` 整块关掉，用户走到这里没有下一步。

用户因此要在每个面重新学一次「怎么让 AI 帮我做」和「怎么试」。既然 AI 对话是系统的核心交互模式，构建与试用就必须是**同一条对话语法**，表单与命令行只作兜底。

## What Changes

**构建语法：描述 → 草稿 → 评审 → 采用 → 落地**

- 把「AI 起草」从单次 prompt + 侧栏，升级为**常驻构建对话**：多轮细化，每轮产出的仍是结构化草稿；逐字段「采用/跳过」仍是唯一写门，provenance 与取消不变。
- 同一语法覆盖：工作室（agent/团队/pack）、壹座舰队/智语副驾、谦面创建面、**萬星部署**（新增「让 AI 帮我部署」：描述意图 → 部署草稿 → 确认 → 走既有 `POST /console/.../deploy`，表单保留为精细模式）。
- 空态主行动统一为「让 AI 起草」并打开该面的构建对话（带页面上下文），手工创建为次行动。

**试用语法：Try(target, context, firstPrompt) → 真跑一回合**

- 统一试用入口模型：`target`（agent / preset / pack / domain / team / deployment）、`context`（domain/pack/page/selection，按非指令前缀送达）、`firstPrompt`（预填，不自动发，除非显式 `autosend=1`）。
- 所有「试」入口落到同一交接：市场、领域页、萬星目录、工作室、谦面。命令行复制与外链沙箱降为次行动。
- 领域页与谦面领域页不再以「复制一段 CLI」作为唯一试法；主行动是进入带该领域上下文的试用对话。
- 谦面补回试用对话面（Page 或 Dock 壳），不再静默关掉装包后的下一步；没有运行条件时如实说明去哪试。

**人确认边界不变**

- 构建产物在「采用」前不写入；试用不改变任何对象状态；所有写动作仍走既有动作闸/REST。
- 预览/干跑仍由既有服务端通道（工作室预览沙箱、蓝图 trial）承担，不新增「假跑」。

**非目标**

- 不重做 `unify-conversation-surface` 的契约与呈现层（本 change 依赖它）。
- 不引入自动执行/自动发布：构建与试用都必须有一次人的确认。
- 不改既有部署、发布、动作闸的后端语义。
- 不把萬星部署表单删除：对话是首选，表单是精细模式。

## Capabilities

### New Capabilities

- `conversational-build`: 对话式构建的读/写边界、多轮结构化草稿、逐字段采用与 provenance、各构建面（工作室、舰队、智语、pack、部署）共用同一语法与空态入口。
- `conversation-trial`: 统一试用交接模型（target/context/firstPrompt）、所有「试」入口的同一落点、真实回合与诚实降级、命令行/沙箱作为次行动。

### Modified Capabilities

- `studio-ai-drafting`: 起草由单次调用升级为多轮构建对话；「采用」仍是唯一写门、逐字段评审与 provenance 要求不变。
- `pack-marketplace`: 安装后的下一步统一走试用交接；谦面不得静默关闭该入口。
- `facet-platform`: 谦面提供试用对话面（Page/Dock 壳），匿名或无运行条件时如实降级。
- `supply-studio`: 创建面的 AI 起草入口改为构建对话，空态主行动与次行动分离。

## Impact

- **代码**：`web/src/components/studio/AiDraftOverlay.tsx`、`web/src/pages/AgentStudioPage.tsx`（构建对话面板）、`web/src/pages/FleetsPage.tsx` / `ZhiyuPage.tsx`（空态与副驾入口）、`web/src/pages/DomainDetailPage.tsx`、`web/src/components/packs/PackDetailPage.tsx`、`web/src/lib/trialHandoff.ts`、`web/src/pages/ChatPage.tsx`（domain/trial 深链）、`facet/web/src/App.tsx`（恢复 `onOpenChat`）、`facet/web/src/DomainDetailView.tsx`、`facet/studio.js`（如需）。萬星侧：`fd-wanxing/wanxing-web/src/views/console/DeployWizard.jsx`（另立 fd-wanxing change）。
- **规格**：新增 `conversational-build`、`conversation-trial`；为 `studio-ai-drafting`、`pack-marketplace`、`facet-platform`、`supply-studio` 提供 delta。
- **依赖**：依赖 `unify-conversation-surface` 的契约与 `chat-kit`；不使用第二套对话实现。
- **验收**：每个构建面真跑「描述 → 草稿 → 逐字段采用 → 落地」一轮，可核对落库与 provenance；每个试用入口真跑一回合，拿到文本与至少一次工具/问询证据；谦面装包后下一步可达；萬星部署对话与表单走同一后端。
- **风险面**：构建对话若退化成「聊天窗 + 按钮」，等于没统一——验收以「同一份草稿可被多轮修改且逐字段采用」为准；试用必须对真 runtime 求值，不以接口 200 或静态截图代替。
