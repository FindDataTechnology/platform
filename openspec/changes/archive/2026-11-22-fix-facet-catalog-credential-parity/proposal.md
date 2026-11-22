# Proposal

## Why

全站只有一个 MCP 市场，但它的两条安装路径对「这一行来自市场」的判定不一致：

```
pack-store.js:67   MARKET_ORIGINS = new Set(["registry", "facet-catalog"])   ← 双认
extensions.js:130  if (entry?.origin === "registry")                        ← 只认一个
```

后果是**用户凭据以明文落库**。手动「添加工具」装一条 `origin: "facet-catalog"`
的条目时，代码走的是 fallback 分支：把对话框里粘贴的 `Authorization` 原样写进
`extension_configs.config`。而那条 entry 的 `configTemplate.headers.Authorization`
是 `Bearer <your_token>` 占位符——用户按提示填了自己的网关 JWT 进去。

实测（2026-11-22）：装 `fd-zhengxin` 后，`GET /api/extensions/mcp` 直接返回整串

```
{"url":"https://mcp.finddatatech.cloud/fd-zhengxin/mcp",
 "headers":{"Authorization":"eyJhbGciOiJIUzI1NiIs..."}}
```

该 token 带 `mcp-registry-admin` 权限、168h TTL。任何能读这个 API 的上下文都能
拿到它，且 registry 无吊销接口（JWT 无状态），泄露即等于长期有效。

同一个仓里 `pack-store.js` 已经修过这个问题（`fix-facet-catalog-install-parity`
的注释写明「origin 是渠道事实，不是准入判定」），只是 `extensions.js` 那条手动
路径没有跟着改。**这是漏改，不是新设计。**

## What Changes

- `extensions.js` 的市场准入判定改用 `MARKET_ORIGINS`（与 `pack-store.js` 同一
  口径），使 `facet-catalog` 条目走凭据引用分支而不是明文分支。
- 走凭据引用分支时：`credentialRefForEntry(entry)` 解析出所需 ref（
  `facet-catalog` 条目兜底为 `registry`），未连接该 ref 时 **409
  credential-required** 并给出 connectPath，**不落占位符**（现状
  `pack-store.js` 已是此行为，只是手动路径没有）。
- 记录只存 `{url, credentialRef}`，`Authorization` 由 `writeMcpPatch` 在写
  profile 时经 `resolveCredentials` 注入（该机制已存在且 fail-closed：ref 解析
  失败即省略该 server，绝不回退到明文）。
- 已落的存量明文：本变更**不自动迁移**（改用户凭据需慎），而是在
  `GET /api/extensions/mcp` 的序列化里对 `config.headers.Authorization` 做
  掩码，并在响应带 `credentialShape: "inline" | "ref"` 让界面能提示用户改走连接口。
  **明文的清除由用户动作完成**（重装或改配置），代码不静默改写凭据。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `extension-runtime-management`: 新增「凭据不落明文」要求 —— 市场来源（`registry`
  与 `facet-catalog` 同权）的安装只存 `credentialRef`；读取面不得返回明文
  `Authorization`；未连接所需凭据时拒绝安装而不是存占位符。

## Impact

- **`paas` 仓**：`server/routes/extensions.js`（准入判定 + 分支）、
  `extension-store.js`（读取面掩码），可能不改 `credential-refs.js` / `dsh-profile.js`
  （机制已具备）。
- **不影响**：`pack-store.js` 的安装路径（已正确）；`mcp.json` 声明的 operator
  服务器（那是运维手写配置，明文是其既有形态，且不进 DB）。
- **用户可见**：手动装市场来源的 MCP 时，未连接凭据会得到 409 而不是静默存明文；
  读面里旧条目的 token 显示为掩码。
- **风险**：存量明文条目在用户重装前仍是明文（只被掩码，未从 DB 清除）。这一点
  写进 design 的 Risks，不藏。

## 明确不做

- **不改 `pack-store.js` 的 `reused` 分支**。它的语义是「server 已存在且配置不改
  → 不重写 patch」，这是对的；「已存在但未生效」是否真会发生，需要有可复现的
  例证再动，本变更为此留一个 spike 项而不是凭猜改。
- **不修 facet 仓的提示文案**（它让用户去「壹座 → 设置 → 功能集」，而该路径已
  退役、重定向到 `/agents?tab=market`）。那是另一个仓、低危，单独提。
