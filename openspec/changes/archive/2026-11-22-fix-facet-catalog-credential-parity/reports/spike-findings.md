# Spike 4.1 / 4.2 结论（2026-11-22）

## 4.1 「extensions 有、mcp.patch.yml 无」——假设被否掉

### 原假设

`pack-store.js:468` 的 `if (item.status === "installed") effects.mcpChanged = true;`
—— `reused` 不触发刷新，导致已存在但未生效的 server 永远修不好。

### 实测

```
extensions.js（手动装）   → 无条件调 ctx.dshUpdateMcp()        ← 每次都刷
pack-store.js（pack 装）   → 只在 status === "installed" 时刷    ← 有条件的
```

手动装这条路**根本不存在**「reused 不刷新」的问题。

### 真因

`server.js:1179` 的 `dshUpdateMcp` 调 `writeMcpPatch({ agentPreset: ctx.currentPreset })`
—— **用当前选中的 preset 算 scope**。

```
装 fd-zhengxin 的那一刻，currentPreset 不是 pack 角色
  → deriveScope → persona = null → mcpKeep = null
  → keep 集合不含 fd-zhengxin
  → writeMcpPatch 按 focused 规则把它删掉
```

这是 focused 模式的**设计必然**：非 pack 角色看不见 pack 的 MCP。不是缺陷。

### 结论

**`reused` 分支不改。** 它是无辜的；改它等于为一次误判动手。
本 change 的 tasks 4.1 因此是「只量不改」，价值就是拦住这次凭猜的改动。

## 4.2 存量内联凭据规模

```
extension_configs 共 39 行
  credentialRef 形态（安全）   21
  内联 Authorization（明文）    1     ← fd-quant
  无凭据                       17
```

（`fd-zhengxin` 那条已在走查时删除，不计入。）

**1 条。** 为一条写自动迁移不划算，且内联值可能是用户自己的第三方 PAT、
转 ref 会换成另一把 token —— 所以掩码 + 形态标记是正解（design D3/D4）。

## 附带发现（不在本 change 范围）

`facet/index.js:150` 的 501 提示让用户去「壹座 → 设置 → 功能集 → 我的功能集」，
而该路由已退役（`App.tsx` 把 `/settings/packs` 重定向到 `/agents?tab=market`）。
文案过时，另一个仓，低危。

---

# 端到端验收记录（2026-11-22）

隔离实例：`PORT=3099`，全新 `PLATFORM_DATA_DIR`，`FACET_CATALOG_URL` 指向一个
stub catalog（发布一条 `origin: "facet-catalog"` 的 `fd-zhengxin`）。

```
A. 未连接凭据 → POST /api/extensions/mcp
   HTTP 409 {"code":"credential-required","ref":"registry",
             "connectPath":"/settings/connections?panel=registry"}
B. POST /api/registry/credential {"token":"FAKE-…"}  → HTTP 200 {"connected":true}
C. 再装一次（请求体里带粘贴的 Bearer PASTED-SECRET-123）→ HTTP 200
D. DB: fd-zhengxin = {"url":"…","credentialRef":"registry"}   ← 粘贴的 header 被丢弃
       含 PASTED-SECRET 的行 = 0
E. 读面: credentialShape="ref"（fd-zhengxin）/ "inline"（存量 fd-quant 类，值已掩码）
F. 整个 /api/extensions/mcp 响应体里：
     PASTED-SECRET 0 · LEGACY-LEAK 0 · FAKE-GATEWAY-TOKEN 0 · configJson 0
     "Authorization" 仅 1 处，是键名本身，值为 "Bearer …"
```

## 验收中修掉的一处真漏

首轮端到端在**存量内联行**上失败：`redactMcpCredential` 只掩了 `config.headers`，
而同一行的原始列 `configJson` 是 `config` 的字符串副本，令牌原样躺在里面。

处置：不是给 `configJson` 也做掩码，而是**直接从读面删除该字段**——它不在
`McpServer` 的线类型里（`packages/core/src/api/extensions-api.ts`），web 客户端零
消费，`e2e/sso-user-bindings.spec.js:251` 早已立了「`configJson` 不得出现在序列化
输出」的规矩。少一份凭据副本，也堵住未来字段搭便车的可能。

回归：`scripts/test-facet-catalog-credential-parity.mjs` 11/11；
`test-role-gated-extensions` / `test-facet-market-credentials` /
`test-facet-market-ref-dispatch` / `test-registry-credentials` /
`test-credential-ref-table` / `test-market-annotations` / `test-mcp-preflight` 全绿。
`test-registry-bridge` 1 失败（url-less agent dropped）——stash 掉本次改动后同样失败，
是既有问题，与凭据面无关。
