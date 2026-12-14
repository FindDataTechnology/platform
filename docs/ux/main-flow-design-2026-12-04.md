# 壹座主流程 UX 设计（2026-12-04）

> 目的：用一条**用户实际会走的动线**串起核心模块，把真机 ego 走查里暴露的体验缺陷对齐到「主流程第几步坏了」。这是设计稿，不是实现；每条缺陷指向一个 openspec change 或已有能力。
>
> 取证方式：ego-browser（复用 aloadtree 登录态，真身份，未伪造 whoami），2026-12-04 于 `platform.finddatatech.cloud` / `wanxing.finddatatech.cloud` 实走 + `/api/*` 原始读 + `kubectl --context cheap` 集群读。

## 0. 主流程（owner 视角，6 步）

| # | 步骤 | 用户意图 | 成功判据 |
|---|---|---|---|
| 1 | **进来即用** | 打开平台，看到应用而不是报错 | 任意时刻导航页有可用壳，冷启动/换版期有「启动中，稍后自动重试」，API 面仍是 JSON |
| 2 | **问第一个问题** | 打字、发送、拿到流式回答 | 冷启动 ≤ 提示条诚实（有秒数），就绪后自动发送，首 token 可预期 |
| 3 | **装配能力** | 装功能集（技能/MCP/角色） | 市场可达、订阅→安装→技能热载可见，缺市面时明说是「未接市场」而非「坏了」 |
| 4 | **处置待办** | 看「等我 N 件」、逐条批准/驳回 | 三处计数一致、每条先说后果再给动作、批准有真实效果 |
| 5 | **组队/自治** | 起舰队、盯 cron、看 trace | 「卡点」可点进处置；团队/岗位状态诚实 |
| 6 | **上线服务** | 把 agent 部署为服务、A2A 调、看用量 | 目录非空即诚实 503；控制台状态非「未知渲染成运行中」 |

## 1. 真机走查发现（按步骤）

### 步骤 1 · 进来即用 —— **最严重**

- 平台是 **1 副本 + hostNetwork + Recreate**（`fd-infra-deploy/all-services/prod/platform.yaml:28,41`），每次滚版有窗口；本次因 967 MB 镜像拉取 5m34s，窗口被拉长到分钟级。
- 窗口内网关对**所有导航请求**返回裸 JSON：`{"error":"Cell unavailable: connect ECONNREFUSED 10.43.207.210:3100"}`（`/`、`/chat`、`/knowledge` 全是；`gateway/proxy.js:99,146` 无条件 JSON）。
- 用户看到的是「整个产品变成一个报错串」，无壳、无重试、无倒计时。
- **归口**：`harden-gateway-cell-down-shell`（本批 change）。部署形态（消除窗口需去 hostNetwork）不在范围，已知约束。

### 步骤 2 · 问第一个问题 —— 冷启动诚实但慢

- 冷启动实测：发问后「正在唤醒工作区…（41s→69s）」，后端日志 `dsh] runtime ready in 20651ms`，但前端 `/api/ready` 轮询直到真正 200 才放行，约 12 分钟后才拿到首答（一次极端窗口叠加）。
- 热态实测：首 token ≈ 4.1s，整轮 ≈ 40s（`deepseek-v4.1-flash`，21.8k 入 / 766 出）。
- 提示条本身是**诚实**的（`WakeStrip`，`wake-strip` testid，有秒数、>300ms 才出现），不谎报。**不算缺陷**，但「唤醒 40-70s」对首印体验偏重——已在 `optimize-ste...`/`copilot-wake-latency` 归档中处理过一轮，本批**不重复开**。候选（未立项）：冷启动期给「正在装 MCP 41 个」这类阶段文案，而非笼统秒数。

### 步骤 3 · 装配能力 —— 市场对注册表抖动不设防

- 一次访问 `/settings/packs` 时（`mcp-registry` 命名空间整片休息）看到「本部署未启用智能体市场」（`market.agents.unavailableTitle`）——这是 `packMarketplace===false` 的文案，但 `/api/config` 实际 `packMarketplace:true`。真实情况是**市场拉取失败的瞬态**被渲染成**永久性「没接市场」**的结论。
- 另一次「我的」页：`Cell unavailable: socket hang up` + 「角色清单加载失败：502」——错误文案直给内部实现细节（socket hang up）。
- 注册表侧根因：`mcp-registry` 四个 Deployment 全 `nodeSelector: kubernetes.io/hostname: cheap-6`，cheap-6 于 15:58 进入 `DiskPressure=True`，整片被驱逐，`auth-server/mcpgw/mongodb/registry` 全部 0/1。
- **归口**：市场瞬态 vs 永久不可用需区分文案（候选 change，未立项，见 §3）；注册表单节点绑定=infra 风险（记录，不擅自改部署）。

### 步骤 4 · 处置待办 —— **三处计数打架 + 死动作**

- 同一屏「等你」三个数：侧栏 **58** / 页签 **62** / 面板 **100**（单帧快照实测）。根因：车道范围不一致（侧栏 5 车道 / 页面 9 车道）+ 面板重复叠加舰队 openDecisions + `asOf` 显示字面 `{time}`。
  - **归口**：`fix-inbox-count-and-time-consistency`（本批 change）。
- 29 条 `steward-proposal` 每条「未知条目类型——批准行为未定义」，但**都有「批准所选」按钮**，点后只迁移状态、无任何落地（零消费者）。
  - **归口**：`fix-steward-proposal-consequence-and-action`（本批 change）。
- 另 12 条无 `actions` 的条目仍打印「批准后…」。同源风险，并入上一条 change 的「无动作不得有按钮」。

### 步骤 5 · 组队/自治 —— 卡点是死文字

- 首页欢迎态「卡点：岗位『设计岗』本周连续失败（10/10，失败率 100%）」是**纯 DIV 文本，不可点**（`closest('button,a')===null`）。用户被告知有严重问题，却没有入口去处置。
- **归口**：候选 change（未立项）——「卡点」应链到该舰队的 failing 岗位视图。

### 步骤 6 · 上线服务 —— 目录降级已诚实

- 萬星 `/api/wanxing/v1/agents` 在注册表故障窗返回 `{"agents":[]}` 且目录页显示「目录暂不可用（catalog HTTP 503）——这不是「没有 agent」，请稍后再试」。**降级文案是对的**（`degrade-wanxing-catalog-honestly` 已落）。但同页仍显示「共 0 个」，与 503 文案自相矛盾（候选，未立项）。

## 2. 本批已提交 change（交 finddata-4a 实现）

| change | 对应步骤 | 优先级 | 判据 |
|---|---|---|---|
| `harden-gateway-cell-down-shell` | 1 | 高 | 导航面 cell 不可达 → 503 HTML 壳 + 5s 自动重试；API 面仍 JSON |
| `fix-inbox-count-and-time-consistency` | 4 | 高 | 三处「等你」相等；面板不重复计数；asOf 为真实时间 |
| `fix-steward-proposal-consequence-and-action` | 4 | 中高 | 无落地路径的类型不出批准按钮；market 类批准真安装 |

## 3. 第二批（已立项，gitee/main `d4ca9b690`）

| change | 对应步骤 | 优先级 | 真机证据 |
|---|---|---|---|
| `distinguish-market-transient-from-unconnected` | 3 | 中高 | `loadAppConfig` 1500ms 超时被吞、默认 `packMarketplace:false` 从不重取；resource timing `{d:1501,s:0}` abort vs `{d:909,s:200}`，真值 true |
| `make-firstrun-gap-actionable` | 5 | 中 | 首启「卡点」死 `<p>`（`closest('button,a')===null`）；gap 已带 kind=failing-seat+memberId |
| `fix-fleets-overview-truncation-and-count-form` | 5 | 中高 | `/api/fleets/overview` `.slice(0,50)` 无 truncated；owner 82 支，异常判定只覆盖 50；openDecisions 两形状 |

## 3c. 第三/四批（已立项）

| change | 步骤 | 优先级 | 真机证据 |
|---|---|---|---|
| `separate-and-search-tasks-by-source` | 5 | 中高 | `/tasks` 1189 条 cron 全摊一列（多为舰队节奏）、无搜索、12,466 DOM 节点；只有项目筛选 |
| `cut-fleet-owner-board-cost` | 5 | 中高 | `/api/fleets/owner/board` 8085ms（82 支），每支各跑 spendProjection+assessPersonalAgent(含 listCitablePrecedents limit:500)；N+1 |
| `reach-documents-when-backend-live` | 2/3 | 中高 | `/knowledge`→`/chat` 重定向；但 `/api/documents` 14 篇 ready + `/api/knowledge/pages` 258 页 wiki + search 200 全在线；pack-declared 门控 `navDeclared` 拦住 |

## 3d. 第三轮（已立项，gitee/main `50ed57fec`）

| change | 步骤 | 优先级 | 真机证据 |
|---|---|---|---|
| `surface-trace-failure-reason` | 5 | 中高 | `TracePage.tsx:151` 只渲 summary（空「LLM retry:」），真原因在 `payload.event.data.failure.message`（「500 Failed to validate API key」）不 inline |
| `age-and-batch-inbox-stale-items` | 4 | 中高 | 30 waiting 中 19 条>7天/最老33天；17 skill-candidate 全 unevaluated、无 TTL/无批量清、评测缺 scenario prompt |
| `make-fleet-failure-actionable` | 5 | 中高 | 「失败分组·上游17/其它14」不可点；诊断藏 `InspectorDrawer` 每卡「详情」后无提示 |

## 3b. 下一轮候选（未立项，仅记录）

1. **萬星目录「共 0 个」与 503 并存**：`CatalogView.jsx:307` `catalog-total` 在 `err` 时仍显示「共 0 个」，与 503 文案矛盾。（4a 要求不另立，并入在途 `degrade-wanxing-catalog-honestly` 的 tasks。）
2. **冷启动阶段文案**：把笼统「唤醒工作区 Ns」细化为「正在装载 41 个 MCP / 正在连模型」。
3. **注册表单节点绑定**：`mcp-registry` 全片绑 cheap-6，DiskPressure 即整线消失——infra 级（4a 已处置 12-04 磁盘事件）。
4. **`/memory` 同样 pack-declared 重定向**：`memoryDeclared`（App.tsx:179,518）与 knowledge 同病灶；memory 后端 `/api/memory*` 当前 404（未接），故暂不作为「后端在线却锁死」的实例，待 memory 后端上线后按同一修法覆盖（已写进 reach-documents 的 tasks 4.2）。

## 3e. 通用性收口：消除「读不到 = 正常」这一族（已立项）

多个面级 bug 的**共性根因**是共享原语缺「不可得/未知」维，各面自造平行实现。两条成对的基础 change 收口它，让同类不再复发：

| change | 层次 | 做什么 |
|---|---|---|
| `unify-degraded-source-state` | 取数面 | `web-operate-states` 补第四态 `UnavailableState`（非空非未接、带 asOf/last-good），统一 `state.*` 五语键，design-lint 规则族+基线；迁移 TeamsOverviewBoard.SourceError、市场未知态、万星 catalog-total |
| `distinguish-unknown-status-kind` | 状态徽标 | `web-design-system` 的 `StatusKind` 增独立 `unknown`（兜底不再落 neutral），`--status-unknown` 可辨视觉 + label，design-lint 禁「未知→neutral」 |

理念：面级 bug 由各 change 逐条修；这两条把「不可得 / 未知」提升为**一等状态**，后续各面复用同一原语与同一组键，而非各自发明（对齐 `judge-domain-must-not-narrow-beneath-its-name`）。

## 3f. 第四/五轮（后续挖掘，已立项）

| change | 仓 | 优先级 | 真机证据 |
|---|---|---|---|
| `honest-skill-eval-status` | paas | 中 | `/tuning` 对 `status:"candidate"` 一律「评测排队中」；真机 17 条全 unevaluated、verdict 0/0/0、部分缺 scenario prompt 永不评测 |
| `ban-native-prompt-dialogs` | paas | 中 | design-lint `native-confirm` 只查 `window.confirm` 不查 `window.prompt`；4 处仍在用（签收/退回原因、改名、新建标题） |
| `fix-docs-rate-empty-render` | fd-wanxing | 中 | `/docs` 公开 A2A 文档「当前生效费率 」空括号；`rateCaliber` 0 时返 truthy `{text:null}` 短路了「暂不可用」诚实分支 |

**通用形态沉淀（挖需求时优先找）**：能力/守卫存在，但**域漏 / 不可达 / 被 truthy-but-empty 短路**——而非能力缺失。本会话同族已 8+ 起（三态漏「不可得」、unknown 并入 neutral、trace summary 吞 failure、失败聚合不可点、lint 只查 confirm、rate text:null 短路 else）。

## 3g. 第六轮（平台恢复后实时走查）

| change | 仓 | 优先级 | 真机证据 |
|---|---|---|---|
| `memory-degraded-recoverable` | paas | 中 | `/memory` 在 `/api/memory/entries` 一次瞬时 503 后渲染「此部署尚未接入记忆服务」纯文本、无重试、粘滞；随后直读该端点 200+100 条真实记忆 → 假「未接入」。`MemoryPage.tsx:462` degraded 是裸 `<div>` |

**同轮回归（旧 change 上产确认）**：`/knowledge`、`/memory` 导航项都已回来（`reach-documents-when-backend-live` 生效），`/knowledge` 文档(14)+258 知识页、批量审核可用（253 unverified 是 `docs-import` 按设计待审、非 bug）；`make-firstrun-gap-actionable`（「卡点」→「去处」）已上；`packMarketplace:true`。

**跨仓/基建证据（交对应仓 agent，不由此立项）**：`/api/knowledge/pages|graph` 认证 ~2s、**未认证 401 却 17.3s**（疑先满读后拒）；handler 在 `@finddatatechnology/fd-knowledge/http`（fd-knowledge 仓），属认证短路 + 慢读优化。


## 4. 验收纪律（沿用 workspace 规则）

- 每个 change 实现后，4a 需按 change 的 tasks.md 末节做真机 ego 验收，取前后截图 + `/api` 原始返回作为证据（`verification-chain-must-reach-the-judge`）。
- 涉及计数/后果类判据必须带**负例自证**（构造会失败的反例，确认判据真会触发，`criterion-must-fire-on-real-data`）。
