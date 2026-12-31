# content-naming-discipline Specification

## Purpose

把统一口径变成一台会响的机器：按句扫描对外文案，旧口径逐句点名并给出合规替代；
全部物料按新口径改写后退出码 0；检查器自带必红负例，证明它自己没有失灵。

## ADDED Requirements

### Requirement: 旧口径逐句点名并给出合规替代

`evaluateNaming(text,{source})` MUST 按 `NAMING_RULES`（规则版本 1）逐句扫描，
至少覆盖：封闭式「六大领域都有现成（的）方案」（`six_domains_closed_claim`）、`CLAUDE.md`（`claude_md_filename`）、
`SQLite`/`TIDE_DB`/`~/.facet/tide.db`（`sqlite_legacy`）、`BDD`/`SDD` 作总纲（`sdd_bdd_as_umbrella`）、
`全球第一`（`global_first_claim`）、内部模型侧术语（`internal_model_terms`）。
每条违规 MUST 带规则名、字面、行号、原句与合规替代表述。句中带「不要/避免/不再/不写/不对外/旧口径」等
说明性否定语的引用 MUST NOT 被判违规。

#### Scenario: A1 文案写了「六大领域都有现成的方案」

- **WHEN** 一份对外文案写「电商、ERP、交易、内容、客服、数据六大领域都有现成的方案」
- **THEN** CLI（`scripts/check-content-naming.mjs --dir <目录>`）退出码 1，点名该文件与行号、原句，并给出合规替代「千面 FACET 提供数百个 Ability、角色和 Pack，覆盖电商、ERP、交易、内容、客服、数据等领域」

### Requirement: 干净文案退出码 0 且检查器自带必红负例

全部物料按新口径改写后 `checkNamingFiles` / CLI MUST 返回 `pass` 且退出码 0。
检查器 MUST 内置脏样本 `NAMING_SELF_TEST_SAMPLE`，`runNamingSelfTest()` / `--self-test` MUST 在自带样本上
命中预期规则（`six_domains_closed_claim`）才报 `self_test: "pass"`，否则 MUST 抛 `NAMING_SELF_TEST_DID_NOT_FIRE`。

#### Scenario: A2 改干净的物料与自带负例

- **WHEN** 物料按新口径改写后跑口径检查，并跑 `--self-test`
- **THEN** 口径检查 `result=PASS`、退出码 0；`--self-test` 输出 `self_test=pass fired_rule=six_domains_closed_claim`
