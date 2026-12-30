# mobile-app Specification

## Purpose
壹座通用客户端（安卓/iOS）：连接任意自建实例的官方移动 App——以设备配对登录（消费 device-pairing-auth 端点），承载与小程序对齐的聊天主链（WS 契约、会话、模型/角色选择、问询卡、产物、分享）加上实例管理，信息架构为底部五 Tab（对话/待办/定时任务/资源库/智语，以此顺序）。

## Requirements

### Requirement: First launch pairs the device against a chosen instance

The app's first launch SHALL ask for an instance address and a bind code with two entry paths: scanning the web Settings paired-devices QR (whose payload resolves both the instance origin and the 6-digit code — no typing), or typing the address and digits manually. The app SHALL generate an Ed25519 keypair on first run (private key only ever in the platform secure store), redeem the code at the instance's `POST /api/app/pair`, and persist the pairing locally. Pairing failures (wrong/expired code → 401, unreachable address, capability absent on `/api/config`) SHALL show a specific message and leave the pairing form usable; a paired instance SHALL persist across launches. An instance that answers `/api/config` without `capabilities.devicePairing` SHALL be reported as needing a server upgrade rather than failing silently.

#### Scenario: scan-to-pair in one capture

- **WHEN** the user scans the QR from the web Settings paired-devices section
- **THEN** the instance address and bind code are both filled from the scan and pairing completes with no typing

#### Scenario: wrong code leaves the form usable

- **WHEN** pairing is rejected with 401
- **THEN** the app shows the rejection reason and the pairing form remains usable for a fresh code

#### Scenario: older instance is named as such

- **WHEN** the entered instance's `/api/config` carries no `capabilities.devicePairing`
- **THEN** the app states that the server needs an upgrade instead of attempting pairing or reporting a network error

### Requirement: Every launch is a silent challenge login; revoked devices re-pair

For a paired device, launch SHALL silently request a challenge and sign it (`deviceId:nonce`, Ed25519) to obtain a fresh platform token — no UI beyond a connecting state. A `401 binding_required` (revoked or unknown) SHALL route the app back to the pairing screen with a re-pairing explanation; other auth failures during a session SHALL trigger one silent re-exchange before surfacing an error.

#### Scenario: silent launch

- **WHEN** the app starts with a stored pairing
- **THEN** it exchanges a signed challenge for a platform token without user interaction and lands on the chat tab

#### Scenario: revocation detected at launch

- **WHEN** the device's binding was revoked on the web and the app starts
- **THEN** the challenge exchange answers 401 and the app presents the pairing screen with a re-pairing explanation

### Requirement: The chat tab carries the full chat turn over the WS contract

The app SHALL connect over WebSocket using the same JSON message protocol as the web client (`prompt` in; `user`, `agent_start`, `text`, `thinking`, `tool_start`/`update`/`end`, `skill_use`, `done`, `error` out), reusing the shared core store. Streaming text SHALL render incrementally; a failed turn SHALL surface the error and leave the composer usable. Session history, model and persona selection (with the streaming guard), copy/regenerate actions, the question card, artifact strip, and collapsed secondary-activity groups SHALL behave with mini-program parity. The tab shell SHALL expose 对话 / 待办 / 定时任务 / 资源库 / 智语 as bottom tabs, in that order, with chat as the initial tab after pairing. The 待办 tab SHALL render the owner inbox (openspec: owner-inbox): the 等你 / 在途 segments over the same aggregation endpoint the web surface reads, with each item's approve-consequence text and its available actions; acting on an item calls that lane's existing endpoint, and a partially failing batch reports per-item receipts. The 待办 tab SHALL carry an unread badge derived from the 等你 count (route=owner open items, expired excluded — the same figure the web `nav-inbox-badge` shows), and an instance that does not advertise the inbox capability SHALL render the tab's honest absent state rather than an empty queue.

#### Scenario: a full turn streams

- **WHEN** the user sends a prompt on the chat tab
- **THEN** the assistant's streaming text renders incrementally and the composer is released when the turn completes

#### Scenario: question card gates the composer

- **WHEN** a turn ends with a pending ask
- **THEN** the interactive question card renders and gates the composer until resolved, matching mini-program behavior

#### Scenario: history and selection work as on the mini program

- **WHEN** the user opens history or changes model/persona mid-session
- **THEN** those surfaces behave with mini-program parity, including the streaming guard on selection

#### Scenario: 待办 tab carries the inbox

- **WHEN** a paired user opens the 待办 tab
- **THEN** the 等你 and 在途 segments render over the aggregation endpoint, each item carrying its approve-consequence text and its lane's actions
- **AND** an approval made here writes through that lane's existing endpoint, not a second path

#### Scenario: 待办 badge derives from 等你

- **WHEN** the 等你 segment holds three items
- **THEN** the tab badge shows three, and an expired item does not increment it

#### Scenario: 徽标缺席时不显示假计数

- **WHEN** 当前实例未提供待办聚合端点（旧实例）
- **THEN** 待办 tab 不显示任何徽标数字（不显示 0 冒充「清空」），并渲染该实例暂无待办面的诚实状态

#### Scenario: older instance degrades honestly

- **WHEN** the connected instance does not advertise the inbox capability
- **THEN** the 待办 tab renders the absent state instead of an empty queue, and the rest of the shell is unaffected

### Requirement: The socket survives app lifecycle events

Backgrounding SHALL NOT corrupt session state: when the app returns to the foreground, the client SHALL reattach/reconnect and resynchronize session state with the server (the core reconnect+resync path), and a reconnect that finds the token expired SHALL first run the silent re-exchange. A connection that cannot be re-established SHALL show the disconnected affordance with a reconnect action, never a dead UI.

#### Scenario: background and return

- **WHEN** the app is backgrounded mid-conversation and returns to the foreground
- **THEN** the socket reattaches and the visible session state matches the server's

#### Scenario: offline shows a recoverable state

- **WHEN** the instance is unreachable
- **THEN** the chat tab shows a disconnected state with a retry action instead of silently dropping messages

### Requirement: Assistant content renders markdown and charts with defined degradation

Assistant messages SHALL render markdown (headings, lists, code with monospace blocks, tables as scrollable content, and links) via a RN renderer over the shared parsing conventions. Markdown links SHALL be handled: a link whose target resolves to a file inside the agent workspace SHALL render as a file chip (the same `FileChip` affordance the artifact strip uses), and any other link SHALL render as a tappable affordance that copies the URL to the clipboard (a native app does not open arbitrary external links inline) — the same contract as the mini program. Chart-option parsing SHALL use the shared core parser rather than a client-local copy. Chart fences SHALL render in a controlled WebView hosting echarts fed the option JSON; a render failure or unsupported fence SHALL degrade to the raw code block — the same contract as the other clients. Rendering SHALL be light-theme only in v1.

#### Scenario: chart fence renders and degrades

- **WHEN** an assistant message carries a chart fence
- **THEN** the chart renders interactively in the embedded echarts view, and a failing render falls back to the raw code block

#### Scenario: markdown parity

- **WHEN** an assistant message carries headings, a list, and a code block
- **THEN** all three render distinctly with monospace code blocks

#### Scenario: 工作区文件链接渲染为 file chip

- **WHEN** an assistant message contains a markdown link whose target resolves to a file inside the agent workspace
- **THEN** the link renders as a file chip with the same preview/save affordance the artifact strip uses, not as literal markdown text

#### Scenario: 外部链接可点且复制

- **WHEN** an assistant message contains a markdown link to an external URL
- **THEN** it renders as a tappable affordance that copies the URL (link text not shown as raw `[text](url)`), matching the mini program's copy-to-clipboard behavior

#### Scenario: 流式/非法链接不炸

- **WHEN** an assistant message is still streaming a link or carries malformed link syntax
- **THEN** the partial content renders as text without crashing, and the completion re-render settles the link

### Requirement: Cron and resources tabs cover the mini-program surfaces

The cron tab SHALL list scheduled tasks with their schedule, state, and enable/disable control matching mini-program behavior; the resources tab SHALL list the resource library with preview for charts (embedded renderer) and, for files, metadata plus row actions matching mini-program behavior — at least open/return-to-source-session, rename, and delete, using the shared resource endpoints (not a second data path). Both tabs SHALL reflect server state on refresh.

#### Scenario: cron list and toggle

- **WHEN** the user opens the cron tab and disables a task
- **THEN** the task's state updates to match the server's response

#### Scenario: resources browse and preview

- **WHEN** the user opens a chart resource
- **THEN** it renders via the embedded chart renderer

#### Scenario: 文件资源行有可用动作

- **WHEN** 用户在资源 tab 看到一条 file 资源
- **THEN** 该行提供可用动作（至少：回到来源会话、重命名、删除），不再是点击无反应

#### Scenario: 回到来源会话

- **WHEN** file 资源的来源会话仍存在且用户选择回到来源
- **THEN** 客户端切到该会话（`switch_session`）；来源会话已不在时该动作如实不可用，不误跳

#### Scenario: 删除后列表同步

- **WHEN** 用户删除一条资源且服务端确认成功
- **THEN** 列表移除该行并反映新的总数；失败时保留该行并如实报错，不假删

#### Scenario: 动作走共享端点

- **WHEN** 客户端执行重命名或删除
- **THEN** 它调用与小程序/web 相同的资源端点（`@platform/core` 导出），MUST NOT 建平行取数路径

### Requirement: Shared sessions open in a public read-only view

Opening a share token (entered via the share screen) SHALL render the shared session read-only without any authentication header, mirroring the mini-program share page; an unavailable or revoked share SHALL show an explicit unavailable state.

#### Scenario: share token opens read-only

- **WHEN** the user opens a valid share token on the share screen
- **THEN** the mirrored conversation renders read-only with no credentials involved

### Requirement: Settings manages the instance, language, and this device

The in-app settings screen SHALL show the connected instance address and its reachability, offer unbind-and-switch (revoking this device's binding then returning to pairing), switch the language between 中文 and English taking effect immediately, and show app version info. The app SHALL follow the system locale at first launch. The settings screen SHALL also offer an explicit update check against the published version manifest: when a newer release exists it SHALL show the new version and a download entry (opened in the system browser), when current it SHALL say so, and a failed check SHALL leave the screen usable with only a local trace.

#### Scenario: unbind and switch instance

- **WHEN** the user chooses unbind in settings
- **THEN** the device's binding is revoked server-side, local pairing state is cleared, and the app returns to the pairing screen

#### Scenario: language switch applies immediately

- **WHEN** the user switches the language in settings
- **THEN** all app copy re-renders in the chosen language without a restart

#### Scenario: update check surfaces a newer release

- **WHEN** the user taps the update check and the published manifest is newer than the running version
- **THEN** the new version and a download entry are shown, and the entry opens the download in the system browser

#### Scenario: update check that fails does not break settings

- **WHEN** the update check cannot read the manifest
- **THEN** settings remains usable, shows no blocking error, and records the failure locally

### Requirement: Capability probing degrades instead of blocking

On connecting to an instance, the app SHALL read `/api/config` capabilities and hide features the instance does not advertise (absent `capabilities` = treat as an older server); the connection itself SHALL never be refused for a missing capability. Unreadable config (e.g. 401 on forward-auth shapes) SHALL be treated as "capabilities unknown" and pairing proceeds regardless.

#### Scenario: older instance connects with fewer features

- **WHEN** the app connects to an instance whose config lacks newer capability keys
- **THEN** the app connects and hides the undisclosed features rather than refusing

### Requirement: 聊天内图表围栏渲染（echarts）

移动端 Markdown 渲染器 SHALL 把 `echarts` 语言围栏的内容按 JSON 解析并渲染为图表组件，与 web 端聊天图表的语义一致；解析失败、内容非对象、或流式未闭合的围栏 SHALL 回落为代码块渲染（不出现空白或崩溃）。其余语言围栏保持代码块。

#### Scenario: 合法 echarts 围栏渲染为图表
- **WHEN** assistant 消息包含内容为合法 echarts option 对象的 `echarts` 围栏
- **THEN** 该围栏 SHALL 渲染为图表组件，且同一围栏 SHALL NOT 同时渲染为代码块

#### Scenario: 非法内容回落代码块
- **WHEN** `echarts` 围栏内容不是合法 JSON 或不是对象
- **THEN** 渲染 SHALL 回落为代码块，消息其余部分照常渲染

#### Scenario: 流式未闭合围栏不炸
- **WHEN** 消息以未闭合的 ``` 围栏结尾（流式中）
- **THEN** 尾部内容 SHALL 按代码块渲染且不抛错，后续增量到达后按终态重渲染

### Requirement: 图表落定状态原生可断言

图表组件 SHALL 把自身落定状态暴露为可被端到端脚本读取的原生标识：加载中 / 渲染成功 / 回落代码块三态互斥。渲染成功（图表库完成 setOption）时 SHALL 进入成功态并保持；渲染失败或确认超时 SHALL 进入回落态并展示原始 option 文本。

#### Scenario: 成功态可断言
- **WHEN** 图表在设备上完成渲染
- **THEN** 组件 SHALL 暴露「成功」状态标识，且「回落」标识 SHALL 不存在

#### Scenario: 回落态可断言
- **WHEN** 图表库不可达或 setOption 抛错
- **THEN** 组件 SHALL 在确认窗口内进入「回落」状态标识并渲染原始 option 文本

### Requirement: 未配对的首屏是聊天模式，不是配对墙

App 的一次启动 SHALL 在未配对时直接进入可用的聊天模式（见 mobile-chat-and-work-modes），MUST NOT 用配对表单挡住首屏。配对（`POST /api/app/pair` 的既有流程）仍然存在，但它是**进入工作模式/连接自有实例**的前置动作，由用户在需要时触发，而非启动即强制。

#### Scenario: 首次启动不被配对墙拦住
- **WHEN** 用户在未配对的新设备上打开 App
- **THEN** 它进入聊天模式并可立即发问；配对表单只在用户进入需要实例的模式时出现

#### Scenario: 配对后仍需静默登录
- **WHEN** 用户进入工作模式并完成配对
- **THEN** 后续启动在该模式下沿用既有的静默挑战登录，不重复配对

### Requirement: Sessions can be shared and shares managed from the app

The app SHALL let the user create a share for a chat session and manage existing shares, matching mini-program parity: creating a share calls the same share endpoint the web and mini program use (`@platform/core` `createShare`), and existing shares SHALL be listable and revocable (`listShares` / `revokeShare`). The app MUST NOT open a second data path for shares.

#### Scenario: create a share from history
- **WHEN** the user chooses to share a session from the history surface
- **THEN** a share token is created via the shared endpoint and the user is given the resulting share link/card (no silent no-op)

#### Scenario: list and revoke existing shares
- **WHEN** the user opens the app's share management surface
- **THEN** existing shares are listed and can be revoked, and a revoked share disappears from the list after server confirmation

#### Scenario: share failure is honest
- **WHEN** creating or revoking a share fails (offline / server error)
- **THEN** the app surfaces the error and does not present the action as successful

#### Scenario: shares use the shared endpoint
- **WHEN** the app creates, lists, or revokes a share
- **THEN** it uses `@platform/core`'s share API (the same endpoints web/mini program use), MUST NOT introduce a parallel share path
