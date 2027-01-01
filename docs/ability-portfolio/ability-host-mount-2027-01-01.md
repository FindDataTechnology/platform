# 宿主按 ability 声明代挂 MCP + 工具面矩阵前三件能力（2027-01-01）

对应故事：`us-ability-host-mount`（`product-blueprints/ability-layer.yaml` v12）
对应变更：`openspec/changes/ability-host-mount/`
承接：`docs/ability-portfolio/finance-erp-pilot-2027-01-01.md` 留下的顺序约束「宿主按 ability 声明代挂 MCP 之前，
不能去内嵌 pack 的 mcpServers」。

## 一、宿主代挂（resident ACP chat）

### 改了什么

| 文件 | 内容 |
|---|---|
| `facet/acp-ability-mcp.mjs`（新） | 纯函数。`abilityMcpDeclarations(snapshot)` 聚合同名 `registryName` 的声明（`allowTools` 排序去重并集、端点集合、来源）；`abilityMcpRows()` 产出最终发给 `session/new` 的行 |
| `facet/acp-ability-mcp.test.mjs`（新） | 11 条 node:test 用例 |
| `facet/acp-chat.js` | `#prepareAbilityTurn` 里调用 `abilityMcpRows()`（operator 名字作为 `existingNames`、网关/桥经 `probeAbilityGateway`/`probeMcpBridge`、市场目录经 `loadMarketMcpCatalog`、调用键经 `resolveMcpInvocationKey`），把 ability 行并入 `mcpPlan`（契约评估因此看得到它们），存 `this._abilityMcp`；`ensureStarted` 的 `mcpByName` 按「ability 行 → operator → spec.acpMcpServers」顺序 set（operator / 显式行同名覆盖 ability）；`record.abilityMount.mcp = {mode, wired, skipped}`（`summary()`/`snapshot()` 可见） |
| `facet/acp-chat.test.mjs` | 新增端到端用例「AcpChatSession host-mounts ability-declared MCP rows onto session/new (gateway-narrowed)」 |

### 规则（与 `ability-contract` 裁决口径一致）

| 情形 | 结果 |
|---|---|
| 声明带 `allowTools` | 必须经 `mcp-ability-gateway` 包成 stdio 行（`--allow … --http-url …`）；网关不可用 → `ability-gateway-unavailable`，不挂整面 |
| 声明带 `endpoint` | 直接用；多个不同端点 → `ambiguous-endpoint` |
| 声明没写 `endpoint`（旧 ability 的形态） | 走与 spawn 相同的市场目录 `configTemplate.url` 兜底（不复制占位 `Authorization`）；仍无 → `no-endpoint` |
| operator `mcp.json` / `spec.acpMcpServers` 已有同名 server | operator 优先 → `operator-provided` |
| 有调用键（`FACET_MCP_KEY` / credentials.json） | 行上挂 `Authorization: Bearer …`，与 spawn 一致 |
| 传输层给不出行（未知 harness / stdio harness 缺桥） | `mode: unavailable`，所有行进 `skipped` 并带 `transport-*`，一行都不发 |
| http harness（claude / acp / codex） | 行不带 `type`；stdio harness（doubao）行带 `type: "stdio"` 或经桥 |

### 验证（本机实跑）

- `node --test facet/acp-ability-mcp.test.mjs` → `tests 11 / pass 11 / fail 0`
- `node --test facet/acp-chat.test.mjs` → `tests 22 / pass 22 / fail 0`（含新增端到端；原有 21 条未回退）
- 端到端用例断言：无 operator 配置时，ability 声明的 `fd-erp-ledger-mcp`（`required: true`、`allowTools: ["query_balance","submit_proposal"]`、`endpoint`）以网关 stdio 行进入 `session/new`；`args` 含 `--allow query_balance,submit_proposal` 与 `--http-url https://mcp.example/fd-erp-ledger-mcp/mcp`；`Object.hasOwn(row,"type") === false`（http harness）；回合契约 `ok: true`、`resolvedMcp = ["fd-erp-ledger-mcp"]`、`abilityMount.mcp.wired = ["fd-erp-ledger-mcp"]`

## 二、工具面矩阵前三件能力（无承接的 top3）

数据口径：线上 `GET /api/packs`（49 个 pack）逐个取详情，`manifest.mcpServers[]` 的 `allowTools` 并集，
端点取同一条记录的 `resolvedEndpoint`（不本地拼 URL）。

| server | 消费 pack 数 | 工具面（并集 / 交集） | 承接能力 | 版本 | digest（发布回执） |
|---|---|---|---|---|---|
| `fd-quant` | 6 | 53 / 0 | `quant-compute-core`（新） | 1.0.0 | `bfe9e922a77b1cf38953fcc5e1532bee0e52c03264a83b2ad78c62a043ecfea5` |
| `fd-paper-trading` | 5 | 19 / 9 | `paper-trading-core`（新） | 1.0.0 | `700b8108ff6d05f82e9bf1e6da1666b714d80bde12b646ad2163de576f93765e` |
| `wire-build-mcp` | 6 | 16 / 2 | `artifact-building`（补齐，保留原 3 张技能卡） | 1.1.0 | `4b27b3a879c42aa932e97b3bbc1115b4fac8632258c409ac30666879898545e1` |

manifest 入库：`docs/ability-portfolio/ability-manifests/{quant-compute-core,paper-trading-core,artifact-building}.ability.json`
（三份均 `facet ability validate --file` → `"valid":true`）。

为什么 `wire-build-mcp` 是给 `artifact-building` 升 1.1.0 而不是新建 `*-core`：已有一个语义完全对应的技能能力
（3 张技能卡 + 描述「基于数据与信号构建表单、文档、看板等 artifact」，来源 pack `50Tp…` 正是 16 件工具面的全集持有者），
按既有先例（`macro-region-analysis` / `industry-chain-analysis` 同样「技能 + mcpServers」同身）补工具面即可；
`fd-quant` / `fd-paper-trading` 跨 6 / 5 个不同域的 pack 使用，没有单一技能能力统领，按 `erp-ledger-core` 先例新建工具面能力。

并集而不是交集：核心能力承载完整工具面，更窄的封顶仍由各 pack 自己 `mcpServers.allowTools` 声明（不删 pack 的任何声明）。

### 发布后云端核验（实跑）

```
GET https://facet.finddatatech.cloud/api/abilities/quant-compute-core   -> version 1.0.0 / stable 1.0.0 / fd-quant 53 件，端点 https://mcp.finddatatech.cloud/fd-quant/mcp
GET .../paper-trading-core                                               -> version 1.0.0 / stable 1.0.0 / fd-paper-trading 19 件，端点 https://mcp.finddatatech.cloud/fd-paper-trading/mcp
GET .../artifact-building                                                -> version 1.1.0 / stable 1.1.0 / wire-build-mcp 16 件，端点 https://mcp.finddatatech.cloud/wire-build-mcp/mcp
```

### 矩阵重跑（`python3 scripts/ability-tool-surface-matrix.py --out-dir docs/ability-portfolio`）

| 指标 | 之前 | 现在 |
|---|---|---|
| abilities | 58 | 60 |
| servers_with_ability | 11 | 14 |
| servers_without_ability | 21 | 18 |

三件 server 的 `status` 均为 `covered`（`covering_abilities` 指到上表能力与版本）。

## 三、验收场景（`openspec/changes/ability-host-mount/acceptance.yaml`）实跑

| 场景 | expect | 结果 |
|---|---|---|
| A1 `node --test facet/acp-ability-mcp.test.mjs` | `fail 0` | OK |
| A1 `node --test facet/acp-chat.test.mjs` | 含 `host-mounts ability-declared MCP rows onto session/new` | OK |
| A3 云端 abilities 三件 | `1.0.0 53 1.0.0 19 1.1.0 16 True` | OK |
| A4 矩阵汇总 | `14 18 60` | OK |
| A5 validate ×3 | `"valid":true` | OK |
| A5 蓝图检查 | `通过` | OK（17 story，version 12） |

## 四、没做 / 仍开的（如实）

- **未改 spawn 路径**（`facet/cli/work-session.mjs` 已有部分接线）与 `facet chat` CLI（`packMcpPlan` 走 pack 自己的 mcpServers）。
- **未给 20 个旧 ability 回填 `endpoint`**：它们只有 `registryName + allowTools`，resident 侧靠市场目录兜底上线；
  是否写进 manifest 是数据问题，另议。
- **未给消费这三个 server 的 pack 写 `abilityRefs`**：fleet-packs 的引用写入按 ERP 试点方式另轮做（见 tasks.md 4.1）。
- **云端 `lib/ability-store.js` 的 deprecated 派生修复仍需部署**（本仓库单测 28 条已过）。
- 万星云侧迁移演练三条（A2/A3/A4）另见 fd-wanxing 仓库的审计记录：万星公开面已恢复 200，但 ERP 包仍未部署到云侧、`fd-erp-ledger-mcp` 仍缺 key，A1/A2 仍红（如实，不拿快照冒充）。
