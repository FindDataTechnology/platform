# Proposal

## Why

`substrate-kernel`（工作区级定位契约）说谦面是开源执行底座、三类宿主消费四路由；但 harness 路由眼下只是「adapter 契约 + registry」（`packages/facet-kernel/src/harness.js`），没有一个**把真实 adapter 注册进去、驱动一轮 turn、并解析模型凭证**的运行层。壹座在 `agent-runner/manager.js` 里自建了一套 registry，没走内核。于是内核的 harness 路由空转，外部宿主也无从消费。

本 change 补上这一层：内核侧提供会话运行层（注册 harness、起会话、跑 turn），把已经存在且真机验证过的 ACP adapter 作为第一个内置 harness，dsh 紧随；凭证经经济路由解析，**用户自带的 baseUrl + apiKey 是第一公民**。

## What Changes

- **新增内核会话运行层**：在 `@finddatatechnology/facet-kernel` 上提供 `createSession({ harness, key, spawnSpec, provider })` → `{ turn(text, opts), stop(), info() }`，内部用既有 `createHarnessRegistry` + `assertAdapter`，不新增宿主的私有概念。
- **内置 harness 注册**：把 `AcpHarnessAdapter`（`agent-runner/harness/acp.js`，已真机验证）作为 `harness: "acp"` 的默认可注册工厂；`dsh` 作为第二个内置 harness，随 kernel 发一个**最小可跑的通用 dsh profile 模板**（从壹座 `dsh-profile-template/` 抽出可移植部分），不依赖壹座私有 home。
- **凭证解析口**：起会话前经经济路由解析 provider，链序 = 请求显式 → 用户 provider（BYOK: baseUrl + apiKey + model）→ 词元便捷登录 → 无；**BYOK 必须能在完全离线、不连任何平台服务的情况下跑通一轮 turn**；解析结果以 env 注入 harness（`ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` 等），MUST NOT 偷偷用平台托管凭证。
- **验收链补齐**：内核侧补一条"无壹座机器上，用 ACP adapter + 用户 provider 跑通一轮 turn"的契约测试，作为 `substrate-kernel`「第三方宿主安装链」判据在内核层的前置证据。

## Capabilities

### New Capabilities

- `substrate-session-runtime`: 内核 harness 路由之上的会话运行层——注册内置 harness（acp/dsh）、起/停会话、驱动 turn、解析模型凭证；宿主无关、可离线、BYOK 第一公民。

### Modified Capabilities

- `harness-adapter`: 补「内置 harness 可被内核运行层直接注册并驱动一轮 turn」与「凭证以用户 provider 优先注入」两条行为（现有 spec 定义 adapter 契约，这里补内核侧消费契约）。

## Impact

- **代码**：`packages/facet-kernel/src/session.js`（新，会话运行层）、`packages/facet-kernel/src/index.js`（导出）、`packages/facet-kernel/src/harness.js`（补内置工厂注册位）、`dsh-profile-template`（抽通用最小 profile 进 kernel 包）；`agent-runner/harness/acp.js` 无需改（契约已满足）。
- **依赖**：kernel 仍是零 runtime 依赖；ACP adapter 由宿主注入 spawnSpec（facet CLI / 托管服务各自提供），kernel 不硬依赖 `claude-code-acp` 二进制。dsh 的 `@deepseek-ai/dsh-sdk-*` 作为可选 peer。
- **凭证**：无新存储；provider 来源是 env / 用户配置文件 / 词元登录，由宿主注入。
- **风险**：dsh 抽出最小 profile 是最大工作量，可能牵连壹座私有补丁；缓解——C1 先以 ACP 打通验收（已验证可跑），dsh 作为紧随的第二内置 harness，不阻塞 ACP 链路。
- **验收**：无壹座机器 + ACP adapter + 用户 BYOK provider 跑通一轮 turn，且断网（不连词元/平台）成立。
