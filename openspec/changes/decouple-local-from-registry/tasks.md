# Tasks

> 实施记录与证据见 `notes/2026-12-11-local-catalog-wave.md`。勾选只认本机真跑过的证据；
> 环境门条目**故意不勾**，解除条件写在该条上。

## 1. 本地目录投影

- [x] 1.1 `facet/mcp-catalog-local.js`：纯投影——已装 pack 的 `mcpServers` 声明聚合 + 本地快照（`market-catalog.json` 先接，catalog.json 落地后切换）并入；同 id 时 pack 声明优先；条目带来源标注（installed/snapshot） — **verify**: 单测三态（仅 pack / 仅快照 / 两源同 id 冲突取 pack）
  - 验证：`node --test facet/mcp-catalog-local.test.mjs` → 1.1 组 6 条全绿。落点 `facet/mcp-catalog-local.js:130`
    （`projectPackDeclarations`）、`:168`（`projectSnapshotDoc`）、`:206`（`projectLocalCatalog`：installed 先行，
    同名快照条目进 `sources.snapshot.shadowedByInstalled`，不是静默丢弃）。
    来源标注走 `origin`（`local-installed` / `local-snapshot`，`:57-58`）——**没有新增键**，理由见 1.2。
    另覆盖：操作者层 `mcp.json`（url⇒`deployment:"remote"`、command⇒`"local"`、没有⇒不编造地址）、
    非声明形状跳过、空态 `entries:[]` + 两源 `absent`。
- [x] 1.2 两源同形：本地与远程条目统一投影为 catalog 物种形状（字段子集一致） — **verify**: 同形单测（字段集相等，值可不同）
  - 验证：1.2 组 3 条全绿。点位 `facet/mcp-catalog-local.js:34`（`MCP_SPECIES_FIELDS`，18 键，逐键抄自
    `registry-bridge.js:270-325` 的 `mapServer()` 产物）+ `:66`（`speciesEntry` 是**唯一**出口）。
    单测同时钉住：本地/快照/远程三条的 `Object.keys().sort()` 三者相等（值不同）；
    本地条目**不带** `visibility` 键（否则 `mcp-catalog.js` 的 `visibleTo()` fail-closed 闸会判它不可见）。

## 2. 数据源切换

- [x] 2.1 `facet/index.js` 的 initSupplyCatalog：`REGISTRY_URL` 未设 → 本地源；已设 → 本地源 + 远程并入；远程失败 catch 降级并标 unavailable — **verify**: 三态夹具各一（无配置/有配置可达/有配置不可达）
  - 验证：2.1 组 6 条全绿（`node --test facet/mcp-catalog-local.test.mjs`）。三态在组合源上判：
    无配置 ⇒ `registry.state="skipped"` 且**不调用**远程读取器（单测里用计数器钉死）；
    有配置可达 ⇒ 远程条目 `assert.deepEqual(wire, REMOTE_FIXTURE)` 逐字段不变、本地独有条目追加；
    有配置不可达 ⇒ `registry.state="unavailable"` + 原因，本地条目照常。
  - 装配落点 `facet/index.js:497`（`createLocalMcpCatalogSource`）、`:527`（默认路径注入 `entriesFn`）、
    `:533`（新增来源读面 `GET /api/mcp-catalog-sources`——「空态诚实」与「远程标 unavailable」的可判落点）。
    结构判据（本机起不来 express，所以只判装配）：单测读 `facet/index.js` 源码，钉住上面三处 + `registryUrl: REGISTRY_BRIDGE_URL`。
  - 事实校正：`initSupplyCatalog` 唯一远程缝是 `registry.agentEntries`（`facet/supply-catalog.js:1279`），
    而它在未配置 REGISTRY_URL 时**本来就不发请求**（`registry-bridge.js:984-987` 直接 return，快照恒空）。
    所以「本地默认」的可执行改动落在 MCP 目录面（`initFacetMcpCatalog` 的 `entriesFn`）+ 来源读面；
    agent 那条腿改成从桥读并在报告里标 `skipped/ok/unavailable`（`facet/index.js:533-548`），行为不变、可读性变硬。
- [ ] 2.2 线上行为回归：有 REGISTRY_URL 时条目与变更前逐字段一致 — **verify**: dump 对比（白名单差异列尽）
  - **BLOCKED(needs-environment)**。需要一条真 registry 的 dump（线上或可复现的 registry 夹具），
    本机 `node_modules` 为空、且没有 REGISTRY_URL 指向可达实例。**解除条件**：在配置了 REGISTRY_URL 的
    部署上跑 `GET /api/mcp-catalog` 前后对拍（白名单差异：`shadowed` 里列出的同名条目走远程版本，已在
    `composeCatalogSources` 里写成显式语义且单测覆盖）。
    本机可判的替代证据：单测里「有配置可达」那条对远程条目做 `assert.deepEqual(..., REMOTE_FIXTURE)`。

## 3. 零依赖探针

- [x] 3.1 `scripts/probe-local-zero-dependency.mjs`：`--dns-block`（`*.finddatatech.cloud` 黑洞）与 `--offline` 两模式；起本地 facet → 断言目录面非空 → 走「列 pack → 装夹具 → 聚合可见 → 出口调用 → 看板读数」全链 → 断言零对外请求；四态退出码 — **verify**: 正常配置 exit 0 且输出条目数；人为设 REGISTRY_URL 指我们域名后 exit 1 并列出泄漏请求；环境起不来 exit 2
  - 验证（四条真跑，原样见 notes 第三节）：
    - `node scripts/probe-local-zero-dependency.mjs --dns-block` → **exit 0**，`目录条目数: 32`、`外部请求记录: 0 条`；
    - `--offline` → **exit 0**，同一条链；
    - `REGISTRY_URL=https://registry.finddatatech.cloud … --dns-block` → **exit 1**，泄漏清单 3 条
      （`/api/servers`、`/api/skills`、`/api/agents` 的实际 URL），同时目录仍有 32 条（远程降级不拖垮）；
    - `… --boot`（本机无 express）→ **exit 2**，`FAIL boot ERR_MODULE_NOT_FOUND Cannot find package 'express'`。
  - 网络拦截是**真拦截**：`installNetworkGuard`（`scripts/probe-local-zero-dependency.mjs:64`）同时打桩
    `globalThis.fetch`、`dns.lookup`、`dns.promises.lookup`、`net.Socket.prototype.connect`，命中即记账并失败；
    命中记录就是泄漏清单。
  - 「装夹具」走真清单校验（`validatePackManifest`）；「出口调用」真 spawn 一个本地 stdio MCP
    （`initialize → tools/list → tools/call`，拿回 `echo:offline`）；「看板读数」调**真的**
    `registerFacetMcpRoutes` 处理器（假 app/req/res，不假投影）。
  - 链上不依赖 express：HTTP 服务面只在 `--boot` 里起（本机 exit 2，如实）。
- [x] 3.2 探针与蓝图判据对拍：输出里逐条标注对应蓝图 ac-lzd-1 / ac-lzd-2 — **verify**: 探针输出含判据 id 映射
  - 验证：文本输出两行 `[ac-lzd-1] PASS|FAIL|UNJUDGEABLE|NOT-EXERCISED` / `[ac-lzd-2] …`；`--json` 输出
    `blueprint.{ac-lzd-1,ac-lzd-2}.{exercised,pass,judge}`。单测钉住「另一模式必须 `exercised:false`」
    （不许拿一条模式的绿冒充两条判据）。

## 4. 收口

- [ ] 4.1 真跑一次 `--dns-block` 探针，证据（输出行 + 目录条目数）落 notes — **verify**: notes 可复跑
  - **BLOCKED(needs-environment)**：按本轮指令 4.1 属环境门（要求真机轮在**有 express 的干净机器**上跑
    `--boot` + 真 DNS 黑洞），本机只能跑数据面/路由面（已在 3.1 落证据）。
    **解除条件**：一台 `npm ci` 完的干净机器（或 CI）上 `--dns-block --boot` 跑一次，输出行贴进 notes。
    本机**没有**把这一条写成「已验证」——`--boot` 在本机如实 exit 2。
- [ ] 4.2 `openspec validate decouple-local-from-registry --strict` + 归档 — **verify**: 退出码 0
  - validate 已真跑：`openspec validate decouple-local-from-registry --strict` → `Change 'decouple-local-from-registry' is valid`，`rc=0`。
  - **归档未做**（所以不勾）：归档属合并波次（主理人），在特性分支上先归档会让本分支 diff 与 main 的
    specs 快照错位。**解除条件**：合入 main 后由主理人 `openspec archive`（归档前先
    `cp -R openspec/specs /tmp/openspec-backup-$(date +%Y%m%d-%H%M%S)/`）。

## Workflow follow-up

- `facet-plugin-host` 已在本分支落地（插件宿主 + 首个插件），本地目录源后续可迁为 `mcp-local` 插件
  （`provides.surfaces`）；本 change 先直接落地，不阻塞。
  迁过去的判据：`facet/mcp-catalog-local.js` 的纯投影函数不需要改，只把 `createLocalMcpCatalogSource`
  的实例化搬进插件 entry，核心改回 `entriesFn` 缺省（那一步要动 `facet/mcp-catalog.js`，不在本波次白名单）。
- 探针登记进 chain-probes.json：本波次**未做**（`scripts/chain-probes.json` 不在白名单）。按既有四态契约，
  登记形态是 `{id, command, expectExit, blueprint:["ac-lzd-1"]}`——留给下一波。
