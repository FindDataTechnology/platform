# 01 · 项目一页纸

> 槽位：① 项目一页纸 ｜ rev: 1 ｜ 更新：2026-12-28 ｜ 状态：draft
> 领域 `data-ontology`（数据本体（ontology / legal KG） · 识律 Lex）｜ 项目 `data-ontology-kg` ｜ canonical domain `data-ontology`
> 产品蓝图 `sources/product-blueprints/data-ontology.yaml`（v12, 2026-12-27）｜ 目录快照 `sources/domains.json#data-ontology`（2026-12-26T21:35:20+00:00）

## 一句话定位
**数据本体 · 法律 KG 与域控制台**：知识图谱团队与数据工程用一套机读本体声明说清「有哪些域、哪些实体、每个实体的主键与显示列」， 法律 KG 与数据本体在同一台域控制台上可查，声明可直接拿去建图，而不是在多个系统里对字段。

- 目录定位：数据本体与法律 KG：实体、关系与引证可机读查询
- 差异化：唯一把领域、实体、关系声明为机读本体、主键与显示列可直接建图，并把法律域 KG 只读关系查询（related / citing / overruled_by）上到 MCP 工具面的方案。

## 为什么做（Problem）
数据到了实体与关系层就没有统一说法：同一个实体在不同系统里字段不同、主键不同，机器读不出 它是什么（web/public/domains.json:395）。这条线今天已登记在 web/public/domains.json:374-620： 控制台在 lawbench（:383-388，需登录 :389），MCP 面以 law-bench 出 domain_list / domain_units （market-annotations.json:16227、:16389），能力轴 ontology 同时被 bench 与 data-ontology 使用 （web/public/domains.json:4554-4573）。但这些只是登记面，没有一份产品蓝图回答「为什么造、给谁、 做成什么样、明确不做什么」，也没有可逐条判的验收场景——正是本蓝图要补的缺口。

- 目录口径：数据到了实体与关系层就没有统一说法：同一个实体在不同系统里字段不同、主键不同，机器读不出它是什么。

## 给谁做（Roles）
| 角色 | 想要什么 |
|---|---|
| 知识图谱团队 | 拿到带主键与显示列的实体声明就能建图，不用逐个系统问字段 |
| 数据工程 | 同一实体在各系统用同一个 external_key 与主键，跨源对齐时有唯一说法 |
| AI agent | 经 MCP 批量读域与实体声明，不依赖控制台 UI |
| 数据本体维护者 | 看到每个单元的机器判定，并按 silver/gold 边界升格（gold 需人签） |

- 适合：知识图谱团队；需要该领域结果而非通用聊天的人
- 不适合：只需要通用聊天的人；要求平台替代专业判断的人

## 做成什么样（Outcomes）

### 产品蓝图判据

- **O1** 领域、实体与关系以可机读的本体声明提供（web/public/domains.json:397-401）
- **O2** 每个实体带 external_key、kind、tier、keys、display_columns；样例「证券业线监控快照」为 49 行 12 列、主键 (code, metric, period)、显示列 code, name, metric, period（web/public/domains.json:546-550，登记 as_of 2026-11-29）
- **O3** 目标——法律知识图谱与数据本体共用一套域控制台：domain_list 同一清单下同时含 legal-kg 与 data-ontology 实体；今天仓内只有本域登记文案标「domain_list 实测可核」（web/public/domains.json:606-609），没有带日期的 legal-kg 共列回执
- **O4** 单元质量有机器判定，升格有边界：silver 为止可代表 actor 执行，gold 必须人工签名（market-annotations.json:16335-16388）
- **O5** 目标——建图方可直接消费实体声明构图；今天全仓只有登记面的「可直接建图」文案（web/public/domains.json:403）与 demo 样例，没有构图实现证据

### 目录口径

- 领域、实体与关系以可机读的本体声明提供
- 每个实体带主键与显示列，可直接建图
- 法律知识图谱与数据本体共用一套域控制台

## 边界（Out of scope）

- 控制台需登录；没有公开 demo
- 能力边界以实际返回与凭据为准
- 不做数据采集、抓取调度与落库：采集归爬虫平台（site-plaza/capability-domains.json:33-51 的 crawl-platform 边界）
- 不做通用数据取数面：取数与统一语义表归 data-intelligence（site-plaza/capability-domains.json:13-31 的 data-intelligence 边界）
- 不替代专业判断：domains.json 明确「要求平台替代专业判断的人」不在适配人群（web/public/domains.json:424-433）
- 不在本仓实现 law-bench 控制台与 MCP：产品本体在 lawbench.finddatatech.cloud（web/public/domains.json:383-388、:587-593），本仓只登记领域、能力轴与入口

## 关键假设与数字

| 项 | 值 |
|---|---|
| canonical 领域 / 条线 | `data-ontology` · 识律 Lex（`lex`） |
| 可见性 / 状态 / 访问 | public / clickable / auth |
| 入口 | 数据本体控制台（web · https://zhiyantai.finddatatech.cloud/） |
| 蓝图版本 / 更新 | v12 / 2026-12-27（product-blueprint/v1） |
| 蓝图 outcomes / roles / 用户故事 | 5 / 4 / 17 |
| 目录能力面 / included | faces 2（web、gateway_mcp） · MCP 1 |
| 目录 solves 证据 | 3 条（stale 0 条） |
| status.last_verified | 2026-12-26 |
| demo 输入 | 有 prompt |

**关键假设**：本素材包冻结 `sources/domains.json`（快照）与产品蓝图快照，用于人机同读的规划与验收依据；线上实时状态、凭据与入口可用性以源服务实测为准，不把本包当作线上回执。

## 人机同读约定

- **Agent 读**：`index.yaml` → 01/02/03/04/05/06/07/08 的 canonical 文本；路由只看 `index.yaml` 的 `summary/readIf`。
- **人读**：`00-pack-review.html`（单页评审页，含可缩放交付图/能力图）；图/HTML 均由源重建，不可当唯一真源。
- **变更**：改源 → 槽位 rev+1 并登记 `revHistory` → `render-views.mjs` → `check-pack.mjs` → `build-review.mjs`。

## 真源与复跑

```bash
python3 tools/extract_domain_sources.py --check
python3 packs/data-ontology-kg/06-golden-samples/verify-golden.py
node render-views.mjs packs/data-ontology-kg
node build-review.mjs packs/data-ontology-kg
node check-pack.mjs packs/data-ontology-kg
```

来源：`sources/domains.json#data-ontology` · `sources/product-blueprints/data-ontology.yaml`（v12）· sha256 见 `06-golden-samples/source-index.json`。
