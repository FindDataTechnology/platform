# Proposal

## Why

谦面那轮 `fix-facet-catalog-credential-parity`（2026-11-22 已上产）修了服务端的一处判断：

```js
// registry-bridge.js:67
MARKET_ORIGINS = new Set(["registry", "facet-catalog"])   // 双认
```

但**只改了服务端**。全仓还有六处按 `origin` 判断的地方仍然只认 `registry`，其中三处造成真实后果：

| 位置 | 后果 |
|---|---|
| `server/pack-author.js:76` | `/market-servers` 过滤掉 `facet-catalog`，**作者的工具选择器漏掉这些工具** |
| `web/.../PackDraftsView.tsx:386` | 同一功能的客户端一半，同样只列 `registry` |
| `web/.../McpServerForm.tsx:68,123` | 表单对 `facet-catalog` 条目**索要用户密钥**，而服务端会丢弃或回 409 |

后两条合起来是一个完整的用户伤害链：

```
用户点「安装」一个谦面目录来的工具（origin: facet-catalog）
        |
        v
McpServerForm 的 isRegistrySetup = false    ← 只认 registry
        |
        v
表单渲染空白的 Authorization 输入框，
提示 "Bearer <your_token>"
        |
        v
用户按提示粘贴自己的网关 JWT
        |
        v
POST /api/extensions/mcp
        |
        +--> 已连凭据：服务端 isMarketInstallableEntry(entry) = true
        |     → 丢弃 submitted.headers，改存 credentialRef
        |     → 用户填的密钥被静默丢弃（白填）
        |
        +--> 未连凭据：409 credential-required
              → 用户先填了一轮，才被告知要先连接
```

这正是谦面那次事故的同一条路径，只是发生在 壹座 的 UI 上：`fix-facet-catalog-credential-parity` 的 proposal 里记着，`registry-bridge` 的注释也写过这个教训——**「Comparing against 'registry' by hand is what silently turned the whole chain off when the deployment moved to the facet projection」**。判断散在各处，就是会一处一处地漂。

## What Changes

- **把「是不是市场来源」收敛成一个判据**：`isMarketInstallableEntry`（`registry-bridge.js`）是唯一真相，通过 `@platform/core` 暴露给前端。六处手写的 `origin === "registry"` 全部改用它（或按它的语义改写）。
- **修功能缺口**：`/market-servers` 与工具选择器都列出 `facet-catalog` 来源的条目——作者能在包里引用谦面目录的工具。
- **修真缺陷**：市场条目（任一 origin）的安装表单不再索要用户密钥；它只出示「需要连接凭据」的路径，与服务端行为一致。
- **徽标改中性**：`Registry` 是英文硬编码且语义不准（facet-catalog 不是 registry）。改为表达「来自市场」的中性标签。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `extension-marketplace`：新增「市场来源的判断只有一个」——条目是否来自市场 SHALL 由单一判据回答，两个供货通道（registry / facet-catalog）SHALL 被同等对待；任何按 `origin` 手写比较的过滤 SHALL NOT 存在。
- `extension-management-ui`：市场来源条目的安装表单 SHALL NOT 索要用户密钥（服务端按存储凭据解析），与「需要连接凭据」的服务端行为一致；作者选择器 SHALL 列出全部市场来源的工具。

## Impact

- **服务端**：`server/pack-author.js`（`/market-servers` 过滤器）。
- **前端**：`McpServerForm.tsx`（两处）、`McpMarketCard.tsx`、`SkillMarketCard.tsx`、`PackDraftsView.tsx`。
- **共享**：`registry-bridge.js` 的判据经 `@platform/core` 暴露或复制其语义（见 design D1）。
- **文案**：徽标中性化，五语。
- **不受影响**：安装/鉴权/凭据解析的服务端行为（已正确）、目录页、pack 详情页。
- **风险**：改的是判据本身，判错会让工具列表突然变多或变少。→ 用「服务端与前端对同一组条目得出相同结论」的测试钉住，并加一条反例（`bundled` 不算市场来源）。