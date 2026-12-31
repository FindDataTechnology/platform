# content-template-instantiation Specification

## Purpose

让「换一个主题只改槽位数据」成为可执行、可验收的实例化：模板库 `promo-template/1` 定义五个模板的
时长与比例；新主题槽位齐备才产出 `promo-instantiation/1` 计划（五个模板 + 两档封面），
缺任一必填槽位就点名并中止，不产出半成品。

## ADDED Requirements

### Requirement: 一次实例化产出五模板与两档封面，时长比例符合清单

`instantiatePromoTopic({manifest, topic})` 在校验通过后 MUST 返回 `promo-instantiation/1` 计划：
`artifacts` 覆盖清单里全部模板（T01 钩子 9s 9:16、T02 预热 15s 9:16、T03 纯口播 15s audio-only/9:16/16:9、
T04 标准片 30s 9:16/16:9、T05 结尾卡 5s 16:9/9:16），每个条目的 `duration_sec` 与 `aspect_ratios`
MUST 取自并等于清单；`covers` MUST 含 3:4 与 16:9 两档。`assertPlanMatchesManifest` MUST 复核上述一致性，
不一致抛 `TEMPLATE_PLAN_MISMATCH`。

#### Scenario: A1 新主题槽位齐全执行一次实例化

- **WHEN** 用模板库清单与一份槽位齐全的新主题数据执行实例化（CLI `--manifest --topic --out`）
- **THEN** 产出 T01–T05 五个模板与 `cover-3x4`、`cover-16x9` 两档封面，时长与比例符合清单，CLI 退出码 0 并写出计划 JSON

### Requirement: 槽位缺必填字段即点名并中止，不产半成品

新主题槽位缺任一必填字段（如 `teaser.body_headline` 缺失、示意画面缺「示意」角标）时，
`instantiatePromoTopic` MUST 抛 `TEMPLATE_SLOT_MISSING`，`details.missing[]` 逐条给出 `slot` 与 `field`，
消息 MUST 说明已中止；CLI MUST 退出码 1 且 MUST NOT 写出 `--out` 文件。

#### Scenario: A2 槽位缺必填字段

- **WHEN** 槽位数据缺 `topic.teaser.body_headline` 且 `proof` 为 schematic 但没有「示意」角标，执行实例化
- **THEN** 报 `TEMPLATE_SLOT_MISSING` 并点名 `body（topic.teaser.body_headline）`、`proof（topic.proof.badge）`，中止且不写任何产出文件
