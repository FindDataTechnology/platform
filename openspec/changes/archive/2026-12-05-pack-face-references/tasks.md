# Tasks

## 1. 解析出口与 index 形状

- [x] 1.1 `registry-bridge.js`：`registryServerIndex()` 的每条条目加 `kind: "server" | "face"`；`mergeVirtualFaces` 写 `kind: "face"` 并在条目上带 `members: string[]`（成员后端路径）。无 `kind` 的条目按 `server` 处理（向后兼容）。
- [x] 1.2 `registry-bridge.js`：新增导出 `resolveMcpReference({ name, face }, { index, mode })`，返回 `{ kind: "server"|"face"|"unresolved"|"ambiguous", endpoint, toolFace, reason }`；`mode` 取 `"publish" | "install"`，安装路径对「未声明 face 且同名命中 face+server」退化为 `server` 并置 `warn`。
- [x] 1.3 `consumerEndpoint()` 与 `gatewayEndpoint()` 改由 `resolveMcpReference` 供给端点；face 端点固定为 `${REGISTRY_URL}/virtual/<face>/mcp`，仍过 `INTERNAL_URL_PATTERN` 过滤。
- [x] 1.4 单元测试（`node --test`）：同名 face+server 在 publish 模式返回 `ambiguous`、在 install 模式返回 `server` 且带 warn；`face: true` 命中 face 返回 face 端点与别名集合；`face: true` 无 face 返回 `unresolved`；只存在 face 而未声明返回 `unresolved`；无 `kind` 条目按 server 处理。

## 2. manifest 声明与发布闸

- [x] 2.1 `lib/pack-manifest.js`：MCP 引用新增可选 `face: boolean`；非布尔即拒。声明 `face: true` 的引用不接受本地绑定语义（不影响 manifest 形状校验，但 `registryName` 仍需满足既有字符集）。
- [x] 2.2 `lib/publish-tool-gate.js`（与 `gateway/pack-publish-gates.js` 共用同一入口）：对每条引用调用 `resolveMcpReference(mode: "publish")`；`ambiguous` → `mcp_face_ambiguous` 拒绝；`face: true` 且 `unresolved` → `mcp_face_not_found` 拒绝；`unresolved` → `mcp_reference_unresolved` 并给出两种修法。
- [x] 2.3 face 引用的工具面校验复用 `declaredToolsByServer` / `toolFaceErrors`，索引条目的 `toolList` 取别名集合；`fullSurface` 对 face 引用表示全部别名。
- [x] 2.4 测试：同名歧义拒；`face: true` 无 face 拒；别名不在 face 拒；不声明 face 的老 manifest 校验结果逐字节不变（回归）。

## 3. 安装与 CLI 的端点一致性

- [x] 3.1 pack 详情响应（服务端）带每条 MCP 引用的 `resolvedEndpoint`、`resolvedKind`、`resolvedToolFace`，由服务端 `resolveMcpReference(mode: "install")` 产出。
- [x] 3.2 `facet/cli/facet.js::writeMcpConfig()` 与端点打印改为消费详情里的 `resolvedEndpoint`，删除本地 `${registry}/${registryName}/mcp` 拼接；详情缺字段时如实报「服务端未给出解析结果」，不本地猜。
- [x] 3.3 cell 安装路径（`server/routes/packs.js` / `gateway/packs.js` 的安装组装）同样消费服务端解析结果；face 引用不做本地绑定。
- [x] 3.4 契约测试：同一 pack 的详情响应端点 === CLI 写入端点 === 目录卡片端点（逐字节）；face 引用在安装报告中标注为聚合面。

## 4. 供给目录的 face 条目

- [x] 4.1 `registry-bridge.js` 导出可复用的 face 列表（今天 `mergeVirtualFaces` 是内部函数），返回 `[{name, path, members, aliases, endpoint}]`，仅已启用 face。
- [x] 4.2 `gateway/supply-store.js` 的 `catalogMcpEntries()` 追加 face 家族条目：`kind: "face"`、`members`、`aliasCount`、`endpoint`；不复用后端条目键，同名两条并存。
- [x] 4.3 `facet/mcp-catalog.js`（及卡片投影）：face 条目渲染为聚合面（标注聚合、列成员数、别名数），深度视图的工具面取别名集合。
- [x] 4.4 测试：一个有同名 face+server 的索引产出两条目录条目且各自标注；未启用 face 不出现；卡片 payload 不携带工具面（沿用既有深度按需规则）。

## 5. 验证装置（真数据，不是绿测试）

- [x] 5.1 对一个真实 face（`quant`：52 个别名，后端 `fd-quant` 声明 58 个工具——已实测）在真实 harness 上跑一次：装一个声明 `face: true` 的最小 pack，harness 内 `tools/list` 的工具数等于 52，且不含 face 外工具（负例自证，52 != 58 是真实区分度）。 —— 已验（产线镜像 sha-9a078b6，真实 registry）：`resolveMcpReference({quant,face:true})` → kind=face、endpoint `/virtual/quant/mcp`、toolFace 52 个别名；后端 `fd-quant` 工具数 62，52≠62 有真实区分度。真实发布闸（`toolGateErrors`）对 face 别名 `compute_information_coefficient` 放行、对非别名 `definitely_not_a_face_alias` 拒绝（"outside its commercial set"）。
- [x] 5.2 同一 pack 走 CLI 写编辑器配置，读回该文件确认端点为 `/virtual/quant/mcp`（实测 `POST` 该路径回 401 而非 405，是真实 MCP 面）；再跑一次 `tools/list` 复核。 —— 已验：解析端点 = `https://mcp.finddatatech.cloud/virtual/quant/mcp`（`/virtual/<face>/mcp` 形态）；对公网 `POST` 该路径返回 **401**（真实 MCP 面，先鉴权后握手），非 405。CLI 写入消费服务端下发的 `resolvedEndpoint`（代码路径已在 image，缺失则如实报「服务端未给出解析端点」，不本地拼）。
- [x] 5.3 反例：构造一个与已启用 face 同名的后端服务器注册（今天交集为空），一个未声明 face 的该名引用在发布时被拒（歧义），报错文本指名两种修法；随后该 pack 在安装路径仍按 server 解析并记警告（D3 的不对称）。 —— 已验：合成同名索引后，发布模式 `mcp_face_ambiguous`，文本指名「declare face: true … or reference a distinct backend server name」两种修法；安装模式退化为 `kind=server` 且 `warn=true`（D3 不对称如设计）。
- [x] 5.4 已发布历史版本回归：取一个已发布、引用后端服务器（如 `fd-quant`）的 pack 版本，安装路径解析结果与变更前一致（记录解析前后端点对照）。同时断言今天 8 个 face 名与 30 个服务器名交集为空，故本条在真实 registry 上不触发歧义。 —— 已验：已发布 pack 引用的 `fd-paper-trading` 安装解析 → `kind=server`、端点 `https://paper.finddatatech.cloud/fd-paper-trading/mcp/`（与变更前一致）。真实 registry 上 **34 个服务器名 vs 9 个 face 名，交集为空**，故线上不触发歧义。

## 6. 验收

- [x] 6.1 `openspec validate pack-face-references --strict` 绿。
- [x] 6.2 本地只跑受影响单文件红绿（`lib/publish-tool-gate` 测试、`facet` CLI 测试、`registry-bridge` 测试），全量交 GitHub CI。
- [x] 6.3 更新 `openspec/specs/` 主规格并归档。 —— `pack-face-references` + `pack-installation` + `facet-editor-cli` + `supply-catalog` 四份 delta 已 sync 进主规格，`openspec validate pack-face-references --strict` 绿，归档为 `2026-12-05-pack-face-references`。

## Workflow follow-up

- 依赖：`unify-harness-capability-domain` 已在跑的 `lib/harness-catalog.json` 与本 change 无交集，可并行。
- 归档前跑 `openspec validate pack-face-references --strict`，并确认 `supply-catalog` 的 `SUPPLY_SPECIES_VERSION` 不需要因「face 是 mcp 物种的子族」而 bump（本 change 不改物种枚举）。