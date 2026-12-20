# data-ontology-evidence Specification

## Purpose
TBD - created by archiving change data-ontology-story-evidence. Update Purpose after archive.

## Requirements

### Requirement: 数据本体故事的验收以既有公开面为证据源

data-ontology 蓝图中 4 条 ready 故事（按域浏览、主键声明、agent 批量读、quickstart）
SHALL 以 `web/public/domains.json` 的条目与 law-bench MCP 的在册声明为验收对象；
证据 MUST 来自对这些真实文件的机器可读断言，MUST NOT 用手写声明冒充通过。

#### Scenario: 域清单可机读断言
- **WHEN** 读取 domains.json 中 id=data-ontology 的条目
- **THEN** status.kind=available 且 entry.kind=web，demo.expected.source 含 law-bench

#### Scenario: 实体声明字段完整
- **WHEN** 抽取该域 demo/units 中的实体声明
- **THEN** 至少一条含 external_key、kind、tier、keys、display_columns

### Requirement: MCP 面匿名必拒（真实鉴权门）

law-bench MCP 的鉴权门 MUST 对匿名请求返回 401/403；票据所谓的「可用」不能由
匿名 200 冒充。

#### Scenario: 匿名请求被拒
- **WHEN** 不带凭据调用 mcp.finddatatech.cloud/law-bench/mcp
- **THEN** 返回 401 或 403（本 change 判据用 curl 断言）
