# Design

## Context

见 proposal.md「Why」。要点：一个市场、两条安装路径、两种凭据形态。机制（
`credentialRef` + `resolveCredentials` + fail-closed 省略）**全部已存在**，缺的是
让第二条路径也走它。

现有可用件：

```
registry-bridge.js:67   MARKET_ORIGINS = new Set(["registry", "facet-catalog"])
credential-refs.js:249  credentialRefForEntry(entry) → entry.credentialRef
                          ?? (WIRE_LINE_SERVERS.has(name) ? wire-customer : "registry")
credential-refs.js:381  resolveCredentials(servers, email)
                          —— 写 profile 前解析；ref 无 live token 即省略该 server
                             （hasOwnTrack 且条目自身带凭据时保留并记降级）
dsh-profile.js:1666     if (config?.credentialRef) delete servers[name]  ← 解析失败的兜底
extension-store.js      addMcpServer({name, config, enabled, requiredGroups})
```

## Goals / Non-Goals

**Goals**
- 两条安装路径对「市场来源」的判定一致。
- 市场来源的安装不再把令牌写进 DB。
- 存量明文在读取面上不可见，且用户有明确路径改造。

**Non-Goals**
- 不自动迁移/改写存量凭据（改用户凭据需显式动作）。
- 不动 `mcp.json` 声明的运维条目（不进 DB，明文是其既有形态）。
- 不修 `pack-store.js` 的 `reused` 分支（见 Risks 的 spike 项）。

## Decisions

### D1 复用 `MARKET_ORIGINS`，不新造判定

`extensions.js:130` 的 `entry?.origin === "registry"` 换成 `MARKET_ORIGINS.has(entry?.origin)`。
`pack-store.js` 早就在用这个集合，且它的注释已经写明理由（origin 是渠道事实，
不是准入判定）。**同一个事实只该有一个判定式**，否则下次新增渠道又是一处漏改。

**备选**：给 `extensions.js` 加 `|| entry?.origin === "facet-catalog"`。否决——
两处硬编码同一组值，正是这次漂移的成因。

### D2 凭据分支与 `pack-store.js` 的行为逐条对齐

```
if (MARKET_ORIGINS.has(entry?.origin)) {
  const refName = credentialRefForEntry(entry);
  if (!credentialConnected(refName, user?.email)) → 409 { code:"credential-required", ref, connectPath }
  config = { ...stripHeaders(entry.configTemplate), credentialRef: refName }
}
```

`stripHeaders` 与 `pack-store.js:305` 的 `const { headers: _placeholderHeaders, ...rest }`
是同一动作：模板里的占位符 header 一律丢弃（它在 ref 解析时会由
`resolveCredentials` 重新注入）。

**为什么必须拒绝而不是降级**：存一个带 `<your_token>` 占位符的条目，会得到一个
永远 401 的 server，比不装更糟——而且它看起来是装好的。`pack-store.js` 的注释
已经把这条理由写过（"storing the template's placeholder would create a server that
can never authenticate"）。

### D3 存量明文：掩码 + 标形态，不静默改写

读取面对 `config.headers.Authorization`（大小写不敏感，含 `x-authorization`）
一律掩码成 `Bearer ••••` 之类，并给每条记录附 `credentialShape: "ref" | "inline"`。

**不改 DB 的理由**：静默替换用户凭据会让「我明明填了 token 却不工作」无从排查。
掩码让泄露面消失，形态标记让界面能说「这条用的是内联凭据，建议改走连接入口」，
改与不改由用户决定。

**备选**：一次性迁移把所有 inline 转 ref。否决——inline 条目里可能是用户自己的
非 registry 凭据（第三方 SaaS PAT），转成 ref 会把它换成另一把 token，等于改坏。

### D4 掩码在序列化层，不在存储层

读取面的掩码放在 `extension-store.js` 的读取函数里（或路由的序列化处），
存储层保持原样。理由：D3 决定不迁移，那 DB 里就得留着原值；掩码是**呈现纪律**，
属于读面。这与 `catalog.js` 的 "tokens never reach the browser" 是同一条纪律的延续。

## Risks / Trade-offs

- **[存量明文仍在 DB 里]** → 掩码只挡读取面；能读 DB 的仍能拿到。这是有意的
  取舍（D3）。缓解：读面掩码 + 界面上「内联凭据」标记 + 文档指引用户重装。
  彻底清除需要一次显式迁移，留给后续按存量规模决定。
- **[改判定后，未连凭据的手动安装会变成 409]** → 用户第一次遇到会以为是回归。
  缓解：409 体里带 `reason` + `connectPath`（与 pack 安装同一形状，界面已有渲染）。
- **[`reused` 分支的疑点未解]** → 实测见过「extensions 里有、mcp.patch.yml 里没有」。
  `reused` 的语义（配置未变则不重写）本身是对的，但**没有任何路径验证「已存在的
  那条是否真的进过 patch」**。本变更加一个 spike 任务去复现；复现不了就不改。

## Migration Plan

1. 改 `extensions.js` 判定 + 分支（D1/D2）。
2. 读取面掩码（D3/D4）。
3. 存量条目：不迁移。界面上按 `credentialShape` 提示。
4. 回滚：判定改回 `=== "registry"` 即恢复原行为（但明文会回来，只在紧急时用）。

## Open Questions

- 存量 inline 条目的规模有多大？决定要不要做一次显式迁移。（本变更不阻塞，读一次
  `SELECT count(*) FROM extension_configs WHERE json_extract(config,'$.headers.Authorization') IS NOT NULL` 即可回答。）
