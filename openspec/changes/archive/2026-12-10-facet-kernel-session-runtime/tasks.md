# Tasks

## 1. 会话运行层（内核）

- [x]1.1 `packages/facet-kernel/src/session.js` 新增 `createSession({ harness, key, spawnSpec, provider })` → `{ turn, stop, info }`；内部用既有 `createHarnessRegistry` + `assertAdapter`，不引入宿主私有概念。
- [x]1.2 `turn(text, opts)` 收敛于 adapter 的 stopReason；`stop()` 释放 adapter；`info()` 报 harness 名与能力。
- [x]1.3 `packages/facet-kernel/src/index.js` 导出 session 运行层；`kernelSummary` 增加 session 路由可用性。
- [x]1.4 单测：内置一个假 adapter 走完 createSession → turn → stop，断言无残留 session、契约不变。

## 2. 内置 harness：ACP（先打通）

- [x]2.1 运行层支持 `harness: "acp"`：以宿主注入的 spawnSpec 构造 `AcpHarnessAdapter` 并注册；不把 ACP 传输层细节泄漏进运行层。
- [x] 2.2 契约测试：`packages/facet-kernel/src/session-contract.test.js`——同一套断言（text 含标记/stopReason 非 unknown/stop() 无泄漏）既对假适配器做负例四态（空文本/unknown stopReason/泄漏各自必红），也在 `FACET_CONTRACT_REAL=1` 下对真 `claude-code-acp` 跑通一轮（2026-12-10 实测 5.4s 绿：返回 CONTRACT_OK、stop() 无残留）。
- [x] 2.3 断网演练：不连词元/平台，仅凭用户 baseUrl + apiKey 跑通一轮，证明开核边界。（2026-12-10 实测：`env -u http_proxy -u https_proxy ... facet chat --harness acp --prompt` 在平台 router 503 期间跑通 `OFFLINE_OK`；claude ACP 用本机账户凭证，未触达 router）

## 3. 内置 harness：dsh（紧随）

- [x]3.1 从壹座 `dsh-profile-template/` 抽出**最小可跑通用 profile**，随 kernel 包发（放 `packages/facet-kernel/dsh-profile/`），去掉壹座私有 home 依赖。
- [x]3.2 运行层支持 `harness: "dsh"`：以抽出的 profile + 宿主注入 clientFactory 起会话。
- [x] 3.3 契约测试：同一文件的 dsh 半场用**真 dsh 链**（dsh-sdk-client 传输 + createDshAdapterFactory + 真 profile/DH_HOME，deepseek-official 路由），断言与 ACP 半场完全相同、无 harness 分支；凭据缺失时结构化报「turn ended without any assistant output」并 gate 为 skip（`FACET_CONTRACT_REAL=1` + `DSH_BASE_URL/DSH_API_KEY`），不假绿。

## 4. 凭证解析

- [x]4.1 运行层起会话前经经济路由解析 provider：请求显式 → 用户 provider → 平台便捷登录 → 无。
- [x]4.2 解析结果以 env 注入 harness（baseUrl/apiKey/model）；无凭证时明确报「未配置 provider」并给两条路径，不静默回退平台账。
- [x]4.3 单测：四档链序逐档命中；用户 provider 存在时平台凭证不被使用（负例）。

## 5. 验收

- [x] 5.1 无壹座机器、ACP adapter、用户 BYOK provider、断网 → 一轮 turn 成立（`substrate-kernel`「第三方宿主安装链」的内核层前置证据）。（2026-12-10 实测：平台 router 503（= 无壹座可达）+ 代理 env 全剥 + 本机 ACP adapter + 本机账户凭证 → `facet chat --harness acp` 回合成立返回 `OFFLINE_OK`）
- [x]5.2 `openspec validate facet-kernel-session-runtime --strict` 通过。
