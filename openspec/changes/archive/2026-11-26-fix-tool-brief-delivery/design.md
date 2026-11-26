# Design

## Context

`tool-description-enrichment` 的契约假设「注释在目录里」等价于「注释能到模型面」。这个假设在
两种部署形态下都不成立，而两种形态都不是异常：

- **facet 通道**是生产主路径（`FACET_CATALOG_URL` 已配）。它读的是 facet 的投影，投影只带
  facet 自己合并进来的东西。
- **离线模式**（无任何目录源）是默认值 —— 新装、本地起服务、CI 都走它，读的是随包的
  `market-catalog.json` 快照。

仓库注释源（`market-annotations.json`）是**第三个物种**，它的加载与合并此前只写在 legacy 的
`doRefresh`/`mapServer` 里 —— 即「已经弃用、只作回退」的那条通道。

同时，overlay 的消费端 `platform-tool-description.js` 以 `mcp__<serverName>__<leaf>` 取条目，
`serverName` 来自 patch 的 `serverName` 字段，也就是 `mcp.json`/DB 的**拼装名**。目录侧的
`name` 是 registry 条目名。两者在大多数商业服务上相同（`fd-quant`、`law-bench`），在带
线前缀的服务上不同（`facet-market` vs `facet-market-mcp`）。

## Goals / Non-Goals

**Goals:**

- 注释在 facet、legacy、离线三条通道上都被加载并合并（一处实现，不留第二份真源）。
- overlay 以本次拼装实际会注册的名字寻址，且映射可证明、可审计、不产生死条目。
- 首次拼装的 overlay 不是空的（启动顺序修正）。
- 随包派生件与真源对账，不再静默落后。

**Non-Goals:**

- 不做多语言（用户最初的问题）。`canonical.brief` 目前 599/644 英文、45 中文。语言层是独立
  的一步，且前提是这三层先通 —— 否则只是「0 条 brief 的另一种语言」。bridge 每次注册都
  `readFileSync`，切语言只需重写那个 JSON，不重启、不打断对话。
- 不给平台自带的 20 个内置 MCP（`fleet`/`library`/`cron`/`delegation`/`input-request`…）
  补注释。它们才是 cell 里**天天在用**的服务，但 supply-annotations 是「市场供给」目录，
  两者物种不同。这是内容创作，单独一条 change。
- 不改工具名、参数 schema、闭包闸输入、`publicFacing` 跳过增强的防线。
- 不解决别名表之外的命名漂移。表里没有的组合表现与今天一致（不增强），不会错配。

## Decisions

### D1：注释源在 `initRegistryBridge` 加载，不在 `doRefresh`

三条通道都经过 `initRegistryBridge`。放在这里，「有没有加载」与「走哪条通道」解耦。
`doRefresh` 的重载保留（mtime 缓存），所以 legacy 通道的行为逐字节不变。

**放弃的方案**：在每个消费点各自加载（`extension-store` / `facet/mcp-catalog`）。那会造出三份
加载时机，而它们本来就已经漂移过一次（facet 模块作用域，platform 只在 doRefresh）。

### D2：合并在 `mergedMarketCatalog`，用 `mergeAnnotations` 而非手写

`mergeAnnotations({registry, catalog})` 是既有的一处实现，优先级已定：registry 元数据胜出、
缺失字段由策展条目回填。在 `mergedMarketCatalog` 出口处对每个非桥接条目调用它，等价于
`mapServer` 的合并语义，于是三条通道从同一处取得同一结果。

**风险**：桥接条目已经合过一次（`mapServer` 里）。重复合并是幂等的（同源同优先级），所以
不做种类判断也不会出错 —— 但注释里写清了「非桥接物种」的意图。

### D3：别名表用「工具名身份」证明，且只对已拼装的名字生效

别名对的判据是：注释记录的工具名集合 == 该服务的真实工具名集合。可执行证据（2026-11-24）：

| 本地名 | 目录名 | 证明 |
|---|---|---|
| `facet-market` | `facet-market-mcp` | 7/7，对齐 live `/api/mcp-catalog/:name` |
| `facet-ops` | `facet-ops-mcp` | 6/6，同上 |
| `paper-trading` | `fd-paper-trading` | 19/19，对源仓 `@mcp.tool` |
| `wire-ops` | `wire-ops-mcp` | 25/25 |
| `lex-ops` | `lex-ops-mcp` | 13/13 |
| `wanxing-ops` | `wanxing-ops-mcp` | 9/9 |

**为何不用 URL 或 credentialRef 推断**：拼装用 mesh 地址（`cheap6.mesh.finddata.cn:31893`），
目录登的是网关地址（`mcp.finddatatech.cloud/...`）—— 地址不正交。credentialRef 也不是 1:1：
`wire-customer` → wire-ops-mcp，`lex` → lex-ops-mcp，`facet-market` → facet-market-mcp。
按其中任何一个推断都会在其他行线上错配。

**为何 reuse 而非替换**：`out` 从 `tools` 的副本开始，别名只**添加**键。若某 cell 同时拼装了
`facet-market` 与 `facet-market-mcp`（生产确实有这种 cell），两者都拿到自己的条目。
`composedServers[local]` 为假时不生成 —— 不给没跑的服务留死条目。

### D4：`initRegistryBridge` 前移

首次 `writeMcpPatch`（内部写 overlay）原在它之前，而 bridge 初始化在 boot 末尾。后果：首次
拼装的 overlay 必然空，且没有任何后续动作重跑它（`market_changed` 只刷新前端目录）。

`initRegistryBridge` 是同步的、不读 DB、可重复调用（会清 timer 重建），所以前移到
`migrate.runLegacyMigrations()` 之前是安全的。实测：改动后离线模式下
`getCanonicalBriefs()` 从 6 条（启动器底座）变为 220 条。

### D5：派生件按导出器的逐字节格式重生成，并加对账闸

随包的 `market-annotations.json` 是 `supply-annotations/export.py` 的产物。它曾静默落后
60 条注释 / 3 个服务器。重生成时必须用 `indent=1, sort_keys=True, ensure_ascii=False`
—— 用别的缩进会把 diff 从 2.4k 行放大到 52k 行（我第一版就是这样）。

闸（`scripts/test-market-annotations.mjs`）在真源位于仓库旁边时逐条比对；真源不在
（CI / 打包安装）时静默跳过。

**白名单**：`fd-zhesi-reference` 的 es/fr/canonical 文本超出 200/160/300 字符上限，
**两边校验器都拒**（`supply-annotations/validate.py` 对它 exit 2），所以它从未到达任何
消费者。白名单是显式的 `REJECTED_UPSTREAM` 集合，不是静默忽略 —— 修好源头再删那一行。

## Risks / Trade-offs

| 风险 | 处理 |
|---|---|
| 别名表写错 ⇒ 把甲的 brief 贴到乙的工具上 | 只按**精确前缀** `market__` 重映射，且工具名身份逐对证明过；`align` 的单测用真实 bundle 跑，断言每个键的 server 都在拼装集里 |
| 合并让「无注释」的服务变成有注释，改变既有渲染 | 只对**有**策展条目的条目合并；无条目时 `getRepoAnnotation` 返回 undefined，条目原样 |
| token 成本上升（brief 追加进描述） | 实测交付面 269 条 / 每条约 104 字符；且这是本能力存在的目的。开关 `tool.description.enrichment` 可关 |
| 启动顺序前移引入新的启动期依赖 | `initRegistryBridge` 不读 DB、同步、幂等；已在真栈上跑过 boot |
| 派生件对账闸在并行会话里误红 | 只在真源目录存在时比较；提示语给出确切的再生成命令 |
