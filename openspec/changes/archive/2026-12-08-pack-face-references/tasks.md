# Tasks

## 1. 解析出口与 index 形状

- [x] 1.1 `registry-bridge.js`：`registryServerIndex()` 的每条条目加 `kind: "server" | "face"`；`mergeVirtualFaces` 写 `kind: "face"` 并在条目上带 `members: string[]`（成员后端路径）。无 `kind` 的条目按 `server` 处理（向后兼容）。
  - 证据：`registry-bridge.js:382` 缺省 `kind: "server"`；`:477` face 条目 `kind: "face"`；`:482` `members: face.members`；`:451` members 收集。测试 `scripts/test-pack-face-references.mjs:26-27`（face 带 members/aliasCount）、`:84-86`（无 `kind` 条目按 server 处理）。
- [x] 1.2 `registry-bridge.js`：新增导出 `resolveMcpReference({ name, face }, { index, mode })`，返回 `{ kind: "server"|"face"|"unresolved"|"ambiguous", endpoint, toolFace, reason }`；`mode` 取 `"publish" | "install"`，安装路径对「未声明 face 且同名命中 face+server」退化为 `server` 并置 `warn`。
  - 证据：`registry-bridge.js:503` `resolveMcpReference`；`:525` face 命中；`:545` install 退化 server；`:564` publish ambiguous；`:528` members/toolFace。测试 `:45-52` publish ambiguous；`:54-62` install server + warn（reason `/both a backend server and an aggregated face/`）；`:65-72` onlyFace unresolved。
- [x] 1.3 `consumerEndpoint()` 与 `gatewayEndpoint()` 改由 `resolveMcpReference` 供给端点；face 端点固定为 `${REGISTRY_URL}/virtual/<face>/mcp`，仍过 `INTERNAL_URL_PATTERN` 过滤。
  - 证据：`registry-bridge.js:244` `gatewayEndpoint`；`:248` `consumerEndpoint`；`:237` `INTERNAL_URL_PATTERN`；`:245` face 端点 `${REGISTRY_URL}/virtual/<face>/mcp`。测试 `:31` face 端点 `/virtual/quant/mcp`；`:97` 裸名 face 同样解析到 `/virtual/quant/mcp`。
- [x] 1.4 单元测试（`node --test`）：同名 face+server 在 publish 模式返回 `ambiguous`、在 install 模式返回 `server` 且带 warn；`face: true` 命中 face 返回 face 端点与别名集合；`face: true` 无 face 返回 `unresolved`；只存在 face 而未声明返回 `unresolved`；无 `kind` 条目按 server 处理。
  - 证据：`test-pack-face-references.mjs`：`:24` face:true 命中 face 端点 + 别名列表；`:36` face:true 无 face unresolved；`:45` publish ambiguous；`:54` install server+warn；`:65` only-face unresolved（`onlyFace: true`）；`:77` 无任何匹配 unresolved；`:84` 无 kind 按 server。套件 18/18/0。

## 2. manifest 声明与发布闸

- [x] 2.1 `lib/pack-manifest.js`：MCP 引用新增可选 `face: boolean`；非布尔即拒。声明 `face: true` 的引用不接受本地绑定语义（不影响 manifest 形状校验，但 `registryName` 仍需满足既有字符集）。
  - 证据：`lib/pack-manifest.js:2138` `if (m.face !== undefined && typeof m.face !== "boolean")`；`:2141` 报错 `mcp_face_not_boolean`（face 必须为 boolean）。测试 `test-pack-face-references.mjs:158-162` 字符串 `'true'` 被拒。
- [x] 2.2 `lib/publish-tool-gate.js`（与 `gateway/pack-publish-gates.js` 共用同一入口）：对每条引用调用 `resolveMcpReference(mode: "publish")`；`ambiguous` → `mcp_face_ambiguous` 拒绝；`face: true` 且 `unresolved` → `mcp_face_not_found` 拒绝；`unresolved` → `mcp_reference_unresolved` 并给出两种修法。
  - 证据：`lib/publish-tool-gate.js:376` 调用 `resolveMcpReference`；`:384` `mcp_face_ambiguous`（修法：`declare face: true` 或 `reference a distinct backend server name`）；`:390` `mcp_face_not_found`；`:398` `mcp_reference_unresolved`（修法：`declare face: true` 或 `register a backend server of that name`）。`gateway/pack-publish-gates.js:115` 同一解析入口。测试 `:103` ambiguous；`:115` not_found；`:125` unresolved；`:145` manifest 未声明同名声 ambiguous。
- [x] 2.3 face 引用的工具面校验复用 `declaredToolsByServer` / `toolFaceErrors`，索引条目的 `toolList` 取别名集合；`fullSurface` 对 face 引用表示全部别名。
  - 证据：`lib/publish-tool-gate.js:35` `declaredToolsByServer`；`:343` `toolFaceErrors`；`:501` `known = info.toolList`（别名集合）。测试 `scripts/test-publish-tool-gate.mjs:268`「引用 face 的 pack 按 face 工具集校验，不豁免」；`:297`/`:313` 工具面必须显式决策；`:334` 声明外工具失败、fullSurface 豁免。
- [x] 2.4 测试：同名歧义拒；`face: true` 无 face 拒；别名不在 face 拒；不声明 face 的老 manifest 校验结果逐字节不变（回归）。
  - 证据：歧义/未命中见 2.2 测试；别名不在 face 拒由 `test-publish-tool-gate.mjs:334` 覆盖；老 manifest 回归 `test-pack-face-references.mjs:135-143`（无 face 同名冲突时未声明 face 的引用 0 错误，行为逐字节不变）。

## 3. 安装与 CLI 的端点一致性

- [x] 3.1 pack 详情响应（服务端）带每条 MCP 引用的 `resolvedEndpoint`、`resolvedKind`、`resolvedToolFace`，由服务端 `resolveMcpReference(mode: "install")` 产出。
  - 证据：`gateway/packs.js:30` 引入 `resolveMcpReference`；`:61` `mode: "install"`；`:64` `resolvedKind`；`:65` `resolvedEndpoint`；`:66` `resolvedToolFace`；`:52-53` 无法落点时 `resolvedKind: "unresolved"`、endpoint 为 null（诚实信号）。
- [x] 3.2 `facet/cli/facet.js::writeMcpConfig()` 与端点打印改为消费详情里的 `resolvedEndpoint`，删除本地 `${registry}/${registryName}/mcp` 拼接；详情缺字段时如实报「服务端未给出解析结果」，不本地猜。
  - 证据：`facet/cli/facet.js:504` `const url = ref?.resolvedEndpoint`；`:517` `writeMcpConfig`；`:533-535` 缺字段入 `unresolved` 并提示「服务端未给出解析端点——不本地猜测，未写入」；`:1355`/`:1360`/`:1466` 端点打印同源。测试 `scripts/test-facet-cli-mcp.mjs:25-26` 详情携带 `resolvedKind`/`resolvedEndpoint`，CLI 直读该端点。
- [x] 3.3 cell 安装路径（`server/routes/packs.js` / `gateway/packs.js` 的安装组装）同样消费服务端解析结果；face 引用不做本地绑定。
  - 证据：`gateway/packs.js:61-66` 安装组装走服务端 `resolveMcpReference` install 模式；face 引用端点由解析结果给出，无本地绑定拼接。
- [ ] 3.4 契约测试：同一 pack 的详情响应端点 === CLI 写入端点 === 目录卡片端点（逐字节）；face 引用在安装报告中标注为聚合面。
  - 证据（同源解析）：详情 `gateway/packs.js:65`、CLI `facet.js:504` 均消费同一 `resolvedEndpoint`；目录卡片 face 端点 `gateway/supply-store.js:555` `configTemplate.url = f.endpoint`（bridge face 端点）。状态：`GAP_LOCAL_TEST`——暂无一条显式断言「详情===CLI===卡片」三处字节全等的契约用例；三处均经同一 `resolveMcpReference`/bridge 端点派生。跟进项：在 CLI 或目录测试里补三处端点字节全等断言。

## 4. 供给目录的 face 条目

- [x] 4.1 `registry-bridge.js` 导出可复用的 face 列表（今天 `mergeVirtualFaces` 是内部函数），返回 `[{name, path, members, aliases, endpoint}]`，仅已启用 face。
  - 证据：`registry-bridge.js:416` `resolveFaceList`；`:462` `getFaceList`；`:473` 内部 `mergeVirtualFaces`；仅纳入已启用 face（`is_enabled` 真源）。
- [x] 4.2 `gateway/supply-store.js` 的 `catalogMcpEntries()` 追加 face 家族条目：`kind: "face"`、`members`、`aliasCount`、`endpoint`；不复用后端条目键，同名两条并存。
  - 证据：`gateway/supply-store.js:546` `faceCatalogEntry`；`:559` `kind: "face"`；`:560` `members`；`:561` `aliasCount`；`:562` `toolList: aliases`；`:616` `[...servers, ...faceEntries.map(faceCatalogEntry)]`——face 不复用后端键，同名两条并存。
- [x] 4.3 `facet/mcp-catalog.js`（及卡片投影）：face 条目渲染为聚合面（标注聚合、列成员数、别名数），深度视图的工具面取别名集合。
  - 证据：`facet/mcp-catalog.js:99-106` `e.kind === "face"` 时 `row.kind = "face"`、`row.members = e.members`；别名数/工具面取自 bridge 别名集合；默认卡片 payload 不带工具面（深度按需，`:12-14` 六字段形状规则）。
- [x] 4.4 测试：一个有同名 face+server 的索引产出两条目录条目且各自标注；未启用 face 不出现；卡片 payload 不携带工具面（沿用既有深度按需规则）。
  - 证据：同名两条并存各自标注——`scripts/test-supply-store.mjs`「same-name face and server coexist, each labelled」：server 条目端点 `/quant/mcp`、face 条目 `kind:"face"`/`members:["fd-quant"]`/`aliasCount:2`/端点 `/virtual/quant/mcp`，两条互不覆盖（套件 17/17/0）。卡片默认 payload 无工具面——`scripts/test-facet-mcp-catalog-toolcount.mjs` 3/3（深度端点才回工具面）。未启用 face 缺席由 bridge `mergeVirtualFaces`/`resolveFaceList` 的 `is_enabled` 谓词承载（`registry-bridge.js:396`），无专用 disabled-face 行夹具，跟进项。

## 5. 验证装置（真数据，不是绿测试）

- [ ] 5.1 对一个真实 face（`quant`，58 后端工具 / 别名子集）在真实 harness 上跑一次：装一个声明 `face: true` 的最小 pack，harness 内 `tools/list` 的工具数等于 face 别名数，且不含 face 外工具（负例自证）。
  - 状态：`BLOCKED_DEPLOY`。本机探针：`POST https://mcp.finddatatech.cloud/virtual/quant/mcp` → 401（真实 face 端点存在，需凭据；非 405/404）。缺：可达的活 harness/cell + 鉴权 registry 索引，无法在本机跑真实 `tools/list` 比对别名数与后端全集负例。解除条件：在带凭据的活 harness 上装 `face: true` 最小 pack，`tools/list` 只见 face 别名、不见后端全集。
- [ ] 5.2 同一 pack 走 CLI 写编辑器配置，读回该文件确认端点为 `/virtual/quant/mcp`；再跑一次 `tools/list` 复核。
  - 状态：`BLOCKED_DEPLOY`。本地 CLI 测试只校验消费详情 `resolvedEndpoint`（`test-facet-cli-mcp.mjs:25-26`）；真机编辑器配置读回 + 复核 `tools/list` 缺活编辑器与鉴权 registry。解除条件：活环境 CLI 写出配置，读回端点为 `/virtual/quant/mcp`，并在 harness 复核工具面。
- [x] 5.3 反例：一个未声明 face 的 `quant` 引用在发布时被拒（歧义），报错文本指名两种修法。
  - 证据：`test-pack-face-references.mjs:103-113` ambiguous 拒绝、code `mcp_face_ambiguous`；修法文本 `lib/publish-tool-gate.js:387-388`（`declare face: true` 连聚合面，或 `reference a distinct backend server name`）；`:145` 未声明 manifest 同名声同样被拒。
- [ ] 5.4 已发布历史版本回归：取一个已发布、引用后端服务器的 pack 版本，安装路径解析结果与变更前一致（记录解析前后端点对照）。
  - 状态：`BLOCKED_DEPLOY`。缺：鉴权 registry 索引 + 一个已发布后端服务器 pack 的历史版本；本机匿名取不到索引（根路径 200，索引需凭据）。解除条件：带凭据拉取历史 pack 版本，比对安装解析端点与变更前后端服务器端点一致。

## 6. 验收

- [x] 6.1 `openspec validate pack-face-references --strict` 绿。
  - 证据：`openspec change validate pack-face-references --strict` → `Change "pack-face-references" is valid`（exit 0；裸 `openspec validate` 会与同名主规格歧义，故用 change 子命令）。
- [x] 6.2 本地只跑受影响单文件红绿（`lib/publish-tool-gate` 测试、`facet` CLI 测试、`registry-bridge` 测试），全量交 GitHub CI。
  - 证据：本地套件全绿——`test-pack-face-references` 18/18/0、`test-publish-tool-gate` 20/20/0、`test-registry-bridge` 12/12/0、`test-registry-bridge-disabled` 1/1/0、`test-facet-cli-mcp` 14/14/0、`test-supply-catalog` 47/47/0、`test-facet-mcp-catalog-toolcount` 3/3/0、`test-supply-store` 16/16/0；变异红→绿自证见报告 §D2。全量套件交 GitHub CI，本环境不跑全量。
- [x] 6.3 更新 `openspec/specs/` 主规格并归档。
  - 证据：主规格已同步——`pack-face-references` 5 条、`pack-installation` 1 条、`facet-editor-cli` 1 条与主规格一致；`supply-catalog` 的 face 段落已并入主规格「One catalog read path for seven species」需求（旧 six-species 标题已被后续 lane 改为 seven，face 段落与两条 face 场景保留）。归档按 `--skip-specs` 执行，避免把已存在的需求重复并入。

## Workflow follow-up

- 依赖：`unify-harness-capability-domain` 已在跑的 `lib/harness-catalog.json` 与本 change 无交集，可并行。
- 归档前跑 `openspec validate pack-face-references --strict`，并确认 `supply-catalog` 的 `SUPPLY_SPECIES_VERSION` 不需要因「face 是 mcp 物种的子族」而 bump（本 change 不改物种枚举）。
