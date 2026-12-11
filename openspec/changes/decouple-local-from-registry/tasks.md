# Tasks

## 1. 本地目录投影

- [ ] 1.1 `facet/mcp-catalog-local.js`：纯投影——已装 pack 的 `mcpServers` 声明聚合 + 本地快照（`market-catalog.json` 先接，catalog.json 落地后切换）并入；同 id 时 pack 声明优先；条目带来源标注（installed/snapshot） — **verify**: 单测三态（仅 pack / 仅快照 / 两源同 id 冲突取 pack）
- [ ] 1.2 两源同形：本地与远程条目统一投影为 catalog 物种形状（字段子集一致） — **verify**: 同形单测（字段集相等，值可不同）

## 2. 数据源切换

- [ ] 2.1 `facet/index.js` 的 initSupplyCatalog：`REGISTRY_URL` 未设 → 本地源；已设 → 本地源 + 远程并入；远程失败 catch 降级并标 unavailable — **verify**: 三态夹具各一（无配置/有配置可达/有配置不可达）
- [ ] 2.2 线上行为回归：有 REGISTRY_URL 时条目与变更前逐字段一致 — **verify**: dump 对比（白名单差异列尽）

## 3. 零依赖探针

- [ ] 3.1 `scripts/probe-local-zero-dependency.mjs`：`--dns-block`（`*.finddatatech.cloud` 黑洞）与 `--offline` 两模式；起本地 facet → 断言目录面非空 → 走「列 pack → 装夹具 → 聚合可见 → 出口调用 → 看板读数」全链 → 断言零对外请求；四态退出码 — **verify**: 正常配置 exit 0 且输出条目数；人为设 REGISTRY_URL 指我们域名后 exit 1 并列出泄漏请求；环境起不来 exit 2
- [ ] 3.2 探针与蓝图判据对拍：输出里逐条标注对应蓝图 ac-lzd-1 / ac-lzd-2 — **verify**: 探针输出含判据 id 映射

## 4. 收口

- [ ] 4.1 真跑一次 `--dns-block` 探针，证据（输出行 + 目录条目数）落 notes — **verify**: notes 可复跑
- [ ] 4.2 `openspec validate decouple-local-from-registry --strict` + 归档 — **verify**: 退出码 0

## Workflow follow-up

- `facet-plugin-host` 落地后，本地目录源可迁为 `mcp-local` 插件（本 change 先直接落地，不阻塞）。
- 探针登记进 chain-probes.json（若本 change 后已 electrified，按既有四态契约登记）。
