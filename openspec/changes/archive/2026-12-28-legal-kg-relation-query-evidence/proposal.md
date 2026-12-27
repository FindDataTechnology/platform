---
stories:
  - us-ont-kg-relation-query
---

# data-ontology 法律图谱只读关系查询故事证据：related / citing / overruled_by

## Stories

- us-ont-kg-relation-query

## Why

`us-ont-kg-relation-query`（从图谱里的一个实体出发只读查询 related / citing / overruled_by，并按 as_of 过滤失效边）已是 ready，但 `links.changes` 为空、也无任何 change 在 `acceptance.yaml` 声明它的 3 条 Given/When/Then 场景——蓝图无法把它判成 verified。

实现不在本仓：它在 fd-text-core `de5be63`（2026-12-26 特殊处置落地并部署到 fd-prod，镜像 `ccr.ccs.tencentyun.com/finddata/fd-text-core:sha-de5be63`，记账见 `docs/fix-log.md` 2026-12-26 行）。本仓已有对应声明面：

- `web/public/domains.json` 与 `facet/web/public/domains.json` 的 `data-ontology` 条目：`distinct` / `solves` 写明 fd-text-core MCP 已上 `kg_related` / `kg_citing` / `kg_overruled_by` 三件关系工具（MCP 26 工具，每条带 provenance=1；kg_related 示例 count=4、kg_citing count=2、kg_overruled_by count=1）；
- `market-catalog.json` 的 `fd-text-core` 在册（`https://mcp.finddatatech.cloud/fd-text-core/mcp`，`Authorization: Bearer <your_token>`）。

缺的是把 3 条场景写成可复跑的机器断言探针、冻结本次只读实测回执，并完成 change 侧声明与蓝图侧 `links.changes` 双侧登记。

## What Changes

1. `openspec/changes/legal-kg-relation-query-evidence/evidence/fd-text-core-mcp-2026-12-28.json`：从 fd-prod 的 fd-text-core pod（镜像 sha-de5be63，服务 fd-text-core 4.2.11）经 streamable HTTP MCP（127.0.0.1:8000/mcp）只读实测抓取的 `tools/list`（26 工具）与 17 条 `tools/call` 原始回执（凭证不入回执）；另含注册垂域图缺失分支（NOT_FOUND + missing_graph）在部署镜像内进程经 fastmcp Client + 注入 fake backend（graph_exists=false，只读、零图写入）抓取的错误载荷契约探针。2026-12-27 的原抓取回执未随 pkt-022 合入入库（change 里只有声明没有文件），2026-12-28 收尾归档时从同镜像线上 pod 只读重抓并冻结为本回执（回执 `capture.note` 如实标注）。
2. `scripts/test-legal-kg-relation-stories.mjs`：`us-ont-kg-relation-query` 的 3 条场景判据（关系方向与语义词表、provenance 三元组 + 时效标注契约、as_of 过滤未生效/已失效边、查无此实体空列表、limit<=0/非法 as_of 的 KG_INPUT_INVALID、tools/list 六件 KG 工具、图缺失 NOT_FOUND + missing_graph），每条内置负例自证，并与两份 domains.json 与 market-catalog.json 的声明面互证。
3. `acceptance.yaml`：3 条 dotted 场景声明（`us-ont-kg-relation-query.acc-ont-relq-1/2/3`），target 指向真实探针命令。
4. 蓝图 `product-blueprints/data-ontology.yaml` 的 ready 故事 `us-ont-kg-relation-query` 双侧登记（`links.changes` 挂本 change，版本 11→12；`status` 保持 ready，不手改 verified）。

## 判据口径

- `acc-ont-relq-1`：回执中 `kg_related(故意伤害罪)` 同时含出边（subject=故意伤害罪）与入边（object=故意伤害罪）且覆盖刑法相关事实；`kg_citing(中华人民共和国担保法/中华人民共和国刑法)` 返回的每条事实都满足 object=被查实体且关系/事实命中适用/依据/引用/参照/援引等引用语义词表；`kg_overruled_by(中华人民共和国企业所得税暂行条例实施细则/中华人民共和国婚姻法)` 每条事实满足推翻语义命中或带 invalid_at/expired_at，且同时覆盖「REPEALS/废止」语义分支与「invalid_at」失效窗口分支；所有成功关系查询事实都带 provenance 三元组（source/stable_id/as_of 非空）与 valid_at/invalid_at/expired_at 时效标注；并与两份 domains.json 的 26 工具 / provenance=1 / count=4,2,1 声明及 market-catalog.json 在册互证；谓词负例（空 provenance、缺 as_of、非法时效、只有出边、target 错、无语义命中、无失效窗口）全部判未通。
- `acc-ont-relq-2`：`kg_related(故意伤害罪)` 未过滤 9 条 → `as_of=2010-01-01` 2 条（7 条 valid_at 晚于 as_of 的未生效边被剔除，返回事实逐条满足 valid_at<=as_of<invalid_at）；`kg_related(中华人民共和国婚姻法)` 未过滤 5 条 → `as_of=2022-01-01` 4 条（invalid_at=2021-07-28 的已失效边被剔除、2021-07-28 生效的 REPEALS 保留）、`as_of=2010-01-01` 1 条（2001-2021 有效的 EFFECTIVE 保留、2014+ 未生效边剔除）；查无此实体返回 `ok:true`、`count:0`、`facts:[]` 不报错；三件关系工具 `limit=0` 与非法 as_of 返回 `KG_INPUT_INVALID` 且错误载荷不含 facts/count；负例（混入未生效/已失效边、空集冒充成功、错误载荷混入 facts）全部判未通。
- `acc-ont-relq-3`：回执 `tools/list` 共 26 件且 KG 族恰为六件（kg_search_facts / kg_walk / kg_facts_as_of / kg_related / kg_citing / kg_overruled_by），三件关系工具描述含出边+入边、被引对象、推翻语义、invalid_at/expired_at 口径；图缺失返回 `isError:true` + `NOT_FOUND` + `missing_graph`（gov_v3 / legal_v2 按垂域路由）+ `vertical` + 补建提示，且错误载荷不含 facts/count；未知垂域返回 `NOT_FOUND` 并列出可选垂域；limit<=0 / 非法 as_of 均返回 `KG_INPUT_INVALID`；负例（少一件 KG 工具、工具数不是 26、缺 missing_graph、空集冒充图缺失）全部判未通。

## 证据边界

- 不重实现 fd-text-core、不修改任何图数据：行为证据是从线上 fd-prod pod 只读实测抓取的原始回执（已有请求参数与响应原文，冻结入库供离线复跑断言；2026-12-27 原抓取回执未随 pkt-022 入库，本回执为 2026-12-28 从同镜像 pod 只读重抓，`capture.note` 已注明）。
- 图缺失分支（`missing_graph`）在当前 fd-prod 的 legal_v2 / gov_v3 两张图都已建图，无法在不改数据的前提下经线上路径触发；该分支由部署镜像内进程（同镜像 `fd_text_core`）经 fastmcp Client 注入 `graph_exists=false` 的 fake backend 抓取真实错误载荷，探针元数据如实标注该抓取方式。
- 本仓判据不联网、不接触生产凭据；缺字段、方向反了、语义不命中或空集冒充成功均具名报红（负例自证）。