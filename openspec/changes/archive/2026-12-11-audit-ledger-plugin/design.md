# Design

## Context

见 proposal.md — Why。事实基线（全部本仓实测）：

- `facet/plugin-host.js`（600 行）：`validateFacetPlugin` + staging 装载 + 原子注册表切换 + 热启停 + 审计事件（`add/remove/enable/disable` 带 declarationHash）+ 失败回滚。29 条测试在 `test/facet-plugin-host.test.mjs`。
- 插件 entry 契约：`PLUGIN_ENTRY_CANDIDATES = ["facet-plugin/index.mjs", "facet-plugin/index.js"]`；entry 导出 `plugin = { id, routes: [{ method, path, handler }], registerAdapter?, ... }`（测试夹具里 `audit` 插件的形状）。
- pack 安装（`pack-store.js`）落盘 skill.files；`pack-native-dashboards` 的资产托管已落（另一类资产先例）。
- 供给白名单 `lib/plugin-contribution-spec.js`：`ALLOWED_CONTRIBUTIONS = ["skill","ui","service"]`，`tool` 仍禁。
- 蓝图判据（facet-core.yaml ac-pad-1/2）：装 audit-ledger → `/audit/events` 200 + 一条安装事件；卸 → 404；核心 `git status` 空。

## Goals / Non-Goals

**Goals:**
- 真插件包 `packs/audit-ledger/`（manifest `facetPlugin` 段 + entry）
- 宿主审计事件 → 插件 JSONL 桥接（核心零改动）
- ac-pad-1/2 从夹具升级为真实对象测试
- 插件 surface 词表补 `audit-events`（若需要）

**Non-Goals:**
- 审计查询 UI / 历史迁移 / 计费（见 proposal）

## Decisions

### D1 插件的状态落自己的 state dir，不碰核心库

**选择**：`GET /audit/events` 读 `<pluginStateDir>/events.jsonl`；`pluginStateDir` 由宿主装载时注入（宿主已持有 pluginRoot）。事件行 `{at, action, pluginId, declarationHash, operator}`。

**理由**：ac-pad 判据的「核心 git status 空」要求插件不往核心树写东西；也符合「用户存储自管」（蓝图 O5）。不引 DB 依赖——JSONL 在 8GB 本机与 CI 都能跑。

**备选**：写 facet 的主台账 SQLite——被否（跨插件写核心库 = 职责倒挂，且引入 better-sqlite3 依赖）。

### D2 宿主事件桥接用订阅，不改宿主

**选择**：`facet/plugin-host.js` 已有事件记录函数；插件 entry 在 `activate(ctx)` 里拿 `ctx.onAuditEvent(cb)`（**宿主新增的最小注入点**——若当前宿主无此方法，本 change 在宿主加一个 10 行以内的 emitter，这是 ac-pad 判据允许的「宿主机制增强」，不是功能分叉）。插件把事件 => append JSONL。

**理由**：插件必须能「看到自己的装卸」才能记安装事件；没有订阅点它只能定时轮询。宿主加 emitter 是机制不是分叉（`git grep hosted` 判据不受影响）。

### D3 测试用真 pack 目录、真宿主，假 HTTP client

**选择**：`test/audit-ledger-plugin.test.mjs` 起真 `createPluginHost`（tmpdir pluginRoot）→ `host.add(packs/audit-ledger)` → 用假 `res` 调 `/audit/events` handler → 断言 200 + 行数 ≥1 → `host.disable/remove` → 再调断言 404 路径不复存在（路由已摘）→ 核心文件 `git status --porcelain` 空。

**理由**：ac-pad 的对象是「真插件包」；用 29/29 里那种内联假插件就还是夹具。真目录 + 真宿主 = 判据成立。

## Risks / Trade-offs

| 风险 | 缓解 |
|------|------|
| 宿主加 emitter 被视为「改核心」 | emitter 是机制件（10 行），不是功能；ac-pad 判据的 git status 空指**运行时写**，源码提交由 change 归档记录 —— 与 facet-plugin-host 自身同款 |
| JSONL 并发写 | 插件内串行 append（单进程）；多进程场景留 follow-up（首版本地单进程） |
| surface 词表加词 | 只加 `audit-events` 一个词，`validateFacetPlugin` 的 surface 白名单同步一行 |

## Migration Plan

1. `packs/audit-ledger/`（manifest + `facet-plugin/index.mjs` + README）。
2. 宿主 emitter（若缺）+ 测试。
3. `test/audit-ledger-plugin.test.mjs` 三断言链。
4. surface 词表补词 + 回归 29/29。
5. 登记 chain-probe（可写则写，不可写记欠账）。
6. 归档。

## Open Questions

- 宿主当前是否已有可订阅的审计事件源（实施时读 `facet/plugin-host.js` 的 `recordEvent` 决定加不加 emitter）。
- pack 安装路径是否要求 entry 必须位于 pack 根（`PLUGIN_ENTRY_CANDIDATES` 已有两个候选，packs/audit-ledger 按候选放）。
