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
