# Design

## Context

- `miniapp/src/pagesets/`：`registry.ts`（10 个页集，含 ue/se/sp/cp/ops/entry + 4 AI 页集）、`authorize.ts`（fail-closed 可见性）、`guard.tsx`（`useVisiblePagesets`/`PagesetGate`）、`mounting.ts`（注册↔落盘一致性）。
- 实测：`useVisiblePagesets` 只在 `ue/se/sp/cp/home` 内部页使用——**没有任何 drawer / chat 组件调用它**，所以外部无门户。`ops`/`entry` 的 home 连内部引用都缺。
- `mounting.ts` 的 `DEFAULT_SURFACES = ["ue","se","sp","cp"]`；`mounting.test.mjs` 传入含 `ops`/`entry` 的完整列表，故测试绿而闸在默认调用处漏两套。
- `erp-pageset-hosting` spec 已要求「入口据此渲染」，但归档 change 的验收只到组件/单测层，未验真实入口。

## Goals / Non-Goals

**Goals:**
- 登录后能从真实入口（drawer 或 chat 首页）点到被授权页集的首页。
- 未授权页集无入口、直入被拦（沿用既有 fail-closed）。
- 挂载闸的求值域从注册表推导，覆盖全部页集，并输出其域。

**Non-Goals:**
- 不改页集内部业务逻辑/确认门。
- 不与 `ship-miniprogram-inside-wechat-limit` 的「注册页入站导航串」闸重复（那条是产物级 reachability；本条是授权感知的真实入口渲染）。两者互补，顺序见 D3。
- 不做页集「首页之首页」的多层 IA；最小 = 在现有 drawer 加一个「业务台」组或 chat 首页加网格。

## Decisions

### D1. 门户渲染点选 drawer（而非 chat 首页网格）

`HistoryDrawer.tsx` 已有一组组（资源/智语/待办/指挥台/定时），最省的做法是加一个「业务台」组，遍历 `useVisiblePagesets()` 渲染每个页集一个入口按钮，`onClick → Taro.navigateTo({url: "/" + ps.homePath})`。选 drawer 而非 chat 首页网格：drawer 已是既有导航集散地、改动面小、不碰 chat 首页布局与既有 welcome 测试。**备选**：chat 首页网格——更显眼但牵动 welcome 布局与其现有测试；若产品希望首页直达，可后续加一个网格作为第二入口，但首版 drawer 足够满足「入口据此渲染」。

### D2. mounting 闸求值域从 registry 推导

`DEFAULT_SURFACES` 删除，改为 `surfaces = pagesets.map(ps => surfaceOf(ps.homePath))`（从 `homePath` 的 `pages/<surface>/...` 取 surface），并去重排序；`checkMounting` 返回的问题清单里附带一行「checked surfaces: [...]」供核对。`mounting.test.mjs` 改成同时断言「求值域含 ops/entry」与「漏一个 surface 会红」。

### D3. 与 ship-miniprogram 的落地顺序

先落本条（补真实入口 + 修 mounting 域），再落 `ship-miniprogram-inside-wechat-limit` 的「全注册页入站导航」闸——因为后者靠扫描产物里的导航串判定「有入站」，需要前者的真实入口先存在，否则会把本来无入口的页判红。两条 change 的 tasks 里都写明这个顺序依赖。

## Risks / Trade-offs

- **授权 fail-closed 误伤**：drawer 渲染入口依赖 `useVisiblePagesets()` 的授权读面；若登录早期授权未就绪，入口会先空后填。缓解：沿用 guard 的 `status`（loading/ready/error），loading 时 drawer 组显示占位不显空单。
- **drawer 组变长**：6 个页集入口 + 既有组，drawer 变长。缓解：业务台组默认折叠或分期；首版 6 个按钮可接受。
- **域推导的边界**：从 `homePath` 取 surface 依赖路径规范（`pages/<surface>/...`）。缓解：若某页集 homePath 不符规范，闸报「无法推导 surface」而非静默跳过。
