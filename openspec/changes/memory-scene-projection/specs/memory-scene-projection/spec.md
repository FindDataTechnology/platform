# memory-scene-projection Specification

## Purpose

在某个场景里被推送的那份材料，是这个身份该看到的那一份：按显式清单里的身份与
授权范围从永忆/知库既有页里选取，注明来源；未选身份不猜、未知身份不回落、
越界页一律不返回。

## ADDED Requirements

### Requirement: 场景卡按身份与授权范围投影

系统 MUST 以显式场景卡清单（`scene-card-manifest/1`）声明场景、身份与卡片条目
（条目引用页 id，可选 `visible_to` 身份范围）。已选身份请求卡片时，系统 MUST 逐条复核：
页必须存在且有正文；`visible_to` 存在时 MUST 含该身份；`audience=external` 时页 MUST
已被标记 `external_ok` 且标记未被撤销；不满足的条目 MUST 被排除。被收录的条目 MUST
注明来源与生成时间；被排除的条目 MUST 只保留 `page_id` 与原因，响应体 MUST NOT
出现被排除页的标题或正文。`audience=internal` 时 MUST NOT 受外发标记限制。

#### Scenario: 已选身份只看到该身份的页

- **WHEN** 已选择身份的接收者请求场景卡（`audience=external`）
- **THEN** 只返回 `visible_to` 含该身份且已标 `external_ok`（未撤标）的页，每项带来源与生成时间；
  越界、未标外发、标记已撤、缺页的条目只出现在排除清单里且响应不含其标题/正文

#### Scenario: 内部分享不受外发标记限制

- **WHEN** 同一身份以 `audience=internal` 请求同一场景卡
- **THEN** 未标 `external_ok` 的页按 `visible_to` 正常收录，越界页仍被排除

### Requirement: 不猜身份，通用版本必须显式且标注

未提供身份且未显式请求通用版本时，系统 MUST 拒绝请求并明确要求先选择身份、
列出可选身份，MUST NOT 回落到任何默认身份或返回任何卡片内容。未知身份 MUST 被拒绝
并列出可选身份。仅当请求显式声明取通用版本且清单声明了通用卡时，系统 MUST 返回
标注「通用」的通用卡（`generic: true`），且通用卡里的身份专属条目（带 `visible_to`）
仍 MUST 被排除。

#### Scenario: 未选身份要求先选身份

- **WHEN** 接收者尚未选择身份就请求场景卡
- **THEN** 返回 400 与「请先选择身份」，列出可选身份，响应不含任何卡片内容

#### Scenario: 显式通用版本标注「通用」

- **WHEN** 请求显式带上通用版本标记（`generic=1`）且清单声明了通用卡
- **THEN** 返回 `generic: true`、标签含「通用」的通用卡，`visible_to` 限定条目仍被排除

#### Scenario: 未知身份不回落

- **WHEN** 请求一个清单里不存在的身份
- **THEN** 返回 400 并列出可选身份，不返回其它身份的卡片
