# Tasks — add-market-card-connector-signal

> 两个实现决定（已定，不必再选）：
> ① **只数非 optional**：`optional: true` 的绑定部署期不铸、分身也用不了，算进「需要接通」就是向客户承诺
> 一件不会发生的事。这与 `mintableBindings()` 的 `!row.optional && status === "satisfied"` 同源。
> ② **`optional` 键缺省即视为必需**：SQL 侧写成 `json_extract(value,'$.optional') IS NOT 1`
> （不是 `= 0`）——老包可能不写这个键，缺省语义就是「必需」，写成 `= 0` 会把它们静默漏掉。

## 1. 列表读面（投影）

- [ ] 1.1 `gateway/packs.js` 的列表 SQL（与 `skill_count` / `mcp_count` 同一段）加两列：
  `json_array_length(v.manifest, '$.connector_bindings') AS binding_count` 与
  `(SELECT COUNT(*) FROM json_each(v.manifest, '$.connector_bindings') b WHERE json_extract(b.value,'$.optional') IS NOT 1) AS binding_required_count`。
  验证：直接在库上跑同一段 SQL，对三个已上架 connector pack 应得 `5/2`、`2/0`、`2/0`。
- [ ] 1.2 投影（`packSummary` 里与 `skillCount` 相邻处）加两个键，沿用既有一致性写法
  （`version.x !== undefined && version.x !== null` 才出现，缺席即未知）：
  `connectorBindingCount`、`connectorRequiredCount`。
  验证：`GET /api/packs/:id`（详情）与列表条目对比——只有列表该多这两个键；不 SELECT 的调用方（如内部投影）响应逐字节不变。
- [ ] 1.3 `web/src/lib/packs-api.ts` 的列表条目类型补这两个可选字段（`?`，缺席合法）。

## 2. 卡片

- [ ] 2.1 市场卡片的「可得信号」槽位增加一段「外部系统 N」，只读 `connectorRequiredCount`；
  `> 0` 才渲染，`0` 或键缺席都不出这一段（与「未知计数省略」同一套条件）。
  验证：`/api/packs?pageSize=100` 下三个 connector pack —— 仓配分销显示 2，另两个不显示。
- [ ] 2.2 五语言键一次做齐（`en` / `es` / `fr` / `ja` / `zh-CN`），键名与既有可得信号同族
  （如 `packs.card.connectorRequired`）。验证：`npm run check:locales` 五语言 OK。

## 3. 验证

- [ ] 3.1 投影用例（`scripts/test-*.mjs`，node:test）：三条——
  (a) 有绑定的 manifest ⇒ 两个计数按 `2 必需 / 5 全部` 出现；
  (b) 全 optional ⇒ `connectorRequiredCount === 0` 且**键仍在**（真实 0 与"未知"必须能分开）；
  (c) 调用方没投影该列 ⇒ 两个键都不出现（不是 0）。
  **先证明能红**：把 `IS NOT 1` 改成 `= 0`，(b)/(c) 里至少一条必须变红。
- [ ] 3.2 渲染用例：esbuild 打包卡片组件 + `react-dom/server` 出 HTML，断言必需数 → 出现「外部系统 2」、
  optional-only → 整段不存在、键缺席 → 整段不存在。**先证明能红**：把 `> 0` 判断去掉，
  两条「不出现」的断言必须变红。
- [ ] 3.3 `npm run lint`、`npm --prefix web run typecheck`、`openspec validate add-market-card-connector-signal --strict` 全过。

## 4. 上产后（另起，不在本变更内）

- [ ] 4.1 这是 `facet` 进程的读面（`FACET_BASE_URL` 在役时 `/api/packs/*` 归 facet），
  所以**必须走 facet 的滚版**才生效；判据＝线上 `GET /api/packs` 的 connector pack 条目带上
  `connectorRequiredCount`，且卡片上仓配分销显示 2、另两个不显示。
