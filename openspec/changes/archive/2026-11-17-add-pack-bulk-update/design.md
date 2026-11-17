# Design — add-pack-bulk-update

动机见 `proposal.md`；契约见 `specs/pack-installation/spec.md`。本文只写怎么落地。

## Context

现状（全部实测，非推断）：

| 事实 | 位置 |
|---|---|
| 已装列表返回 `packId/name/version/manifest/report/source/installedAt` | `db.js:3583 listInstalledPacks` |
| 市场列表带 `version`（最新版号） | facet `/api/packs` 的 listing 字段实测含 `version` |
| 「有更新」判据已存在：`latest[id] > pack.version` | `MyPacksView.tsx:129` |
| 单包升级已走 `subscribePack` + `installPack` | `MyPacksView.tsx:54-70` |
| spec 已钉「展开显式、不自动传播、不降级」 | `pack-installation`「Updates are explicit」 |

所以这是个**纯前端增量**：既有判据和既有安装链都够用，缺的是聚合与批量。

## Goals / Non-Goals

**Goals**

1. 用户一眼知道「有几个包该升」。
2. 一次点击升完所有，且每个包的结果都能对账。
3. 部分失败不掩盖、不中断、可单点重试。
4. 与单包路径**同源**（同一判据、同一条安装链），不产生第二套真源。

**Non-Goals**

- 不做自动升级/定时检查（spec 明令不自动传播）。
- 不新增服务端批量端点（先看串行 N 次调用够不够）。
- 不改 `installPack` / `subscribePack` 语义、不改冲突策略。

## Decisions

### D1 · 前端串行调用，不新增批量端点

**选择**：`for` 循环依次 `await subscribePack → installPack`，每个包的结果收集进数组。

**为什么**：服务端批量端点会引入「一次请求里做 N 次安装」的事务/部分成功语义——那套语义现在不存在，凭空造一个等于给安装链加第二条路径（`installPack` 的幂等、冲突策略、计费闸全在单包路径上）。前端串行复用同一条链，零新增服务端语义。

**代价**：N 个包 = 2N 次请求；升级十几个包会花十几秒。可接受——升级不是高频操作，且串行正是「逐条汇报」的前提（并发就无法给出确定的逐条顺序）。

**替代方案**：① 服务端批量端点（要重新定义部分失败/事务边界，风险大于收益）——否；② 前端并发（无法逐条汇报、且会同时打市场）——否。

### D2 · 判据复用 `latest[id] > pack.version`，不另算

**选择**：计数与「哪些包进批量」都从同一个 `hasUpdates = packs.filter(p => (latest[p.packId] ?? p.version) > p.version)` 派生；单包按钮也读同一集合。

**为什么**：「一处说有更新、另一处说没有」是这类功能最典型的烂法。让批量集合与单包徽标共享同一推导，从结构上消灭不一致。

**代价**：无。

### D3 · 结果三态，`already-latest` 不算失败

**选择**：每条结果 `updated | already-latest | failed(reason)`。

**为什么**：批量执行有时间跨度，执行到第 5 个时前 4 个可能被别的途径升过。把它报成 `failed` 会让用户去查一个不存在的故障（与 `verify-the-broken-thing-not-its-neighbor` 同型：别拿邻近信号冒充判据）。

**代价**：多一个枚举值与一条 i18n 键。

### D4 · 市场不可达时不显示计数，也不显示「已是最新」

**选择**：`latest` 拉取失败 → 计数区不渲染，且不把「不知道」渲染成「最新」。

**为什么**：`null` 与 `0` 必须可区分。把未知渲染成「已是最新」是在撒谎，用户会因此错过升级。

## Risks / Trade-offs

- **[批量中途用户关闭页面]** → 已完成的包保持已升级（每次 `installPack` 独立落库），未完成的保持原样；重进列表后计数会反映真实剩余。不会出现半升级的包——安装本身是单包的原子写入。
- **[十几个包 × 串行 = 十几秒无人知进度]** → 执行中显示「正在更新 3/12」的进度文案，而不是只有一个 spinner。
- **[市场版本在批量执行中途变化]** → 每个包执行时用当次 `subscribePack` 返回的版本（而非开始时缓存的），所以永远升到当时的最新。

## Migration Plan

纯前端，无数据迁移。出片后逐 cell 生效；旧 cell 打开列表即见计数。

回滚：撤掉该前端改动即可，无数据副作用。

## Open Questions

无。
