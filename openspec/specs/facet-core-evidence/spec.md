# facet-core-evidence Specification

## Purpose
TBD - created by archiving change facet-core-story-evidence. Update Purpose after archive.

## Requirements

### Requirement: facet-core 故事的验收以仓内真实锚为证据源

facet-core 蓝图的 10 条 ready 故事 SHALL 以仓内真实文件与命令输出为证据对象
（探针 `scripts/test-facet-core-stories.mjs`）；每条场景判据 MUST 可执行且带
负例自证或明确「UI 行为归 browser-steps」的口径说明。能力缺失时 MUST 报红，
MUST NOT 编造绿。

#### Scenario: 零云依赖的静态锚
- **WHEN** 读取 facet/mcp-catalog-local.js
- **THEN** 含 mcp-local/proxy-local 声明且无 *.finddatatech.cloud 硬编码

#### Scenario: 蓝图校验可判
- **WHEN** 运行 check-product-blueprint --strict
- **THEN** 退出 0（ac-pb-1）；无 USES_COMPONENT_UNKNOWN（ac-pb-2）

#### Scenario: 证据桥接有区分度
- **WHEN** 声明引用不存在的故事 id
- **THEN** 校验器非零退出（负例自证）；正例本 change 24 条声明 valid

#### Scenario: 未交付能力如实报红
- **WHEN** 探针判 audit-ledger 插件场景
- **THEN** 插件包不在时 fail（不编绿）
