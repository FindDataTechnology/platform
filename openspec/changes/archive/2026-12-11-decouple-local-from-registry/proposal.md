---
stories:
  - us-local-zero-dependency
---

# Proposal

## Stories

- `us-local-zero-dependency`


## Why

ADR-0007 的 D5 判据：「干净机器零外部依赖完成发现→安装→聚合→出口→看板全链」。今天的硬阻断在 `facet/index.js:58`：

```js
import { getAgentEntries as getBridgeAgentEntries } from "../registry-bridge.js";
```

本地的 MCP 目录与 agent 清单**远程读我们的 registry**（`registry-bridge` 按 `REGISTRY_URL` 拉取）。这使「本地不依赖我们的服务器」在结构上不成立——断网或 registry 不可达时，本地 facet 的目录面为空/降级。

同时能力目录存在两份真源：本地 `catalog.json`（静态、五语、G1/G2/G3 导出闸）vs 线上 registry（MongoDB）。两份必然漂移。

## What Changes

- **本地目录源本地化**：新增 `facet/mcp-catalog-local.js`——从本地来源构建 MCP 目录投影：(a) 已装 pack 的 `mcpServers` 声明聚合；(b) 可选的本地快照 `catalog.json` 的 mcp 物种（`platform-blueprint-catalog` 落地前读 `market-catalog.json` 兜底）。`registry-bridge` 改为**可选增强**：`REGISTRY_URL` 配置时仍可拉远程（线上部署用它），未配置时本地源生效——**默认本地**。
- **目录契约统一**：catalog.json 的 species 形状成为唯一契约；registry API 降级为它的在线生成器（本 change 只做消费侧统一，生成侧归 `registry-as-plugins`）。
- **零依赖判据可测**：新增 `scripts/probe-local-zero-dependency.mjs` 链探针——起本地 facet（无 REGISTRY_URL）→ 断言目录面非空（来自本地源）→ 断言进程日志/抓包无指向我们域名的请求 → 四态退出码。
- **降级诚实**：本地源为空时目录面如实「无可装清单」（不显示假空、不远程兜底）。

## Capabilities

### New Capabilities

- `local-first-catalog`: 本地目录源的完整契约——已装 pack 声明聚合、本地快照物种消费、registry-bridge 可选化（默认本地）、零依赖探针。

### Modified Capabilities

（无——`supply-catalog` 的物种形状不动；本 change 只改消费侧的数据来源优先级。）

## Impact

- 代码：`facet/index.js`（import 与 initSupplyCatalog 的数据源切换）；新 `facet/mcp-catalog-local.js`；`registry-bridge.js`（保持 API，调用方改为可选）；新探针脚本。
- 测试：本地源单测（已装 pack 聚合、快照兜底、空态诚实）；探针四态。
- 与 `facet-plugin-host` 关系：互不阻塞（本 change 不需要插件宿主；插件化后本地目录源可成为 `mcp-local` 插件的实现——本 change 先直接落地，插件化后迁移）。
- **Non-goals**：不改 registry 服务端（生成侧归 registry-as-plugins）；不做 catalog.json 的在线同步机制（离线快照即可，同步另议）。
- 风险：本地聚合的 MCP 目录与线上 registry 目录字段形状若不一致，消费方仍需适配——以 catalog.json 物种形状为唯一契约（D 设计）。
