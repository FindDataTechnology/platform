# Delta for wanxing-runtime-connectors-evidence

## Purpose

锁定 `us-wxr-connectors` 故事的两条验收场景判据：连接器上游端点由 `mcp.json` 实时读取、改指第二实例后同一调用契约仍成功且旧实例不再收到调用（A1）；上游不可达显式返回 502 `connector_unreachable` 并落失败日志、不静默降级为空结果（A2），作为 `wanxing-runtime-connectors-evidence` 的声明与执行证据口径。

## ADDED Requirements

### Requirement: 连接器上游端点由配置决定，换实例不改调用方契约
连接器上游端点 SHALL 来自运维配置（`mcp.json` 的 `mcpServers.connector.url`），且每次调用实时读取而非模块加载期缓存；将配置改指另一实例后，同一个调用方契约（同 URL、同请求体字段）的下一次调用 MUST 仍成功并落到新实例，旧实例 MUST NOT 再收到该调用。

#### Scenario: 改配置重指向后同一契约调用仍成功
- **GIVEN** 一个经 `/api/packs/internal/connector-action/:packId/:agentId` 调用的连接器绑定，以及两个都在监听的最小 MCP-over-HTTP 实例 A / B
- **WHEN** 先把 `mcp.json` 指向 A 并完成一次成功调用，再只修改 `mcp.json` 指向 B，用完全相同的请求体再调用一次（含 actor 身份路径与 deployer 路径）
- **THEN** 第二次调用仍返回 200 `{ok:true}` 且文本来自 B；A 不再收到新的 `tools/call`；actor 预检（`/api/tenant/service-whoami`）也落到 B 且带同一 actor 头

### Requirement: 上游不可达显式报错并留痕，不静默降级为空结果
连接器上游不可达、超时或返回 5xx 时，mediated 调用 SHALL 返回明确的连接器错误码（`connector_unreachable` / `connector_timeout` 等，内部路由映射 502/504），并写入失败记录（含 bindingKey / tool / origin，不含参数与凭据）；响应 MUST NOT 含 `text` 字段或伪装成成功的空结果，缺失/`null` 结果与 `isError` 工具结果同样 MUST 判失败。

#### Scenario: 上游不可达两条路径均显式失败并记录
- **GIVEN** 连接器配置指向一个无监听的回环端口
- **WHEN** actor 身份调用（预检阶段发现不可达）与 deployer 调用（MCP 调用阶段发现不可达）分别发起
- **THEN** 两者均返回 HTTP 502、`{ok:false, code:"connector_unreachable"}` 且不含 `text`；日志各有含 `connector_unreachable`、bindingKey、tool、origin 的记录且不含凭据；网络错误/5xx 分类为 unreachable、超时分类为 timeout、`null` 结果按 `connector_tool_error` 记录

### Requirement: 故事场景判据以真实双实例/真网络真跑为证据
`scripts/test-wanxing-runtime-stories.mjs` SHALL 以 `node --test` 真跑 `scripts/test-connector-retarget.mjs` 的 A1/A2 用例，串起真实 internal route、真实 connector mediation 与真实回环 HTTP 连接器实例；脚本缺失、依赖缺失或任一断言失败 MUST 以非零退出并具名报红，不得改用静态文件锚放绿。

#### Scenario: 两条场景判据可复跑
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-connectors --scenario A1` 与 `--scenario A2`
- **THEN** 两条命令均退出 0 并输出 `pass us-wxr-connectors.A1` / `pass us-wxr-connectors.A2`；任一真跑断言不成立时具名 fail 非零退出

### Requirement: 声明与蓝图双侧登记
`acceptance.yaml` SHALL 以 dotted 场景声明覆盖 `us-wxr-connectors` 的 A1/A2 两条场景，且 `product-blueprints/wanxing-runtime.yaml` 的 `us-wxr-connectors.links.changes` MUST 含 `wanxing-runtime-connectors-evidence`，故事 `status` MUST 保持 `ready`（不手改 verified）。

#### Scenario: 声明与蓝图双侧登记可核
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs wanxing-runtime-connectors-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/wanxing-runtime.yaml`
- **THEN** 两条命令均退出 0；声明 2 条 scenario valid，蓝图通过且 `us-wxr-connectors` 仍为 ready 并挂载该 change