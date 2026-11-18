## Context

See proposal.md — Why. The constraints that shape this design:

- **七条车道各自有独立的存储与终局语义。** 舰队拍板在 `server/routes/fleets-db.js`（`decision_items`，首裁定局 + 判例等级 + 审计官结论）；输入请求在 `server/routes/input-requests.js`（一行持久记录，四态终局）；技能候选在 `server/skill-evolution.js`；人格候选在 `server/persona-evolution-routes.js`；团队调用授权在 `server/team-approvals.js`（`team_call_approvals`，按 handle 存）；迭代提议/铸版链在 `iterations` 表；digest 订阅在 `digest_subscriptions`。
- **`decision_items.detail` 已经在存、已经在返回**（`fleets-db.js` 的 `deserializeDecision` 带 `itemType` 与 `detail`），但 web 的 `DecisionItem` 类型里没有这两个字段，所以任何界面都不渲染它。
- **同一概念有三处计数**：`Sidebar.tsx` 读 `/api/fleets` 的 `openDecisions`（= `countOwnerOpenDecisions`，正确）；舰队详情（`fleets.js` 的 `GET /:id`）与拍板抽屉（`GET /:id/decisions`）的 `openDecisions` 用的是 `countOpenDecisions`（owner+deputy 全量）。
- **三端已有共享核心**：`packages/core` 导出纯逻辑与注入式 HTTP 传输（`configureHttp`），web / miniapp（Taro）/ app（Expo）都以同一入口消费；`http()` 是唯一 REST 通道。
- **老版本互操作有先例**：小程序读 `/api/mp/command-summary` 时 404 → 诚实降级（`COMMAND_SUMMARY_ABSENT`）；`/api/config` 已承载 `capabilities`（目前只有 `devicePairing`）。

## Goals / Non-Goals

**Goals:**
- 一次读取就能回答「今天我要决定什么」，且每条都能在按下之前看到后果与证据。
- 把「统一」落在读契约与动作动词上，使对人是真的统一，对系统是零迁移。
- 三端同一读模型：形状、动词、后果文本一致；端能力差异只影响呈现。
- 全部动作仍走各车道既有端点，服务端不新增任何写入路径。

**Non-Goals:**
- **不合并七条车道的状态机或存储。** 判例三级分级、审计官否决、分诊档这些性质无法在合并模型里保住，且没有收益。
- **不提供「批准全部」式的一键闸。** 批量是逐条独立裁定 + 逐条回执。
- **不把团队调用授权与 digest 订阅做成可处置动作的候选**（前者动作语义是「授予某 caller 权限」，后者是个人偏好），只作为可读事项出现。
- **不改委托的不可委托类别**（config-change / 人事 / 花费永远路由 owner）。

## Decisions

### D1：聚合端点 `GET /api/inbox` 是唯一新端点，只读

一个服务端模块（`server/owner-inbox.js`）持一张车道分发表 `LANES`，每项声明：`id`、`label`、`read(user)`、`classify(item)`（→ `waiting` | `inflight` | `context`）、`consequence(item)`、`actions(item)`、以及可选的 `evidence(item)`。

`read(user)` 只做只读查询（既有 db 函数原样调用），**不写库、不触发任何回合**。返回体形如：

```
{ v: 1, sampledAt, lanes: [
    { id, status: "ok"|"error", error?, items: [...] },
    ...
], counts: { waiting, inflight } }
```

`items` 的每一项至少含：`laneId`、`subjectKind`（fleet/member/request/candidate/approval）、`subjectRef`（舰队 id / 岗位 id / 请求 id / 候选 id）、`originLabel`（舰队名 / 岗位名 / 团队 handle）、`title`、`severity?`、`state`、`submittedAt`、`consequence`、`evidence?`、`actions[]`（`{ op, label, endpoint, method, bodyShape, safe }`）。

**为什么不新增一个「待办」表**：一旦聚合层自己存状态，就会长出第二套终局语义，两条真相打架。聚合永远是既有记录的投影。

### D2：后果文本由服务端按条目类型派生，且从回调读同一组字段

`consequence(item)` 是一个纯函数表：

| itemType | 后果文本依据（源字段） |
|---|---|
| `config-change` | `detail.changes` + `detail.settlement` → 「铸版 vN+1 → 上架市场 → 订阅该模板的 N 个集群收到新版提示」 |
| `carrier-change` | `detail.changes.memberId` / `.carrier` → 「岗位 <title> 的承载改为 <carrier>（auto = 按解析链）」 |
| `decision`（默认） | 有节奏任务 / 无节奏 persona → 「裁定随 <岗位> 下一次节奏回合送达」 / 「立即为 <岗位> 发起一个回合送达」；无可用载体 → 「该岗位无送达车道，批复将停 pending」 |
| `input-request` | 卡片声明的 `onUnattended` + `expiresAt` → 「不答将按 <策略> 收尾」 |
| `skill-candidate` / `persona-candidate` | `evalReport.passed` + `target_kind` → 「接受后热载为 custom_skill」 / 「接受后经 fork 开出草稿（pack 本体零改）」 |
| 未知类型 | 「未知类型（<type>）—— 批准行为未定义」 |

硬约束：**未知类型必须说未知**，不许回落到通用文案。这与 `lib/precedent-grade.js` 的「等级由产生路径决定，不采信自报」是同一条纪律。

### D3：动作是分发数据，不是分发代码

每个 action 声明它要调的既有端点（例：`POST /api/fleets/:fleetId/decisions/:itemId/approve`）。客户端 `packages/core/src/inbox.ts` 有一个 `runAction(action, payload)`，**就是一次 `http()`**；没有任何车道专属逻辑跑在聚合层。

批量 = `actions.map(a => runAction(a))`，`Promise.allSettled` 收口，产出逐条回执 `{ ok, itemRef, error? }`。这与 `POST /api/fleets/batch` 的既有回执形状同构（部分失败是业务结果，200 + per-item），但**不经服务端**——服务端没有批量端点。

### D4：`detail` 上读面，靠修类型而不是加端点

`web/src/pages/FleetsPage.tsx` 的 `DecisionItem` 补 `itemType: string` 与 `detail: Record<string, unknown> | null`；抽屉和收件箱都渲染 `detail.changes`（摘要）与 `detail.diff`（折进 `<details>`）。服务端零改动——字段早就在响应里。

### D5：评测改自动排队

`propose` 成功后追加一次入队（不是同步 await，避免 propose 请求变成分钟级）：写入既有候选 store 的 `unevaluated` 态并登记一个待评测标记；评测 runner 沿用既有 `runSkillEval` / persona 对应函数与既有预算门。

**为什么不改成「落库时同步评测」**：评测是几分钟的双臂模型调用，同步会把 propose 变成一个会超时的工具调用，且 agent 回合会被它拖住。排队 + 既有预算门是已存在的机制，只是把触发者从「人点」换成「落库」。

人保留一个「重跑」按钮（失败重试与证据过期的出口）。

### D6：三端共享一个读模型，呈现各自降级

- `packages/core/src/inbox.ts`（新）：类型 + `fetchInbox()` + `runAction()` + `groupByLane()` + 批量回执收口。纯逻辑 + 注入传输，与 `voice-recorder.ts` 同一分层。
- web：新页 `/inbox`（两个页签 + 车道分组 + 展开证据），侧栏加 standalone 入口 `inbox`（registry 顺序放在 `chat` 之前 → 渲染在最上）。
- app（Expo）：`(tabs)/inbox.tsx` 新 tab，用同一 `fetchInbox`；diff 以文本呈现。
- miniapp（Taro）：`pages/inbox/index`，入口放 chat 页头部或历史抽屉（小程序当前无 tabBar，不新增 tabBar——那是壳的改版，属另一件事）。
- 能力自报：`/api/config` 的 `capabilities` 增加 `ownerInbox: true`。客户端据此判定；未自报 = 老实例 → 诚实缺席。

### D7：计数口径统一到 owner

三处都改用 `countOwnerOpenDecisions`（`fleets.js` 的 `GET /:id` 与 `GET /:id/decisions` 的 `openCount`）。deputy 的数字仍在响应的 `deputyOpenCount` 与常务岗视图里。收件箱徽标直接用 `/api/inbox` 的 `counts.waiting`（它本身只含 owner 路由）。

### D8：导航条目是 standalone，不是第五个 family

`sidebar-nav-families` 的「恰好四个 family」是既有承诺，且 inbox 是一个不属于任何工作族的中枢入口（与 chat / tasks 同类）。registry 顺序把 `inbox` 放在 `NAV_SURFACES` 首位 → 工厂预设渲染在最上。这需要同时改 `app-navigation`（计数从十二/十三变十三/十四）与 `sidebar-nav-families`（standalone 集合从两个变三个）。

## Risks / Trade-offs

- **[聚合端点成为性能热点]** → 每次读取都是七条既有查询的串行扇出。缓解：每车道设独立超时（默认 2s），超时即该车道降级；不缓存（`sampledAt` 让客户端知道新鲜度）；允许客户端按 `?lanes=` 只取需要的车道。
- **[车道语义在聚合层被错误归并]** → 例：把 `deputy-triage` 的事项当「等你」列出，或把 expired 计进徽标。缓解：`classify()` 是纯函数并对每条车道有显式用例（含 triage、expired、member-deleted 三个边界），由 `node --test` 钉住。
- **[后果文本与真实行为漂移]** → 后果文本是文案，回调是代码，两者会分叉。缓解：文本由回调读取的同一组字段派生（D2 的表格逐行绑定源字段）；未知类型必须说未知；`config-change` / `carrier-change` 各有一条用例把「文本里提到的字段」与「回调读的字段」对齐。
- **[自动评测放大成本]** → 候选变多时模型调用变多。缓解：复用既有每人日预算与去重闸，超预算保持「未评测（超预算）」；不新增第二个预算体系。
- **[三端漂移]** → 三端各画一套界面就会各说各话。缓解：读模型与动作分发在 `packages/core` 单一实现，三端只做渲染；后果文本由服务端给，客户端不自行推导。
- **[导航计数变更破坏既有预设/测试]** → 十二/十三 → 十三/十四的既有断言会红。缓解：这是规格变更的应有之义，相关用例随 delta 同步更新；`FACTORY_PRESETS` 从 `NAV_SURFACES` 派生，无需手改。

## Migration Plan

1. 服务端先上（`GET /api/inbox` + `capabilities.ownerInbox` + 计数口径修正 + 评测入队）。此时无客户端消费，行为对现网零变化（除计数修正）。
2. `packages/core` 发布新读模型；三端各自接线（web → app → miniapp）。
3. `/tuning` 的评测按钮退化为「重跑」；`/fleets` 抽屉保留，但计数改用 owner 口径。
4. 回滚：删掉客户端入口即可（聚合端点无副作用，留着也无害）；评测入队可经一个环境变量关回人工触发。

## Open Questions

- 团队调用授权的 action 是否允许在收件箱里直接授予（现在只有「授予一个 caller」这一种动作，语义上是授权不是裁定）？—— 可先只读呈现，后续按实际使用决定。
- 小程序待办入口的落点（chat 页头部 / 历史抽屉 / 新 tabBar）—— 取决于小程序壳的改版计划，不阻塞本次实现（默认放历史抽屉，与「指挥台」同路）。
