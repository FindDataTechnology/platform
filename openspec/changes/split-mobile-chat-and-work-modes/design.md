# Design

## Context

- App 现状：`app/src/app/_layout.tsx` 根 Stack；`(tabs)/_layout.tsx` 五 tab；**未配对一律重定向 `/pair`**（`_layout.tsx` 的 `if (!paired) return <Redirect href="/pair" />`）。一切经 `app/src/lib/session.ts` 的 WS 打配对 cell。无本地方案。
- 词元网关（萬星）是 **OpenAI 兼容**：`facet/cli/facet.js` 的 `verifyLlmKey` 用 `GET <router>/v1/models` + `x-api-key` 验活；聊天即 API key auth。`sk-`（模型调用）与 `wgk-`（工具调用）是两个域，不互换。
- 谦面控制面已在：`facet/run-bridge-client.js`（cast/start/orchestration/decision/stream）+ `castFromTemplate`/`applyOrchestration`/`setState`/`answerDecision`/`openStream`，带 `x-facet-token` + `x-facet-owner`。facet 明写 "organization only — no dispatch, no runner, no turn"。
- **手机→谦面身份已现成**：`facet/pairing.js` 逐字复用壹座网关的 device-pairing 门（"third outing verbatim"），`resolveUser` 的 `withAppBearer` 只接受 `kind="app"` token——所以手机配对一次即拿到谦面的账号身份，不需新身份系统。
- 壹座 WS 是**单会话广播给所有连接客户端**（`server.js` 一条 dsh 会话 `broadcast()` 全体），**没有按会话/机器分房间**——这是与 Happy 三作用域房间的关键差。
- 手机今天与 facet 无任何连接（`grep facet app/src miniapp/src` 空）。

## 研究基线：Happy（slopus/happy，25k★，MIT）怎么做，本设计抄什么

Happy 是唯一同时具备「多端原生 App + 自托管中继 + daemon + E2E + push + 多 agent」的开源参考。逐项裁定：

| Happy 机制 | 本设计 |
|---|---|
| 独立中继 happy-server，客户端都连它、不直连执行体 | **抄**：谦面就是我们的中继（工作模式控制面） |
| 三连接作用域 `user/session/machine` 房间 | **部分抄**：手机的实时流走**谦面 AG-UI SSE**（已存在），不接 cell 的裸广播；桌面/web 继续直连 cell 广播。显式**不**引入新房间层 |
| machine daemon（机器级、拨出到中继、穿透 NAT） | **不抄**：壹座 cell 本身就是长驻 server，且 mesh/Caddy 后已有公网路由；facet 到 cell 走 `RUN_DOMAIN_BASE_URL`（已在用）。不另建 daemon |
| RPC 房间路由 + presence 快速失败（4 个坑：TTL 过期/重连竞态/in-flight 超时/流增长） | **取教训**：派活寻址= facet (owner,packId)→fleetId（已有）；四个坑写进 Risks |
| 扁平 session-protocol（9 类事件，turn/subagent） | **不新建**：壹座已有 dsh→WS 事件词（`text/thinking/tool_*/done/error/agent_start`）；手机工作态拿 facet SSE 帧、桌面拿 cell WS |
| E2E 加密（服务端盲、NaCl/AES-GCM dataKey） | **v1 不做**：自托管中继=自己的机器，E2E 复杂度不抵收益。线上敏感字段留 opaque，hosted 多租户时再加（信任边界：见 Risks 的 forwarding 纪律） |
| push server（完成/待批推手机） | **必建**（见 facet-mobile-dispatch）：目前谦面**完全没有 push**，是补齐 Claude Code 那半的唯一硬缺口 |
| QR 配对 + 公钥身份 | **已现成**，手机→谦面直接复用 device-pairing |

**结论**：真正从零要建的只有两件——①谦面面向手机的 dispatch+stream 薄 API（架在已存在的 run-bridge 上），②push。其余全复用。这是"最好"不是"最重"：Happy 从零造了整个中继，我们中继/流/身份都已在上。

## Goals / Non-Goals

**Goals:**
- 聊天模式：手机直连萬星单轮，零 cell、零配对、秒用。
- 工作模式：手机 → 谦面 → 壹座 fleet 执行 → 回执回手机。
- 默认进聊天模式，未配对不再被墙。

**Non-Goals:**
- 不内置本地模型（方案 A；离线即明说不可用）。
- 本 change **不实现谦面侧的 dispatch 端点**——只定义手机侧入口与边界；谦面 dispatch + push 回执另立 change（见 D3）。
- 不做"单聊自己 cell"中间层。

## Decisions

### D1. 聊天模式 = 手机直连萬星 `/v1/chat/completions`

新增 `app/src/lib/direct-llm.ts`：读安全存储的 `sk-`（`expo-secure-store`），`POST <wanxing>/v1/chat/completions`（`x-api-key` 或 `Authorization: Bearer`），流式 SSE 可选（首版可非流式，后续加流式——与既有 core 的 SSE 解析模式一致）。**复用** `facet/cli` 已定的 sk-/wgk- 域语义：手机存的必须是 sk-（模型），不是 wgk-。不进 core WS 栈，独立模块。

**备选**：经由某个自建中转（如 edge 代理到萬星）——否决：多一跳无收益，万星本就公网可达，且用户自带 sk-。

### D2. 默认进聊天模式；配对墙改为"按需"

`(tabs)/_layout.tsx` 的 `if (!paired) return <Redirect href="/pair" />` 改为：App 启动落在聊天模式（一个不依赖配对的表面）；工作模式/连接自有实例才需要配对。聊天模式的 home 不是 WS chat tab，而是一个本地直连的对话屏。

### D3. 工作模式的谦面侧单独一条 change

本 change 只做**手机侧**：模式切换 UI + 聊天模式直连 + 工作模式入口（调谦面 dispatch 的客户端桩，协议契约写进 spec）。谦面要被手机派活，需要新的「facet dispatch 端点（手机身份→cast/start fleet）+ push 回执面」，那涉及 facet 服务端改动、身份桥接、推送通道——作为**下一条 change** `facet-mobile-dispatch`。两条 change 的顺序依赖写进本 tasks。

### D4. 身份：聊天模式零身份，工作模式用 facet 调用者身份

聊天模式不需要登录（只用用户的 sk- 调模型）。工作模式需要"我是谁"——复用 facet 已有的调用者身份（`facet prefs`/`key provision` 的 `sk-`/`wgk-`）与 device-pairing（若连自有实例）。两条身份路径不混。

## Risks / Trade-offs

- **sk- 在手机上**：手机失窃=键失窃。缓解：安全存储 + 可撤销（用户可在 facet 侧轮转/吊销 sk-）+ 不上报。这是方案 A 的固有代价，优于"内置模型 +1–4GB + 弱能力"。
- **聊天模式无历史/无记忆**：单轮直连默认无会话持久化（与 cell 的 chat-history 不同）。首版可本地存最近 N 轮；跨设备无同步（它本就是"小活"）。
- **B 模式断链风险**：工作模式依赖谦面 dispatch 那条 change；若那条没落，工作模式入口要"前提未就绪"如实标注（不假绿）。
- **两模式认知负担**：用户可能困惑"为什么问一句不能派活"。UI 需一句话讲清：聊天=手机直接做，工作=派给团队。
