# 实施决策与偏离（story-driven-blueprint）

设计层的决定见 `design.md` D1–D6。这里只记**实施时新出现、或者偏离了 tasks 原文**的决定，
每条都写了为什么、影响面、以及谁来复核。

## D-a `STORY_RELATION_CUTOFF = "2026-12-12"`（合同落地次日，不是当天）

`lib/blueprint-rules.js` 的常量。原因：本 change 自身创建于 2026-12-11，同一天在途 change
已有 16 个（`openspec/changes/*/.openspec.yaml` 里 `created:` 为 2026-12-11 的计数），全仓
在途共 61 个。若 cutoff 取当天，这 16 个 change 会在一夜之间全部「未登记故事」判红，
等于用新合同追溯判死历史工作。

处理：

- cutoff **之前**创建的 change 记为 `legacy`：只出 `LEGACY_STORY_UNDECLARED` **警告**；
- `--strict` 只把非 legacy 的 `warn` 升级成红（`check()` 里 `warnings.filter(w => !w.legacy)`），
  legacy 警告永远不升级；
- 合同的判据是「**新建** change 必须登记」，所以 cutoff 定在落地次日正好等于「从下一个 change 起」。

证据：`scripts/check-product-blueprint.mjs changes --strict` 在真实仓上 exit 0（61 个在途 change
全部 legacy），`lib/blueprint-rules.test.js` 的 legacy 用例钉住「legacy 不判红」。

**需主理人确认**：这是实施岗自定的口径，日期若要与 change 的 `created` 精确对齐可调一个常量。

## D-b 路由用 `/product-blueprints`，不是 tasks 里写的 `/blueprints`

`web/src/App.tsx` 早就把 `/blueprints` 给了 **Studio 团队蓝图**：
`<Route path="/blueprints" element={<StudioRouteRedirect params={{ from: "blueprint" }} />} />`
（Studio workspace 草稿的跳转，与产品蓝图是两个对象，见 `product-blueprints/README.md` 的对照表）。
抢同一个路径会把已有的 Studio 入口打断，所以产品蓝图用与目录同名的 `/product-blueprints`。

影响：`web/src/App.tsx:574` 一行 Route + `:107` 一行 lazy import。**需主理人确认**路径命名。

## D-c 页面落 `web/src/pages/`，不是 `facet/web/src/`（tasks 6.1 的原文如此）

事实：`facet/web` 是独立 Vite 应用，`package.json` 不依赖 `@finddatatechnology/facet-components`，
`facet/web/src` 里 grep 不到任何 Route 或 facet-components 用法 —— 在那里加页等于**绕过范式层**
手搓一套组件，正好违背 6.1 的验收（「组件全部来自 facet-components」）。

真正吃 facet-components 的是 `web/src/`：`web/src/pages/TideBoardPage.tsx` 已经在用
`DashboardGrid / KPIRow / DataTable / FilterBar / EmptyState / ErrorState / LoadingState`。
所以新页落 `web/src/pages/BlueprintsPage.tsx`，与 `TideBoardPage` 同构。

`lib/story-verdict.js` 是纯 ESM、零依赖，浏览器可直接 import；`web/tsconfig.json` 是
`allowJs: false` + `strict`，所以补了 `lib/story-verdict.d.ts` —— 与既有的
`lib/object-kinds.d.ts`（`web/src/lib/object-links.ts` 消费）完全同一个先例。

## D-d 数据源是「CLI 产出的同源快照」，不是新 server 端点

tasks 6.2 允许「经 facet API，或本地 YAML + 台账实时计算」。实施选后者的一种变体：

- `tide blueprint board --out web/public/blueprint-board.json` 生成**聚合器原始输出**；
- 页面 `fetch("/blueprint-board.json")`，只做筛选与渲染，**不重算** verdict/KPI。

这样「页面数字 = CLI 数字」是构造性成立的（同一份 JSON），而不是靠两处实现碰巧一致。
代价是快照会旧：页面把 `generatedAt` 印在表格工具条上，旧数据不会伪装成实时。

为什么不在 server 加端点：`server/routes/misc.js` 的 `/api/config` 只暴露 `tideBoardUrl`，
加 `blueprintBoardUrl` 要同时改 `web/src/lib/app-config-store.ts`，两处都不在本 change 的文件
白名单内 —— 属越界，报回调度岗。若主理人要实时 API，建议另立 change 同时改这三处。

404 的处理是**诚实**的：先于空态判定 `not_connected`（「还没发布快照」），不是「0 条故事」。

## D-e 证据有效性两条路径（避免自证循环）

早前实现里读取证据时会用**当前**蓝图补 `criteriaHash`，导致任何证据都能匹配 —— 已删除。现在的规则：

1. **显式盖章**（sidecar probe 用）：产出方跑 `stampEvidence()` 把当时的判据 hash 冻结进证据，
   读取时哈希不等 → 过期。改 then 就精确失效到那一条场景。
2. **时间序**（gate acceptance 用）：gate 只留 `at` 时间戳，不知道判据原文；规则是
   `at >= 蓝图.updated` 才算数。这只能证明「跑的时候判据长这样」，所以 gate 证据是**整版失效**
   —— 改任何一条 then 并抬 `updated`，旧的 gate 证据全部不再算数。

两种证据都缺 → 场景未覆盖 → 故事最多 `ready`。`unknown` 永远不算 `pass`。

## D-f 页面不引 i18n key

`scripts/check-locales.js` 要求 5 个 locale 的键集完全一致，动 locale 文件不在白名单。
沿用 `web/src/pages/FacetComponentsSentinel.tsx` 的先例：页面内写中文字面量。
后续若要国际化，一次性把这页的字符串抽 key 即可。

## D-g 归档留给主理人

`spec-driven` 的实施岗纪律是「不改 `openspec/specs/`，走 sync/archive 通道」，且本轮规则禁止
`git commit`。所以本 change 只跑 `openspec validate --strict` 并勾掉除归档外的任务；
`openspec archive` 与主 specs 的四个新能力由主理人合并后执行（归档前先备份 `openspec/specs`）。

## D-h `storyVerdict` 的入参合并成 options 对象

tasks 4.1 写的是 `storyVerdict(story, changes, tasks, evidence)`；实现是
`storyVerdict(story, { changes, tasks, evidence, criteriaUpdatedAt })`。原因：判据时间
`criteriaUpdatedAt` 也要进来（gate 证据要跟蓝图 `updated` 比），四个位置参数再加一个会变成
没法读的调用点；options 对象让「谁传了什么」在调用点自解释。

语义与 tasks 一字不差：verified = 关联 change 全 pass ∧ 场景全有证据；blocked = 任一 change fail；
其余 ready（含证据缺）。`server/tide-gate.js` 零 diff —— 4.x 是新模块，不是改 gate。
