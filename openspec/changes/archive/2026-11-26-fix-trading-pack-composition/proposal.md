# Proposal

## Why

「柏讯 · 模拟交易套件」上架了，但它在壹座里今天不可能正常工作，原因有三处独立缺陷，每一处都有
实测判据（详见 `design.md` 的证据表）：

1. **目录条目的 URL 是不可用的那个**。`market-catalog.json` 里 `fd-paper-trading` 的
   `configTemplate.url` 是 `https://mcp.finddatatech.cloud/fd-paper-trading/mcp`。注册处网关不转发
   调用方 `Authorization`，该路径恒 401——用真 `fdt_` 令牌实测：mesh 地址 `initialize` 成功，
   网关地址返回 `{"error":"Authentication required"}`。生产 41 个 cell 里有 3 个就是按这个 URL
   compose 的。
2. **同一个服务被 compose 两次**。读一个真实 cell 的 `mcp.patch.yml`：`serverName: paper-trading`
   与 `serverName: fd-paper-trading` 同时存在、URL 与令牌都相同。技能稿写的是
   `mcp__fd-paper-trading__*`，走另一份的调用对不上名字。
3. **包的 allowTools 与它自己的技能稿矛盾**。包声明 16 个工具，技能稿点名了
   `get_strategy` / `list_strategy_runs` / `stop_strategy` 三个未声明的。今天没炸只因
   `FULL_MODE_TOOL_SCOPE` 在生产是关的；一旦打开，这三条技能当场失效。而没有任何一道闸比对
   「技能稿点名的工具」与「包声明的 allowTools」。

## What Changes

- 目录条目的 `configTemplate.url` 指向本线的公网入口（`https://paper.finddatatech.cloud/fd-paper-trading/mcp`，
  由 `electrify-paper-trading-origin` 建成），网关条目继续只作 discoverability。**BREAKING**
  （对已按旧 URL 安装的 cell）：已安装行在下次 profile 写入时改写为新 URL，不要求用户重装。
- 消除重复 compose：`paper-trading` 与 `fd-paper-trading` 两行只保留一个，名字与技能稿一致。
- 包 `柏讯 · 模拟交易套件` 的 `fd-paper-trading` 条目 allowTools 补齐到真实 19 条。
- 新增一道发布期闸：技能稿里出现的 `mcp__<server>__<tool>` 必须在该包对该 server 的
  allowTools / 角色 `resources.mcpTools` 之内；不在则发布失败并点名。闸对现有包必须**先红后绿**
  （证明它会响，而不是又一道恒绿的闸）。

## Capabilities

### New Capabilities

- `pack-tool-declaration-coherence`: 包声明的工具面与它交付的技能文本之间必须一致——技能点名
  的工具必须可被该包授予；发布期可判、可红、可复现。

### Modified Capabilities

- `extension-marketplace`: 增加「目录条目的可消费 URL 必须是调用方能真正认证的那个地址」一条——
  discoverability 与 consumption 是两件事，条目不能只满足前者。
- `pack-agent-scoping`: 把「同名服务只 compose 一次」写成要求并给出判据（一个用户画面上同一个
  registry 名不出两个 serverName）。

## Impact

- 数据：`market-catalog.json` 的两行合并、URL 改值；包快照 `fleet-packs/wire-suites-snapshot/wire-paper-trading.json`
  与 `docs/wire-presets/pack-manifests/wire-paper-trading.json` 的 allowTools 补齐；
  plaza 的快照需重新导出。
- 代码：`lib/publish-tool-gate.js` 增加技能↔allowTools 的比对；`scripts/` 新增一条 node --test。
- 跨仓：依赖 `electrify-paper-trading-origin` 的公网入口上线（同批发布，入口未上时该 URL 不可达）。
- 用户影响：已安装旧 URL 的 cell 在下一次 profile 写入后自动指向新入口；无需重新安装，但需要
  在入口上线后才有可用工具（顺序见 tasks）。
