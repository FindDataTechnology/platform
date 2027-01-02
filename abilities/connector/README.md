# 连接器全局 Ability（`connector`）

连接器是 FACET 的全局版本化能力，不属于万星或任何单一产品线。`connector` Ability 只定义稳定契约与技能；实际连接平台通过可插拔 provider 接入，当前默认 provider 是 OpenConnector（`open-connector-mt`，基于上游 v1.8.0 的 Apache-2.0 fork），provider 契约 `facet-connector-provider/1`。

## 能力清单

| Ability | 覆盖能力 | 主要入口 |
| --- | --- | --- |
| `connector` | 外部系统凭据托管、连接绑定解析、PAT 授权与撤销、受控 MCP 代调、租户目录/连接投影 | `GET /api/connector/ability`、`/api/connector/connection*`、`/api/connector/bindings`、`/api/connector/inventory`、`lib/connector-mediation.js` |

## provider 边界

- `lib/connector-ability.js`：provider 注册表与 `connector` Ability 描述；默认 `open-connector`，可用 `FACET_CONNECTOR_PROVIDER` 选择已注册 provider。
- `connector-credentials.js` / `connector-bindings.js` / `connector-grants.js` / `lib/connector-mediation.js`：OpenConnector provider 的具体实现。
- 其他产品线（万星、壹座、FACET、Tide、Packs）通过 `abilityRefs` 引用 `connector`，不直连 provider origin，也不接触用户 token。
- 未来接入 Nango 等实现时，新增第二 provider 并保持同一契约，不替换 Ability 本身。

## 发布与校验

```bash
# 校验 manifest（不需要数据库）
node facet/cli/facet.js ability validate --file abilities/connector/connector.json

# 发布到本机 FACET Ability 注册表（stable 通道）
node facet/cli/facet.js ability publish \
  --file abilities/connector/connector.json \
  --url postgres://chengsishi@127.0.0.1:5432/facet \
  --published-by connector-ability
```

本地 runtime 可见面：`http://127.0.0.1:3155/api/abilities/connector` 与 `#/abilities` 的版本化注册表。provider 状态：`GET /api/connector/ability`。

约定：

- manifest 为 `schema: "ability/1"`、`id: "connector"`、`version: "1.0.0"`、`owner: "finddata/facet"`、`domain: "facet"`。
- provider 仅通过 `FACET_CONNECTOR_PROVIDER` 或显式 `providerId` 选择；未知 provider fail closed（`CONNECTOR_PROVIDER_UNKNOWN`）。
- 不把 `open-connector-mt` 升级跨过 Apache-2.0 基线（v1.9.4 及以前）；保持 fork delta 薄。