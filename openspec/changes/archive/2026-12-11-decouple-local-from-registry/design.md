# Design

## Context

见 proposal.md — Why。事实基线：

- `facet/index.js:58` import `registry-bridge`；`initSupplyCatalog(app, {..., registry })` 经 registry 拿 agent 清单；`registry-bridge.js` 按 `REGISTRY_URL` 拉取（远程）。
- 本地已有：已装 pack 的 `mcpServers` 声明（packs.db）、`market-catalog.json`（30 servers 快照）、catalog 物种形状（`platform-blueprint-catalog` 正在补）。
- 蓝图判据（`product-blueprints/facet-core.yaml` 的 ac-lzd-1/2）：DNS 层封 `*.finddatatech.cloud` 与全断网下全链可用——探针要能真验这两条。

## Goals / Non-Goals

**Goals:**
- 本地目录默认本地源（已装 pack 聚合 + 快照兜底）
- registry-bridge 可选化（未配置即跳过，失败降级）
- 两源统一投影为 catalog 物种形状
- 零依赖探针（四态，可真红）

**Non-Goals:**
- 不改 registry 服务端；不做快照在线同步；不做目录写面。

## Decisions

### D1 数据源优先级：已装 pack > 本地快照 > 远程（可选）

**选择**：MCP 目录投影顺序——已装 pack 声明的 server（最真实，用户装的）+ 本地快照（可装清单）+ 远程 registry（配置时并入）。同 id 时 pack 声明优先（它在跑）。

**理由**：三个来源语义不同：装的=在用、快照=可装、远程=线上目录。共存不互斥，来源标注在条目上。

### D2 探针用「封 DNS + 断网」双档对齐蓝图判据

**选择**：`probe-local-zero-dependency.mjs` 两模式：`--dns-block`（hosts 或 resolver 把 `*.finddatatech.cloud` 指向 127.0.0.1 黑洞，断言全链可用）与 `--offline`（断网，断言同一链）。判据与蓝图 ac-lzd-1/2 逐条对应。

**理由**：蓝图判据是用户可见承诺；探针就是它的执行体，不许另写一套更弱的判据（「判据域不得比名声窄」）。

### D3 registry-bridge 保持 API，调用方可选

**选择**：不改 `registry-bridge.js` 内部；`facet/index.js` 的 initSupplyCatalog 改传「数据源组合」——`registryBridge` 仅当 `REGISTRY_URL` 设时注入，否则传本地源实现（同接口形状）。远程失败 catch 后降级。

**理由**：最小 diff；线上行为逐字段不变（ac 判据「远程配置时行为不变」）。

## Risks / Trade-offs

| 风险 | 缓解 |
|------|------|
| 本地 pack 声明的 server 形状与 registry 条目不一致 | 统一投影为物种形状（D1）；两源同形单测 |
| 探针在 8GB 本机起全服务太重 | 探针只起 facet + 只读端点；或提供 `--dry` 只验数据源层 |
| 快照陈旧误导「可装」 | 条目带 provenance.updatedAt；探针不判快照新鲜度（那是 catalog 导出闸的事） |

## Migration Plan

1. `facet/mcp-catalog-local.js`（纯投影）+ 单测。
2. `facet/index.js` 数据源切换（默认本地；REGISTRY_URL 时并入远程）。
3. 探针 + 两模式；对真实本地跑一次绿灯证据。
4. 回归：线上配置夹具行为不变。
5. 归档。

## Open Questions

- 快照来源选 `market-catalog.json`（现成 30 条）还是等 `platform-blueprint-catalog` 的 catalog.json——两者都支持，实施时先接前者（无需等）。
