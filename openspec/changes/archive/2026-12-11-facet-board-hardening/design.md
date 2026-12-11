# Design

## Context

见 proposal.md — Why。事实基线：

- `facet/board-dispatch.js` 875 行、0 测试；纯化边界的现状：`validateWaveDispatch`、`resolveRepoBinding`、`boardTaskId`、`openWaveOf` 已是可注入的纯/半纯函数，`ledger`、`git`、`exists` 以依赖注入形式传入——测试基建在，只是测试没写。
- `facet/index.js:265-278`：写面与读面同时挂在 local-mode 分支里；拆开是两行条件的事。
- 读端点现状：`/api/tide/overview`（wave 级，`tide-overview-routes.js` 3.8K，有测试）；`/api/fleets/:id/tasks`（fleet 级，workbench 面板）；缺 change/status 全局过滤视图。
- 壹座无任何 tide 面；`TasksPage` 是 cron、`FlowBoardPage` 是 task-flow，与本变更不冲突。
- facet-components 已在 `web/src` 可用（12.5 桥接未拆前经 vite alias 直吃 src）。

## Goals / Non-Goals

**Goals:**
- board-dispatch 三类拒绝路径有测试钉死（零残留/409/逐条上报）
- 读面 host 化：认证后只读台账投影在 hosted 可见；写面纹丝不动 local-only
- 全局任务视图 `/api/tide/tasks`（change/status 过滤）
- 壹座 `/tide` 页作为「新页面按范式写」的示范（DataTable+FilterBar+States）
- 测试绿作为 11.5-11.7 迁移的前置门

**Non-Goals:**
- 不做 hosted 派发（安全前提不成立：派发=起进程）
- 不做实时推送（SSE/WS 推进度）——轮询够用，推送另议
- 不改 tide 引擎/台账（纯读面 + 既有写面开关）
- 不做权限细分（hosted 只读=任何登录用户可看本部署台账；多租户隔离不在本变更）

## Decisions

### D1 读写的安全边界用「挂载条件拆分」而不是「路由内判权」

**选择**：写面路由整体只在 `localIdentityPosture()` 为真时 `app.use`；读面路由在 `loginEnabled ? requireUser : open` 下挂。

**理由**：路由不存在比路由内 403 更安全（攻击面为零）；且与既有 `facet-local-board` 的「local 才回落 owner@local」语义同构。

**备选**：路由内判权——被否（写面代码路径在 hosted 可达，未来改动容易漏判）。

### D2 `/api/tide/tasks` 与 `/api/fleets/:id/tasks` 并存而非替换

**选择**：新增全局端点；fleet 级保留（workbench 面板在用，语义不同：fleet 视角含团队聚合）。

**理由**：替换会动 workbench 既有测试面；并存成本是 3.8K 模块里加一个 handler。

**备选**：合并成一个端点加参数——被否（两个读面的数据源与鉴权语义不同，合并会造出条件分支怪）。

### D3 壹座 `/tide` 走「配置驱动 + 如实阻塞」

**选择**：端点来自 env（如 `TIDE_BOARD_URL`）；未配置显示「未接入」+ 指引；配置后 fetch 只读端点。页面本身用 facet-components 写。

**理由**：与既有 `AGENTS_CONFIG_URL` 类配置模式一致；「未配置如实显示」是同仓既有的多例纪律（graceful degrade）。

**备选**：内置代理到本仓后端——被否（壹座与 facet 是不同部署，耦合会造第二份台账读面）。

### D4 board-dispatch 纯化只做「可测所需的最小抽取」

**选择**：把三组拒绝的判定链抽成可由夹具驱动的函数（注入 ledger/git/agent probe），路由 handler 保持原形状；不为测试重写路由。

**理由**：875 行重构风险大；测试目标是「拒绝路径与 card 组装」两个行为面，不是全模块覆盖。

**备选**：全模块注入化——被否（战线过长，收益递减）。

### D5 不做 fork：这是「编辑式重放」，不是 agent fork

**选择**：不在本 change 做对话分叉；本 change 只做台账读面与 board 测试。对话的编辑/重放是 `conversation-editor-replay` 的范围。

**理由**：两个问题域（台账读面 vs 对话模型）分开立 change，避免一个 change 跨两个产品面。

## Risks / Trade-offs

| 风险 | 缓解 |
|------|------|
| hosted 读面泄露运营数据（任务名、change 名） | 只读投影仅本部署台账；hosted facet 本就是单租户部署；规格显式声明「不做多租户隔离」 |
| 拆挂载条件影响既有 local 行为 | 测试覆盖 local 两态（有/无登录）下读写面挂载矩阵 |
| `/tide` 成为第二个读面实现 | 页面只消费 API，不解析台账；判据：页面代码零 SQL/零文件读 |
| board 测试写起来重（路由依赖多） | D4 的最小抽取让夹具只需注入 3 个依赖；先写三类拒绝，再扩 |

## Migration Plan

1. `board-dispatch.test.mjs`：三类拒绝 + card 组装（测试先行，红→绿证明现有行为）。
2. 拆挂载条件：`facet/index.js` 读写面分开挂；两宿主矩阵测试。
3. `tide-overview-routes.js` 增 `/api/tide/tasks` handler + 测试（过滤、只读、sources）。
4. 壹座 `TideBoardPage`（facet-components 写法）+ 路由 + 未接入态。
5. 验收：local 派发真波次 → 两端读面一致；hosted 登录只读可见；壹座配置后同数据。
6. 归档；主 specs 增 `facet-tide-console`。

## Open Questions

无——读写边界、端点和页面形态均由既有规格与安全前提定死。
