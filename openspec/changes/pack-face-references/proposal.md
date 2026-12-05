# Proposal

## Why

registry 侧已经把「裁剪过的聚合工具面」做成了一等对象：`fd-mcp-registry/faces/*.yaml` 的 8 个 face（quant、sentiment、wire-customer、lex-ops、zhengxin、zhesi、erp、info），每个都按运营决定裁剪了工具集，服务在 `/virtual/<face>/mcp`。但**谦面的供给面消费不到它**：`market-catalog.json` 的 30 个 mcpServers 里没有任何一个 face，订阅者看到的货架只有后端服务器全集。

更糟的是发布闸与安装侧解析的不是同一个对象。发布闸看得见 face（`registry-bridge.js` 的 `mergeVirtualFaces` 把已启用 face 以裸名与 `virtual-<name>` 索引进 server index，工具面取别名集合），安装侧看不见（`facet/cli/facet.js` 与 `gateway` 的 `consumerEndpoint` 都只拼 `${REGISTRY_URL}/${name}/mcp`）。

实测（2026-12-05，经代理对公网）：`GET /quant/mcp` 返回 `text/html` 的注册处 SPA，`POST` 回 405；`POST /virtual/quant/mcp` 回 401（真实 face 端，先鉴权后握手）。`quant` 不是已注册的后端服务器（真正注册的是 `fd-quant`）。于是一个写 `registryName: "quant"` 的 pack 能在发布时按 face 的 52 个别名校验通过，装到订阅者机器上却落到一个不存在 MCP 协议面的路径。**判据判的对象与安装写的对象不是同一个**，正是 `criterion-must-fire-on-real-data` 与 `verification-chain-must-reach-the-judge` 要拦的形态。

（同名歧义目前只是潜在问题，不是线上现象：8 个 face 名与 30 个已注册服务器名交集为空。本 change 仍把「同名必须显式选择」写成规则，是因为 face 名由运营声明、服务器名由发布者注册，两者迟早会撞上，而到那时静默择一比报错更难查。）

## What Changes

- **face 成为可被 pack 引用的对象**：pack manifest 的 MCP 引用新增可选声明（`face: true` 或等价的显式形态），指明该 `registryName` 指的是 registry face 而非同名后端服务器。校验拒绝引用一个既非已启用 face、也非已注册服务器的名字，并在两者同名时要求显式选择。
- **四个解析点共用同一个名字含义**：发布闸、谦面 MCP 目录、cell 安装、facet CLI 写编辑器配置，全部经一个解析函数把「引用」映射到端点与工具面。同名时 face 与服务器都可用，但**必须显式声明**，缺省行为逐字节不变（今天的 pack 全部指向后端服务器）。
- **face 进入谦面 MCP 目录**：`supply-catalog` 的 `mcp` 物种纳入已启用的 face，卡片标注它是聚合面（成员后端、别名数），不冒充后端服务器；可见性沿用同一套 group 规则。
- **负例自证**：引用 face 的 pack 装到 harness 后，`tools/list` 只见 face 别名，不见后端全集；未声明 `face` 却与 face 同名的引用在发布时被拒并指名歧义。

## Capabilities

### New Capabilities

- `pack-face-references`: pack 的 MCP 引用可以指名 registry face，以及「同一个名字在发布闸、目录、安装、编辑器配置四处解析到同一端点与同一工具面」的一致性契约，含同名歧义的显式选择规则与负例自证。

### Modified Capabilities

- `pack-installation`: 「MCP references resolve through the subscriber's own credentials」扩为「解析经统一函数，face 引用解析到 `/virtual/<face>/mcp` 且声明工具面即 face 的别名集合」。
- `facet-editor-cli`: 打印与写入的端点对 face 引用取 face 路径；写进编辑器的条目带 face 端点，不带后端全集端点。
- `supply-catalog`: `mcp` 物种纳入已启用 face，每条标注其为聚合面并携带成员与别名信息，不冒充后端服务器。

## Impact

- **新/改代码**：`lib/pack-manifest.js`（引用形态校验）、`lib/publish-tool-gate.js`（同名歧义拒绝）、`registry-bridge.js`（一个解析出口 `resolveMcpReference()`，`consumerEndpoint`/`mergeVirtualFaces` 改走它）、`facet/cli/facet.js`（`writeMcpConfig` 与端点打印走解析出口）、`gateway/supply-store.js` 的 catalog 投影（mcp 物种加 face 家族）、`facet/mcp-catalog.js` 卡片（聚合面标注）。
- **数据**：无 DB 迁移。face 真源仍是 registry 的 `faces/*.yaml`；谦面与 cell 都是读面。
- **兼容**：新声明全部可选；未声明的引用、未被 face 占用名字的引用，行为与今天逐字节一致。同名但未声明 → 发布报错，不是静默择一。
- **依赖**：无新增 npm 依赖。
- **顺序**：解析出口先行（四个消费点都必须走它），face 的目录可见性可与 pack 引用分开上线。

## Assumptions / Non-Goals

- **非目标**：不改 registry 的 face 导入与鉴权（`virtual-mcp-servers` spec 不动）；不做「pack 自定义 face」（face 仍由运营在 registry 侧导入，pack 只引用）；不改 `/virtual/<face>/mcp` 的鉴权要求——face 仍要凭据，与后端服务器同一条凭据车道。
- **前提**：face 的 `is_enabled` 与可见 group 是它的可用性真源；一个未启用或订阅者无权访问的 face，安装报告如实标不可用，不阻断 pack 其余部分。
