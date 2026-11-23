# Design

## Context

`gateway/packs.js` 的 `coverageBoard({locale})` 已是「逐 latest version 读 manifest → 算覆盖」的形态：

```js
coverageBoard({ locale = "en" } = {}) {
  const rows = db.prepare(`SELECT p.id, v.name, v.manifest FROM packs p JOIN pack_versions v
    ON v.pack_id = p.id AND v.version = (SELECT MAX(version) FROM pack_versions WHERE pack_id = p.id)`).all();
  return rows.map((r) => { ... localeCoverage(manifest, locale) ... });
}
```

`localeCoverage` 的分母是 `orgSurface(manifest)` —— **作者已写的内容**。一个什么显示字段都没写的包，分母只有 `name`/`description`，覆盖 100%。

v2 显示字段的读侧投影在 `displayFromObject()`（同文件 383 行），详情读面在 `get()`。它们都在同一进程、同一条 DB 连接。

## Goals / Non-Goals

**Goals**

- 运营能回答「哪些包没有 promise / outcomes / audience」，并能一条条去催。
- 与 en 覆盖用两套分母，语义不混。

**Non-Goals**

- 不代写、不预填、不生成任何显示字段文本。
- 不降 `pack-display-format` 的门槛，不改任何字段上限。
- 不把「缺口」做成发布闸：已发布的 0 采纳是既成事实，加闸只会让存量包无法再发布。这是运营问题，用可见性解决。

## Decisions

### D1 — 新的 `displayFieldGaps()`，复用同一条 SELECT

```js
displayFieldGaps() {
  // 与 coverageBoard 同一 SELECT（latest version only）
  return rows.map((r) => {
    const manifest = parse(r.manifest);
    const present = DISPLAY_FIELDS.filter((f) => manifest[f] !== undefined);
    return { id, name, present, missing: DISPLAY_FIELDS.filter((f) => manifest[f] === undefined) };
  });
}
```

**为什么复用 SELECT 而不新建查询**：两份对账问的是同一批行（latest version）的同一份 blob。两条查询会在「哪个 version 算 latest」上产生第二处定义。

**为什么 `!== undefined` 而不是 `!== null`**：`pack-display-format` 里这些字段的形状是「缺省 = 不带」；`null` 不是合法值（校验会拒），所以 `undefined`（键不存在）就是「没声明」的唯一形态。用真值判断会把 `identity: {}` 这类合法但空的对象误判成缺失——虽然校验会拒空对象，但判据不该依赖另一个模块的校验强度。

### D2 — 挂在 curation 路由族下，不新建命名空间

`GET /api/packs/curation/display-gaps`，与 `GET /api/packs/curation/coverage` 并列，同样 admin-gated。

理由：运营面（`#/curate`）已经在读 `/api/packs/curation/*`；新建 `/api/display-gaps` 会让运营面的鉴权门出现第二条路径。

### D3 — 前端用既有表格 + filter 形态，不新造组件

`CurateView` 已有覆盖度看板的表格、`en n/m` 徽章、gap-only 过滤（`overhaul-facet-shell-ia-and-space D6`）。缺口视图就是同一形态换一个分母：一行一个包，列是六个字段的「有/无」，顶部一排可点的字段过滤。

**为什么不做新组件**：两个视图的交互是同构的（过滤 + 排序 + 行内定位），做出两个形状会让运营在两个视图之间切换时重新学习一遍。

## Risks / Trade-offs

- **[运营误以为缺口 = 质量差]** → 视图首句写明「这是作者没写的可选字段，不是发布日期的问题」；不把缺口数做成评分或排名。
- **[100 个包的列表很长]** → 默认按「缺口数降序」，并默认只看有缺口的（实测全部都有缺口，所以默认等于全量；分页沿用 `packPage` 的 50）。
- **[与 coverageBoard 混淆]** → 两个视图的标题必须不同词：覆盖度看板说「译文覆盖率」，缺口视图说「显示字段缺失」。同一页两个百分比却不说明分母，是这一页最容易犯的错。

## Migration Plan

纯新增：一条读路由、一个视图块。无数据迁移、无发布门变更。回滚 = revert。

## Open Questions

- 是否要给作者侧（`#/mine`）也看自己包的缺口——暂不做：作者的编辑面本来就显示这些字段，再列一遍是重复。若之后有「批量补齐」需求，再单开。
