# Design

## Context

See `proposal.md` - Why. 以下是被改动点周围的现场事实，全部实测。

| 事实 | 判据 |
|---|---|
| 目录条目 URL 是网关地址 | `market-catalog.json:137-148` `fd-paper-trading` → `https://mcp.finddatatech.cloud/fd-paper-trading/mcp` |
| 网关不转发调用方凭据 | 同一真 `fdt_` 令牌：mesh `initialize` 成功；该 URL 返回 `{"error":"Authentication required"}` |
| 生产有 3 个 cell 按该 URL compose | `/data/cells/*/dsh/profiles/platform/mcp.patch.yml` 中该 URL 命中 3 个 cell、mesh 地址命中 1 个、共 41 个 cell |
| 同一服务被 compose 两次 | 例 `/data/cells/7d1a5c2107d79ea3/…/mcp.patch.yml` 同时有 `serverName: paper-trading` 与 `serverName: fd-paper-trading`，URL 与 Bearer 相同 |
| 本地 compose 名是 `paper-trading` | `dsh-profile.js` `ANNOTATION_NAME_ALIASES = { "paper-trading": "fd-paper-trading", … }` |
| 工具命名契约是 `fd-paper-trading` | `fd-paper-trading/openspec/specs/service-identity`：`mcp__fd-paper-trading__<tool>` 被明文冻结 |
| 技能稿按 `fd-paper-trading` 引用 | 3 个纸面交易技能 + 4 个策略技能的所有 `mcp__…__` 引用 |
| 凭据路由按 `paper-trading` 名读本地行 | `server/routes/paper-trading.js:46` `mcpServers?.["paper-trading"]`（origin 与探活目标） |
| 包 allowTools 16 / 真实 19 | 缺 `get_strategy` / `list_strategy_runs` / `stop_strategy` |
| 策略工坊包另有 4 处越界 | 技能点名 `get_account` / `update_strategy` / `list_strategy_runs` / `stop_strategy`，均未授予 |
| 技能稿与仓内源逐字节一致 | 7 个技能的嵌入 `content` == `docs/wire-presets/skills/<name>/SKILL.md` |

## Goals / Non-Goals

**Goals**
- 一个用户画面上同一 registry 名只出现一次，且名字就是工具命名契约里的那个。
- 目录条目的 URL 是调用方真能认证的地址。
- 技能点名的工具必须被该包授予；不满足时发布失败，而不是运行时静默缺工具。

**Non-Goals**
- 不改注册处网关的凭据转发模型。
- 不动 `FULL_MODE_TOOL_SCOPE` 的生产开关。
- 不重写技能措辞，只补声明、合并命名。

## Decisions

### D1 单一 compose 名取 `fd-paper-trading`，删掉基线行 `paper-trading`

工具命名契约已把 `fd-paper-trading` 冻结成公开标识符，技能稿也全部按它引用；造成重复 compose 的
是基线行。故删基线行，包安装路径（`registryName: fd-paper-trading`）成为唯一 compose 来源；
`ANNOTATION_NAME_ALIASES` 的 `"paper-trading": "fd-paper-trading"` 随之不需要（两边同名）。

代价：`server/routes/paper-trading.js` 的 origin/探活原本读该行。改为读市场条目的
`configTemplate.url`，缺失时退回 `PAPER_TRADING_SERVICE_ORIGIN` 环境变量；两者都缺则不探活
（既有语义：探活是 advisory）。

- 备选：保留 `paper-trading` 为唯一名、技能稿全改。否决——改名破坏已发布包契约与
  `tool-surface.json` 的 `skills_eligible_for_packs` 引用，而 `fd-paper-trading` 是规格冻结名。

### D2 目录 URL 指向本线公网入口，网关条目保留为 discoverability

`configTemplate.url` → `https://paper.finddatatech.cloud/fd-paper-trading/mcp`（由
`electrify-paper-trading-origin` 建成）。**本 change 与 A 同批发布**，tasks 把「入口已通电」
列为前置验收。

### D3 allowTools 下界=技能点名，上界=真实工具面

| 包 | 要补的 leaf |
|---|---|
| 柏讯 · 模拟交易套件 | `get_strategy`、`list_strategy_runs`、`stop_strategy` |
| 柏讯 · 策略工坊 | `get_account`、`update_strategy`、`list_strategy_runs`、`stop_strategy` |

只补「技能点名且真实存在」的，不顺手全给——allowTools 的意义是最小授予面。

### D4 新闸放发布期，比对「技能文本」而不是「包声明」

`lib/publish-tool-gate.js` 已有 `declaredToolsByServer()` 与 live `tools/list` 的比对；缺的是反方向。
新增 `skillsNamedToolsByServer(manifest)`：从每个技能 `content` 抽 `mcp__<server>__<leaf>`，
并把紧随其后的 ` / <leaf>` 串联判为同一 server 的后续 leaf（技能稿写法即 `mcp__srv__a / b / c`）。
判据：

- leaf 不在该 server 声明集合 → 发布**失败**，点名 skill/server/tool；
- 技能引用的 server 根本不在 `mcpServers` → 发布失败；
- 代码围栏内的命中 → WARN 不失败；
- `--self-test` 对两个现网包给出「先红后绿」证据。

为什么发布期：运行期缺失是**静默**的，与「闸要能响」的纪律冲突。

### D5 包清单有两处副本，同改并重导出快照

`docs/wire-presets/pack-manifests/*.json`（含内联技能正文）与 `fleet-packs/wire-suites-snapshot/*.json`；
改完跑 `paas/scripts/export-market-snapshot.mjs` 更新 `site-plaza/generated/`。

## Risks / Trade-offs

- **删基线行让已有 cell 短暂失去工具** → 包的安装行立刻接管（同名 `fd-paper-trading` 已在 4 个 cell
  存在）；没装包的 cell 本来就是「没有」。顺序：先放开包安装，再删基线行。
- **技能文本解析误报** → 规则限定 `mcp__` 前缀 + 合法 leaf 形态，代码围栏降级 WARN；
  两个现网包的自证用例固定边界。
- **origin 来源切换** → 保留 env 覆盖与「都没有则不探活」的降级，单测锁三种形态。
- **plaza 快照重导出** → 派生、勿手改；任务里要求看 diff 只有 allowTools 变动。

## Migration Plan

1. 改两个包清单（各两处）→ 跑导出 → 发布新版本。
2. 改 `market-catalog.json`（合并条目 + URL）→ profile 刷新后复核 cell 里只剩
   `serverName: fd-paper-trading`。
3. 删基线行 → 复核 `/api/paper-trading/connection` 的 `serviceUrl` 仍为新入口。
4. 回滚：目录/包清单恢复上次快照；基线行可再加回（重复但功能不坏）。

## Open Questions

- 无。`FULL_MODE_TOOL_SCOPE` 何时打开是运维决定；本 change 只保证打开后不踩雷。