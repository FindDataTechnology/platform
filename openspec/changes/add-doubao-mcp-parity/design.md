# Design: add-doubao-mcp-parity

## Context

- **传输能力表在一行常量里**：`facet/cli/facet.js:6599`
  `ACP_ACCEPTS_HTTP_MCP = new Set(["claude","acp"])`；doubao 被注释明确标为
  stdio-only（`:6597`，2026-12-10 实测拒绝 `type:"http"`）。本机 doubao
  `2.39.2` 与该实测同版本。
- **跳过分支**：`:6837-6846` 对非 http-capable harness 直接 `packMcp = []`，只打
  一行 console；`session/new` 照常开出，worker 于是拿到 persona + skills 但零 MCP。
- **唯一的行拼装入口已经存在**：`facet/cli/facet.js:6576-6587` 的
  `acpPackMcpServers(mcpServers, key)` 就是 serving 路径的拼装：跳过 `builtin-local`
  （`isBuiltinLocal`）与无 endpoint（`referenceEndpoint`），name 为空跳过，**绝不猜
  URL**；key 缺失时照建行、`headers: []`——既有测试
  `facet/cli/acp-pack-context.test.mjs:30-34` 钉死「agent 看到 server、401 如实暴露」。
  现场规格 `tide-acp-pack-context` 的 Requirement「复用同一物化与拼装、令牌不进 pack」
  要求不得写第二份拼装，本 change 的 stdio 映射 MUST 以它的输出为输入。
- **ACP harness 集合是闭的**：`server/acp-local-harnesses.js:34-45`
  `LOCAL_ACP_HARNESSES = { doubao, claude }`，加上 `"acp"` 别名
  （`facet/cli/facet.js:6717-6718`）——chat 只会用这三个走 ACP 分支；
  非 ACP 名字在 `:6725-6745` 早就走安装指引并抛错，进不到 MCP 接线。
- **prompt 与 banner 各说一套**：`:6243` 在 pack system prompt 里断言
  "ACP 会话里这些 MCP 会真接入"；`:6594` 又把 doubao 排除在
  `_meta.systemPrompt.append` 之外，`:6600-6602` 把整段 prompt 前置进文本——doubao
  worker 一定读到这句假话。banner 侧 `:6825` 传 `mcpConnected=false`，
  `:6365` 打印"内建 dsh profile 无 MCP 行"，把 ACP 的原因说成 dsh 的原因。
- **桥的既有先例**：`:1491-1513`（trae，同样 stdio-only）已用
  `npx -y supergateway --streamableHttp <url> --oauth2Bearer <key>` 把远程
  streamable-HTTP MCP 转成 stdio；`facet/cli/mcp-schema-proxy.mjs:76` 是同一
  命令的 schema 归一化包装。
- **ACP stdio 行形状是 SDK 钉死的**：
  `node_modules/@agentclientprotocol/sdk/dist/v2/schema/zod.gen.js:2563-2571`
  `{type:"stdio", name, command:<absolute path>, args?:string[], env?:[{name,value}]}`；
  `command` 必须是绝对路径（`zAbsolutePath`）。
- **真实触发面**：本机 harness 优先级 doubao 第一；333 张 role 卡全部未声明
  harness；20 张绑定 `tide-coding-roles`；191 次 doubao claim。本卡自己的 claim
  就是 `backlog-doubao`，而我拿不到 `memory_*`/`blueprint_drafts_list`。

## Goals / Non-Goals

**Goals**

- 让 stdio-only ACP harness（doubao）拿到与 http harness **同一批** pack MCP
  端点：以 `acpPackMcpServers` 的同一批行为唯一输入，改写成 stdio 行接
  supergateway，`session/new` 真带行——不写第二份端点解析。
- 桥不可用时**开跑前失败**并点名原因，杜绝"prompt 说已接入、工具面缺席"的
  静默降级；端点不可解析/令牌缺失不升级成失败（沿用既有如实暴露）。
- prompt/banner 只陈述实际发送的 `mcpServers` 行（http / stdio 桥 / 未接入原因，
  含 `none` 的理由），且与 `session/new` 读同一份计划。
- 传输选择纯函数化，`node --test` 零副作用覆盖；e2e 断言 wire 字节。

**Non-Goals**

- 不改 doubao 二进制、不猜它未来版本是否支持 http。
- 不做 MCP `anyOf` schema 归一化——`mcp-schema-proxy.mjs` 已存在，但本 change
  先用裸 supergateway；若 doubao 因 schema 崩，由实施卡的 e2e 暴露后单独立账。
- 不改 harness tiering/改派策略（桥不可用 → 显式失败；改派是后续独立提案）。
- 不把 token 写进 pack、prompt、banner 或日志。

## Decisions

**D1：传输选择做成纯函数，且只做「行 → 行」映射，不碰原始声明。**
新模块 `facet/cli/acp-mcp-rows.mjs`：

```js
harnessMcpTransport(harness) -> "http" | "stdio" | "unknown"
mcpRowsForHarness({ harness, rows, bridge, declared }) -> { mode, rows, unresolved, reason }
```

`rows` 是 `acpPackMcpServers` 的输出（唯一拼装、唯一端点解析）。纯函数不接收
`servers`/`key`，因此不可能长出第二份解析——这是对现场规格
「复用同一物化与拼装、不写第二份」的结构性满足，也避开
`facet.js ↔ acp-mcp-rows.mjs` 的循环 import。

- `mode:"http"`：`claude`/`acp`，rows 原样返回（与今日逐字节一致）。
- `mode:"stdio"`：`doubao` 且 `bridge.available`；每行取 `name` 与 `url`，
  `args = ["-y","supergateway","--streamableHttp",url]`，行内 `headers` 有
  `Authorization: Bearer <k>` 时追加 `["--oauth2Bearer",k]`，没有就不加
  （沿用 401 如实暴露，不硬失败）。
- `mode:"unavailable"`：`doubao` 且 rows 非空但桥不可用，`reason` ∈
  `no-bridge-command` / `bridge-not-absolute`；或 harness 不在 transport 表
  （`unknown-harness`；今日不可达，见 Context 的闭集）。
- `mode:"none"`：rows 为空。`declared>0` 时 `reason:"no-endpoints"` 且
  `unresolved=declared`（跳过的条目由 `acpPackMcpServers` 已经丢掉，这里只报数，
  不重新解析）；`declared` 缺省/0 时 `reason:"no-declared"`。
- 端点缺失与 `builtin-local` 的跳过**仍只发生在** `acpPackMcpServers`；本函数
  MUST NOT 补行、MUST NOT 猜 URL。

**D2：stdio 行必须满足 SDK 的绝对路径约束；桥可用性由调用方探测。**
`command` 用调用方解析出的绝对路径（PATH 里 `npx` 的绝对路径，可用
`FACET_NPX_BIN` 覆盖供离线/测试注入），MUST NOT 写裸 `npx`——SDK 的
`zAbsolutePath` 会拒；纯函数对非绝对路径返回 `bridge-not-absolute`，不降级。
`args` 里保留 `-y` 避免 npx 交互式提示。可用性探测只做「找得到可执行 npx」，
不联网探测 supergateway（首次 `npx -y` 由运行期拉包，失败即是 401/连接错误，
按既有「不可达如实暴露」处理）。测试用 `FACET_NPX_BIN=/nonexistent` 制造
`no-bridge-command`。

**D3：桥不可用 = 开跑前失败；端点/令牌问题 ≠ 失败。**
在 `facet chat` 的 `session/new` 之前：仅当 `mode==="unavailable"`（rows 非空且
doubao 无桥）时抛 `ACP_STDIO_MCP_UNAVAILABLE: harness=<h> declared=<n>
reason=<code>`，文案给两条可执行建议（`--harness claude`；或安装
`npx`/`supergateway`）。`mode==="none"`（声明了但全部不可解析）与 key 缺失
**不失败**：沿用现场规格的「MCP 不可达如实暴露」——worker 起得来，prompt 如实
标注，不假装可用。packless 或未声明 MCP 的 pack 按当前路径开跑（零回归）。

**D3b：计划先算、banner 后打。**
`{mode, rows}` 必须在 `printPackBanner`（`:6825`）之前算好并同时喂给 banner 与
`session/new`，否则 banner 会先按旧布尔说话、随后才失败——又变成「声称已接入」。

**D4：prompt/banner 按 mode 说话，且只在真发行为时用"已接入"。**
`buildPackSystemPrompt` 增加 `mcpMode` 参数：
- `http` → `已接入本次 ACP 会话（http）`；
- `stdio` → `已接入本次 ACP 会话（stdio 桥：supergateway）`；
- `none` → `未接入：声明的 MCP 无可用端点（已跳过 N 个，不猜 URL）`；
- `unavailable` → `未接入：<reason>（改用 --harness claude 或安装桥）`（随后抛错，
  banner 先于失败打印时必须已经写"未接入"）。
`printPackBanner` 的 `mcpConnected` 布尔换成 `mcpMode`，删除
"内建 dsh profile 无 MCP 行"这句在 ACP 分支的误用；dsh 分支文案保持不变。
任何文案 MUST NOT 回显 key/token。

**D5：验证走 wire，不走内部对象。**
纯函数测试覆盖形状/负向对照；`facet chat --harness doubao --pack` 的 e2e 用
`FACET_ACP_BIN` 指一个 fake ACP agent（与既有 `acp-pack-context.test.mjs` 同法），
把 `session/new` 的 `mcpServers` 原样写到文件，断言：
1. doubao 分支出现 `type:"stdio"` 行，args 含同一 URL，name/url 与
   `acpPackMcpServers` 对同一 pack 的输出逐条一致；
2. `claude` 分支仍是 `type:"http"` 行，不出现 stdio 字段；
3. 桥不可用（`FACET_NPX_BIN=/nonexistent`）时进程非零退出且 stderr 含
   `ACP_STDIO_MCP_UNAVAILABLE`，fake agent 从未收到 `session/new`；
4. 声明的 MCP 全部不可解析时进程正常起会话，`session/new` 的 `mcpServers` 为
   空，banner/prompt 不含"会真接入"；
5. key 缺失时会话照常起，stdio 行不带 `--oauth2Bearer`（401 如实暴露）。

## Risks / Migration

- **doubao 协议漂移**：stdio 行形状按 SDK 2.x 钉死；若 doubao 拒绝 `type:"stdio"`
  或要求无 `type` 的变体，e2e 会在实施卡直接红（fake agent 不校验，真机 e2e 需
  一条 `DOUBAO_ACP_E2E=1` 的手工记录）。设计上把行构造集中在纯函数，改一处即可。
- **npx/supergateway 依赖网络**：首次 `npx -y supergateway` 要拉包；离线宿主会
  失败并走 D3 的显式错误。若长期离线，后续可把 supergateway 作为 facet 依赖
  固定版本（独立提案）。可用性探测只认「找得到的 npx 绝对路径」
  （`FACET_NPX_BIN` 可覆盖）；装了 supergateway 但无 npx 的宿主会被判
  `no-bridge-command`——这是显式失败的设计意图，不是静默改派。
- **token 在子进程 argv**：与既有 trae 路径同风险面；不进 prompt/pack/banner。
  若未来 supergateway 支持 env 注入 bearer，再收紧。
- **发布边界**：tide 默认调全局 `facet`。合入本仓不等于生效；验证要么
  `FACET_BIN=<repo>/facet/cli/facet.js`，要么先 `node scripts/build-facet-cli.mjs`
  再跑 bundle 对拍。`facet/cli` 是独立 npm 包，bundle 由 `build-facet-cli.mjs`
  从 `facet/cli/facet.js` 的 import 闭包打出——新模块随 import 进 bundle，不需要
  服务器 Dockerfile 的 COPY（镜像不跑 CLI）；此风险写进 verify 卡备注，不冒充已上线。
- **回滚**：单点回滚 `facet/cli/facet.js` 的 `mcpRowsForHarness` 调用与
  prompt/banner 分支即可；纯函数模块可保留不用。

## Migration

无状态迁移、无台账 schema 变更。旧行为（跳过）在新代码里变成"桥或显式失败"，
对已有 packless/无 MCP 卡零影响。
