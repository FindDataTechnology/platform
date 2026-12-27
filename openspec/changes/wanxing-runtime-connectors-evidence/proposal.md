---
stories:
  - us-wxr-connectors
---

# Change: wanxing-runtime-connectors-evidence

## Why

`product-blueprints/wanxing-runtime.yaml` 的 `us-wxr-connectors`（外部工具经连接器接入，可重指向）已是 ready，但 `links.changes` 为空，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop 因而持续把它列为 story gap（no-carrier），场景证据链无法闭合。

连接器与可重指向的实现已经存在，本 change 只补故事证据载体与可复跑场景判据，不改已经生效的调用行为，不改故事正文与 ready 状态（不把故事标成 verified）：

- `connector-bindings.js` 的 `connectorOrigin()` 每次调用从 `mcp.json` 的 `connector` 行读端点（不缓存），换上游实例后下一次调用即生效；
- `lib/connector-mediation.js` 的 mediator 按次读取端点，上游不可达/超时/5xx 归类为明确的 `connector_unreachable` / `connector_timeout`，记录失败日志（不含参数与凭据），`null`/缺失结果与 `isError` 也不冒充成功；
- `gateway/packs-internal-routes.js` 将失败码映射为 502/504 并原样返回 `{ok:false, code, message}`，调用方拿不到静默空结果。

## What Changes

1. `scripts/test-wanxing-runtime-stories.mjs`：已补 `us-wxr-connectors.A1` / `A2` 两条场景判据，均真跑 `scripts/test-connector-retarget.mjs`（两个真实 MCP-over-HTTP 实例 + 一个无监听端口），不做静态锚。
2. `scripts/test-connector-retarget.mjs`：真实 internal route + 真实 connector mediation（默认 `connectorOrigin` 读 `MCP_CONFIG_PATH`），只桩最远端连接器实例；A1 改 `mcp.json` 指向第二实例后同一调用方契约下一调仍成功且落到新实例；A2 上游不可达返回 502 `connector_unreachable` 且两条路径都落日志、不带凭据、无 `text` 字段。
3. `acceptance.yaml`：2 条 dotted 场景声明（`us-wxr-connectors.A1` / `us-wxr-connectors.A2`）。
4. `product-blueprints/wanxing-runtime.yaml`：`us-wxr-connectors` 登记 `links.changes: [wanxing-runtime-connectors-evidence]`，追加蓝图 history v4，status 保持 ready。

## Stories

- `us-wxr-connectors` — 外部工具与服务经 HTTP 契约接入，端点可换而不改调用方，换上游不牵动服务本体。

## 判据口径

- A1 判「改配置即可重指向、调用方无感」：同一 POST `/api/packs/internal/connector-action/:packId/:agentId` 请求体不改，改 `mcp.json` 后下一调必须返回第二实例的答案，旧实例不得再收到调用，actor 预检也必须跟到新实例。
- A2 判「上游不可达必须显式失败并留痕」：actor 路径在预检阶段、deployer 路径在工具调用阶段分别得到 502 + `connector_unreachable`，响应无 `text`（不得降级为空结果），日志含 bindingKey/tool/origin 且不含凭据；网络/5xx 错误分类为 unreachable、超时为 timeout、缺失结果按失败处理。