# pack-tool-name-coverage Specification

## Purpose
让「包声明的工具名必须真存在」这道判据覆盖它声称的全仓人口：能定位源码的服务必须真核，不可核的必须有声明豁免，未核比例超限判红，且闸自己断言求值域与其名称一致。

## Requirements

### Requirement: 可核来源必须真核

对每一个在包清单里被引用的服务引用，若其源码在本工作区内可定位，闸 SHALL 真核其工具名是否存在。MUST NOT 因"该服务不在手工映射表里"而计入未核——映射 MUST 由可推导的信息生成（`workspace-inventory.json` + 各 `fd-*/tool-surface.json`），而不是一份手写的短表。

#### Scenario: 表外但可定位的服务

- **WHEN** 一个包引用了某 `fd-*` 服务，其源码在本工作区存在
- **THEN** 该服务声明的工具名被真核（不是"未映射，未核"）

#### Scenario: 推导来源可见性

- **WHEN** 某 registry 能从 `workspace-inventory.json` + `tool-surface.json` 推导出源码位置
- **THEN** 闸输出 `映射：<registry> → <repo>/<path>` 并在核查中包含该 registry

#### Scenario: 名字不存在必须红

- **WHEN** 某包声明了一个在该服务源码里不存在的工具名
- **THEN** 闸判红并点名该包、服务与工具名

### Requirement: 不可核来源必须有声明豁免

确实无法定位源码的服务引用 SHALL 记入一份豁免清单（`fleet-packs/tooling/tool-name-exemptions.json`），每条给出豁免理由与复核期限（`review_by`）；未登记豁免的不可核引用 MUST 计入失败，MUST NOT 静默归入"未核"。

#### Scenario: 未登记豁免

- **WHEN** 某服务引用无法定位源码且未在豁免清单登记
- **THEN** 闸判红并点名该包与该服务

#### Scenario: 已登记豁免

- **WHEN** 该引用在豁免清单有理由与复核期限
- **THEN** 计入"已声明未核"，不判红，但从覆盖统计里扣除并可见

#### Scenario: 豁免过期

- **WHEN** 豁免清单中某条目的 `review_by` 日期已过
- **THEN** 闸视同未登记，判红并提示需复核

### Requirement: 未核比例有上限

闸 SHALL 计算未核文件（含 spine 投影降级）占人口的比例：`未核率 = (未核文件 + 降级文件) / 人口`。超过显式上限（首版 0.10，可 CLI 覆盖）时 MUST 判红并列出未核清单，MUST NOT 只在尾行告警而不改变退出码。

#### Scenario: 未核过半

- **WHEN** 人口 78 份而 25 份降级 + 46 份未核（远超上限）
- **THEN** 闸判红并给出该比例

#### Scenario: 未核为零

- **WHEN** 全部人口都被真核或已声明豁免
- **THEN** 不触发该上限

#### Scenario: 上限可配置

- **WHEN** CLI 传入 `--max-unverified-rate 0.05`
- **THEN** 判红阈值随之收紧

### Requirement: 判据自证求值域

闸 SHALL 在输出中给出「人口 / 已核 / 已声明豁免 / 未核」四个数，并断言「已核 + 已声明豁免」覆盖了它名称所声称的范围；不一致时 MUST 判红。

#### Scenario: 域一致

- **WHEN** 已核加已声明豁免等于人口
- **THEN** 输出一行域自证结论，不额外报警

#### Scenario: 域被收窄

- **WHEN** 有未核且未声明豁免
- **THEN** 域自证判红并点名差额

#### Scenario: 输出格式固定

- **WHEN** 闸结束
- **THEN** 输出 `域自证：人口 N = 已核 X + 已声明豁免 Y + 未核 Z` 并以 ✅/❌ 标记一致性
