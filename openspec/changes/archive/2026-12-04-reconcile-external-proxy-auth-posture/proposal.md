# Proposal

## Why

`server/routes/external-services.js` 的**文档与实现相反**，且这条差异是安全性的：

- 文件头（:4-6）与 `createWebProxy` 文档（:21-22）都写：server-held token 注入上游、「**browser never sees the upstream URL or its credentials**」、「**strips any client-supplied Authorization**」。
- 但实现（:34-45）写的是：**若客户端带了 `Authorization` 就原样转发、且不再注入 server token**；只有客户端没带时才注入。（:34 注释自己承认「A client-supplied Authorization header is forwarded」。）
- 无任何测试固化到底是「strip」还是「forward」（`grep` external + authorization 测试 0 命中）。

即：模块自我声明「浏览器永远看不到、也不可能覆盖凭据」，实际允许**同源页面里的任何脚本用自带的 `Authorization` 顶替服务端凭据**去请求上游。`/external/:appId` 是**同源 iframe**（外部应用嵌进本应用 origin 下），所以同源的任何脚本（含被嵌入的第三方页面自己的 JS）都能发这个 `Authorization` —— 这不是「浏览器看不到凭据」，而是「客户端可以覆盖服务端凭据」。

这与本仓「tokens never reach the browser / server-held credential is authoritative」（catalog.js spec D5、本文件头）的既定安全姿态**矛盾**。两种可能都需修：
- 若**转发**是有意（为上游 session token 端到端）→ 文档撒谎，安全审阅者据此会误判「已 strip」，必须订正文档 + 明确这是可被客户端覆盖的凭据、并评估是否需要白名单。
- 若**strip**是有意（server token 权威）→ 代码有漏洞：客户端可绕过服务端凭据。

无论哪种，当前「文档说 strip、代码做 forward、无测试」的三方不一致本身就是缺陷：安全相关的行为不应靠读注释猜。

## What Changes

**先定意图、再对齐三方（文档 / 代码 / 测试）**：

1. **明确权威裁决并落地**（推荐 = strip，与文件头/ D5 一致）：
   - 代理**丢弃**客户端 `Authorization`，**始终**注入 server-held token（客户端无法覆盖）。
   - 若确有「上游 session token 端到端」需求，走**显式白名单**（仅对声明的上游/路径放行），默认一律 strip —— 绝不让同源脚本默认覆盖。
2. **文档订正**：文件头与 `createWebProxy` 注释与实际处置一致（不再写一句、做另一句）。
3. **测试固化**（当前 0 覆盖）：
   - 客户端带 `Authorization` → 上游**收到的是 server token**（strip 情形）或**收到客户端 token**（forward 情形，若最终选它则文档必须相应改写）——用一条测试把二者之一钉死，防回归。
   - 无 server token 且客户端带 → 行为明确。
4. **安全自证**：strip 情形下，用假客户端 Authorization 请求 `/external/:appId`，断言上游看到的是 `Bearer <server-token>`、而非客户端值。

## Impact

- 能力：`external-service` 代理（catalog embedded apps）、安全姿态一致性。
- 文件：`server/routes/external-services.js`（:34-45 处置 + :4/:21 文档）、新增测试（`test/external-proxy-auth.test.mjs` 或既有测试族）。
- 真源：若 strip 需要上游真正依赖客户端 token（若有这种 app），要么加白名单、要么该 app 改走别的凭据路径——需先盘 catalog 里 external-service 是否有人依赖客户端 Authorization。**这是本 change 的前置调查**。
- 风险：中——改的是外部应用嵌入的鉴权路径。要回归：正常嵌入（无客户端 auth）仍注入 server token；有 server token 的 app 正常；不该 strip 的（若有白名单）仍放行。
- 负例自证：strip 情形，带伪造客户端 `Authorization: Bearer evil` → 上游收到 server token 不是 evil；不带客户端 auth → 仍注入 server token（行为不变）。

## Investigation (2026-12-04, applied)

盘点所有 `external-service` 声明（grep `kind.*external-service` / `apiKeyEnv`，含部署仓）：

- `agents.json`（本仓，生产本地源）：唯一 `external-service` 是 `wanxing-token`（token.finddatatech.cloud），**未声明 `apiKey`/`apiKeyEnv`**。
- `agents.example.json`：`newapi`、`kkfileview` 两条 `external-service`，同样无凭据字段（示例）。
- 云端目录（`AGENTS_CONFIG_URL` → `fd-vertical-packs/agents.json`）：只有 `agent-remote` chat 条目，无 `external-service`。
- `fd-infra-deploy` 的 `platform-demo.yaml` 内联目录：带 `apiKeyEnv: FD_TOKEN_API_KEY` 的三条都是 `agent-remote`，非 `external-service`。

结论：**没有任何已声明条目依赖客户端自带 `Authorization`**（无一条 `external-service` 配置了 server token，更没有要求 caller session token 的声明；`getToken()` 在这些条目上恒为 null）。因此默认 strip 不破坏现有声明；白名单按 id 配置化、默认空，留给确有上游 session 需求的 app。另注：代理本就未转发 Cookie/Set-Cookie，基于 cookie 的上游会话在嵌入路径上从未成立，故 strip Authorization 不改变既有能力边界。

## Applied Changes

1. `createWebProxy` 删除「客户端 auth 优先」分支：默认丢弃客户端 `Authorization`，有 server token 时始终注入 `Bearer <server token>`；无 token 则不注入。
2. 显式白名单 `EXTERNAL_AUTH_PASSTHROUGH`（逗号分隔 catalog id，默认空）：仅列出的 app 在客户端带 auth 时转发，否则回落 server token。启动时解析。
3. 文件头/函数注释改为与实现一致，`.env.example` 记录白名单开关。
4. `EmbeddedServicePages.tsx` 的 iframe 加 sandbox（`allow-scripts allow-forms allow-popups allow-downloads allow-modals`，**不含** `allow-same-origin`，否则与 `allow-scripts` 并用等于没隔离）。
5. 新增 `test/external-proxy-auth.test.mjs` 四条用例钉死行为（含负例）。

