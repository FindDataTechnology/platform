---
stories: [us-ability-host-mount]
---

# ability-host-mount — 宿主按 ability 声明代挂 MCP + 工具面前三个高频能力

## Stories

- `us-ability-host-mount` — 宿主（resident ACP chat）在回合准备阶段把挂载快照里各 ability 的 `manifest.mcpServers` 变成真正发给 `session/new` 的 MCP 行；同时按工具面矩阵造出前三件无承接的工具面能力（`fd-quant` → `quant-compute-core`、`fd-paper-trading` → `paper-trading-core`、`wire-build-mcp` → `artifact-building@1.1.0`）（`product-blueprints/ability-layer.yaml` v12）

## 为什么

`ability-layering-finance-erp-pilot` 留下了一条顺序约束：在宿主按 ability 声明代挂 MCP 之前，
去内嵌 pack 的 `mcpServers` 会直接断工具面——`lib/ability-context.js` 只把 ability 的 `mcpServers`
渲染成提示词里的「依赖工具面声明（是否挂载由宿主决定）」；spawn 路径已有部分接线（`work-session.mjs`
→ `abilityContractDeclarations` → `buildWorkMcpPlan`），resident ACP chat 路径（`facet/acp-chat.js`）
的 `mcpPlan` 只来自 operator `mcp.json` / `spec.acpMcpServers`，ability 声明的工具面一行都没上过线。

同时，工具面矩阵（`docs/ability-portfolio/ability-tool-surface-matrix-2027-01-01.{md,json}`）显示
32 个被 pack 用到的 MCP server 里 21 个没有任何 ability 承接，前三名是 `fd-quant`（6 包）、
`wire-build-mcp`（6 包）、`fd-paper-trading`（5 包）。没有承接工具面的能力，代挂机制只能挂到
`erp-ledger-core` 一个；先造出这三件，代挂才有真实素材可验。

## 做什么

1. **新模块 `facet/acp-ability-mcp.mjs`（纯函数）**：`abilityMcpDeclarations(snapshot)` 把同名
   `registryName` 的多个声明聚合（`allowTools` 排序去重并集、端点集合、来源）；`abilityMcpRows()` 产出
   最终线缆行：
   - operator 已有的同名 server 优先（`operator-provided`）；
   - 端点取声明里的 `endpoint`（多端点 -> `ambiguous-endpoint`），旧 ability 只写 `registryName`
     时走与 spawn 相同的市场目录 `configTemplate.url` 兜底（不复制占位 `Authorization`），仍无则 `no-endpoint`；
   - `allowTools` 非空时必须经 `mcp-ability-gateway`（stdio 行，`--allow … --http-url …`）收窄，网关不可用则不挂
     （`ability-gateway-unavailable`），绝不放整面；
   - 传输形态只交给 `mcpRowsForHarness`（http harness 行不带 `type`；stdio harness 走桥或不可用全记 skipped）；
   - 有调用键（`resolveMcpInvocationKey`）时挂 `Authorization: Bearer …`，与 spawn 一致。
2. **resident 路径接线 `facet/acp-chat.js`**：`#prepareAbilityTurn` 里把 ability 行并入 `mcpPlan`
   （契约评估因此能看到 ability 声明的 server），存到 `this._abilityMcp`；`ensureStarted` 发
   `session/new` 时把 ability 行放在 operator / 显式行之前（后写覆盖，operator 优先）；`record.abilityMount.mcp`
   记录 `{mode, wired, skipped}` 供 `summary()`/`snapshot()` 读。
3. **三件工具面能力**（manifest 入库 `docs/ability-portfolio/ability-manifests/`，`facet ability validate` 通过后
   `facet ability publish --channel stable`）：
   - `quant-compute-core@1.0.0`：`fd-quant` 53 件（6 包 allowTools 并集）；
   - `paper-trading-core@1.0.0`：`fd-paper-trading` 19 件（5 包并集）；
   - `artifact-building@1.1.0`：保留原 3 张技能卡，补 `wire-build-mcp` 16 件（6 包并集）。
4. **矩阵重跑**：`servers_with_ability` 11 → 14，`servers_without_ability` 21 → 18，abilities 58 → 60。
5. **单测**：`facet/acp-ability-mcp.test.mjs` 11 条；`facet/acp-chat.test.mjs` 新增一条端到端
   （ability 声明 `required:true` 的 server 在无 operator 配置时经网关行进入 `session/new`，契约 `ok:true`）。

## 不做什么

- 不改 spawn 路径（`work-session.mjs` 已有部分接线）与 `facet chat` CLI 的 `packMcpPlan`；
- 不给现有 20 个已带 `mcpServers` 但没写 `endpoint` 的旧 ability 回填端点（它们已能经市场目录兜底上线，
  是否写入 manifest 另议）；
- 不改 fleet-packs 里消费这三个 server 的 pack（引用写入走下一轮，按 ERP 试点方式）；
- 不把台账/计划写成线上状态：云端 `lib/ability-store.js` 的 deprecated 派生修复仍需部署后生效。
