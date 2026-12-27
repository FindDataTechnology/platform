# legal-kg-relation-query-evidence Specification

## Purpose
TBD - created by archiving change legal-kg-relation-query-evidence. Update Purpose after archive.

## Requirements

### Requirement: 法律图谱只读关系查询故事的验收以线上只读 MCP 回执与本仓声明面为证据源

data-ontology 蓝图的 `us-ont-kg-relation-query` SHALL 以 change 内冻结的 fd-text-core 线上只读 MCP 回执（`evidence/fd-text-core-mcp-2026-12-28.json`：tools/list 26 工具与 17 条 tools/call 原始响应，含 missing_graph 分支的部署镜像内契约探针）以及 `web/public/domains.json`、`facet/web/public/domains.json`、`market-catalog.json` 的既有声明面为验收对象；判据 MUST 是可离线复跑的机器断言，每条 MUST 含负例自证，不得伪造或重打外部服务。

#### Scenario: kg_related 返回出边+入边，kg_citing 只返回引用语义边，kg_overruled_by 覆盖推翻语义与失效窗口，每条带 provenance 三元组与时效标注

- **WHEN** 运行 `node scripts/test-legal-kg-relation-stories.mjs --story us-ont-kg-relation-query --scenario acc-ont-relq-1`
- **THEN** kg_related(故意伤害罪) 同时含出边与入边并覆盖刑法相关事实；kg_citing(担保法/刑法) 每条事实都满足 object=被查实体且命中适用/依据/引用/参照/援引等语义词表；kg_overruled_by(实施细则/婚姻法) 每条事实满足推翻语义或 invalid_at/expired_at 且两类分支均有覆盖；所有成功关系查询事实带 source/stable_id/as_of 非空三元组与 valid_at/invalid_at/expired_at 时效标注；并与两份 domains.json 的 26 工具 / provenance=1 / count=4,2,1 声明及 market-catalog.json 在册互证；负例谓词全部判未通

#### Scenario: as_of 过滤未生效/已失效边，查无此实体返回空列表，limit<=0 返回 KG_INPUT_INVALID

- **WHEN** 运行 `node scripts/test-legal-kg-relation-stories.mjs --story us-ont-kg-relation-query --scenario acc-ont-relq-2`
- **THEN** 故意伤害罪 related 9→2（未生效 7 条剔除）；婚姻法 related 5→4（失效边剔除）与 5→1（未生效剔除），过滤后每条事实满足 valid_at<=as_of<invalid_at；查无此实体返回 ok:true/count:0/facts:[]；三件关系工具 limit<=0 与非法 as_of 返回 KG_INPUT_INVALID 且错误载荷不含 facts/count；负例（混入未生效/失效边、空集冒充成功、错误载荷混入 facts）均判未通

#### Scenario: tools/list 常驻六件 KG 工具，图缺失返回 NOT_FOUND + missing_graph，校验错误不冒充空结果

- **WHEN** 运行 `node scripts/test-legal-kg-relation-stories.mjs --story us-ont-kg-relation-query --scenario acc-ont-relq-3`
- **THEN** tools/list 共 26 件且 KG 族恰为 kg_search_facts / kg_walk / kg_facts_as_of / kg_related / kg_citing / kg_overruled_by，三件关系工具描述含口径关键词；图缺失返回 isError:true + NOT_FOUND + missing_graph（gov_v3 / legal_v2 按垂域路由）+ vertical + 补建提示且不含 facts/count；未知垂域返回 NOT_FOUND 并列出可选垂域；limit<=0 / 非法 as_of 均 KG_INPUT_INVALID；负例（缺 KG 工具、工具数不符、缺 missing_graph、空集冒充图缺失）均判未通
