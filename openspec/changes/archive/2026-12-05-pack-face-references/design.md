# Design

动机见 `proposal.md`；行为契约见 `specs/pack-face-references`、`specs/pack-installation`、`specs/facet-editor-cli`、`specs/supply-catalog`。这里只记实现形状与决定。

## Context

- **face 真源在 registry 仓**（`fd-mcp-registry`）：`faces/*.yaml` 经 `registry/services/face_manifest_service.py` 导入为 `virtual_server` 记录，nginx 服务在 `/virtual/<face>/mcp`。face 的 `is_enabled` 与 `required_scopes` 由 registry 的 `virtual-mcp-servers` spec 约束，本 change 不动。
- **四处解析现状**（这是本 change 的全部动机）：
  - `registry-bridge.js::mergeVirtualFaces()` 把已启用 face 以**裸名**与 `virtual-<name>` 两种键塞进 `registryServerIndex()`，且注释写明「server 条目优先」——于是发布闸对一条 face 引用的校验对象，取决于当时 registry 里有没有同名 server。
  - `consumerEndpoint(name, candidate)` 只做 `INTERNAL_URL_PATTERN` 过滤，回退到 `gatewayEndpoint(name) = ${REGISTRY_URL}/${name}/mcp`——永远拼不出 `/virtual/` 前缀。
  - `facet/cli/facet.js::writeMcpConfig()` 同样拼 `${registry}/${s.registryName}/mcp`。
  - `gateway/supply-store.js` 的 `catalogMcpEntries()` 只遍历 `listMcpServers()`，face 不在其中。
- **实测端点形状**（2026-12-05，经代理对公网）：`GET /quant/mcp` → 200 但 `Content-Type: text/html`（注册处 SPA 回退），`POST` → 405；`POST /virtual/quant/mcp` → 401。即「安装侧拼出的端点」根本不提供 MCP 协议面。8 个 face 名与 30 个已注册服务器名交集为空，同名冲突目前是潜在形态而非线上现象。
- **现有 pack 全都不引用 face**：本仓 `packs/*/manifest.json` 4 个包，MCP 引用只有 `chatwoot` 一个；英文市场目录 30 个 mcpServers 无 face。所以本 change 的兼容面是「全绿不回归」而不是「迁移存量」。

## Goals / Non-Goals

**Goals**

- 一个解析出口，四个消费点共用：给定 `{name, face?}` 返回 `{endpoint, toolFace, kind, unavailableReason}`。
- `face: true` 在 manifest 校验、publish 闸、安装、CLI 写编辑器四处含义一致。
- 同名歧义在发布时判红，不静默择一。
- 目录能列出 face，且不与同名后端条目混淆。

**Non-Goals**

- 不改 registry 的 face 导入、鉴权、nginx 路由。
- 不做「pack 自带 face 定义」（face 仍由运营导入）。
- 不在本 change 里改 skill 面的路由（那是 `harness-skill-router`）。

## Decisions

### D1 — 显式 `face: true`，不靠命名约定

face 名由运营在 registry 声明，服务器名由发布者注册，两个命名空间今天不相交（8 face / 30 server，交集空），但没有任何机制保证明天仍不相交。任何「名字在 face 表里就是 face」的推断，会让一个今天指向后端服务器的 pack 在某个同名 face 出现的瞬间改变含义。故 manifest 加一个可选布尔 `face`，缺省 false = 后端服务器语义，逐字节保持今天行为。

**替代方案**：用 `registryName: "virtual-quant"` 前缀约定。被否——`mergeVirtualFaces` 已经同时索引裸名与 `virtual-<name>`，前缀并不能区分「后端恰好叫 virtual-x」的情形，且会让 pack 作者需要知道 registry 内部命名习惯。

### D2 — 解析出口放在 `registry-bridge.js`，签名只吃必要信息

```
resolveMcpReference({ name, face }, { index }) ->
  { kind: "server" | "face" | "unresolved" | "ambiguous",
    endpoint, toolFace: string[] | null, reason }
```

`index` 传入 `registryServerIndex()` 的结果（已含 `mergeVirtualFaces` 的 face 条目），但 face 条目必须带自己的标记——今天的 index 里 face 与 server 同形（都是 `{toolList, commercialTools, endpoint}`），无法区分。故扩 index 的条目形状：加 `kind: "face" | "server"`。这是纯增量字段，今天的消费者不看它。

**为什么不新造一个模块**：四处消费点已经全都 import `registry-bridge.js`（`publish-tool-gate` 经 `server/routes/packs.js` 与 `gateway/pack-publish-gates.js`，CLI 自带镜像但同源）。放这里才能保证「一个出口」不是靠纪律。

**CLI 的镜像问题**：`facet/cli/facet.js` 是独立 npm 包，不 import `registry-bridge.js`。它今天自己拼端点。做法是让 CLI 在 `install` 时从服务端拿到**已解析的端点**（pack 详情响应里带 `resolvedEndpoint` 与 `resolvedKind`），而不是本地重算。CLI 与服务端因此共用一个真源，而不是两份实现。

### D3 — 同名歧义：发布红，安装不猜

`resolveMcpReference` 在 `{name}` 同时命中 face 与 server 且未声明 `face` 时返回 `kind: "ambiguous"`。今天这种情况不存在（交集为空），但规则必须先于事实成立。

- 发布闸：`ambiguous` → 拒绝（`mcp_face_ambiguous`）。
- 安装：`ambiguous` → 按缺省语义解析为后端服务器并记警告，见下。

**为什么发布红而不是警告**：发布是唯一能拦住「这个 pack 到底连到哪」的时刻；装到订阅者机器上再发现工具面不对，代价是订阅者的上下文和信任。

**为什么安装不红**：一个**已发布**的历史版本不会重跑发布闸。若某天一个与它引用的服务器同名的 face 出现，严格解析会让它装不上——一个更晚出现的外部事实使已上架的东西不可用，这是我们不能接受的。故歧义红只在**发布**路径生效；安装路径对同一输入按缺省语义给 `server` + 警告。两条路径对同一输入结论不同，是有意的：发布要严格，安装要向后兼容。

### D4 — face 的工具面是别名集合，`allowTools` 对它取交集语义不变

face 的别名集合来自 `/api/virtual-servers{path}` 的 `tool_mappings[].alias ?? tool_name`（`mergeVirtualFaces` 已经这么取）。face 引用的 `allowTools` 校验与服务器引用走同一个 `toolFaceErrors` / `declaredToolsByServer`，只是 `index` 里该条目的 `toolList` 是别名集合。无需新代码路径。

### D5 — 目录的 face 条目

`catalogMcpEntries()` 加一段：遍历 `mergeVirtualFaces` 的结果（需要一个可复用的导出，今天它是 `registryServerIndex` 内部函数），生成条目：
```
{ name: faceName, kind: "face", members: [backend paths], aliasCount, endpoint: `${base}/virtual/${faceName}/mcp`, ... }
```
同名不 dedupe（spec 要求两条都在）。

**可见性**：face 的 group 门在 registry 侧（`required_scopes` 是 scope 不是 group）；供给目录的 `groups` 字段对 face 暂取空集（= public），并在卡片上如实标「聚合面」。这是保守选择：face 的可达性最终由 `/virtual/<face>/mcp` 的鉴权在连接时裁决。若后续需要按 group 收窄 face 卡片，那是 registry 侧扩 `required_groups` 的独立工作。

## Risks / Trade-offs

- **CLI 与服务端两处解析仍有漂移风险** → 端点由服务端在 pack 详情里下发（D2），CLI 不自算；加一条契约测试：同一 pack 的详情响应与安装写入的端点逐字节相同。
- **face 卡片可见性偏宽（public）** → 卡片可见 ≠ 可调用；连接时仍 401。接受，并在卡片标「命中需凭据」。
- **`registryServerIndex` 形状变更** → `kind` 是纯增量；消费方（`publish-tool-gate`）不看它就不会受影响。加断言：无 `kind` 的条目按 server 处理。
- **历史版本同名包装不上** → 已由 D3 的安装侧退化处理；发布侧严格。

## Migration

无数据迁移。上线顺序：①解析出口 + index `kind` 字段（不改行为）→ ②publish 闸的歧义红与 `face` 声明校验 → ③安装/CLI 走服务端下发端点 → ④目录 face 条目。①–③ 是行为收紧但都只在 `face: true` 时生效；④ 是新增展示。

## Open Questions

- face 的 group 级可见性是否需要（现在只有 scope）。可等第一个「不宜对全部订阅者公开的 face」出现再决定。
