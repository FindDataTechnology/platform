# Design：健康方向样板

## 为什么是 CQL

| 备选 | 判断 |
|---|---|
| 自己写临床规则判断 | 违反 INV-8：临床基线在行业里已有标准与参考实现，自写等于自造基准 |
| 直接接机构 EHR / BI 报表 | 需要机构授权与数据，样板无法在十分钟内跑起来 |
| **CQL + cql-execution** | HL7 标准 + CQFramework 官方 JS 实现，npm 可装、Node 可跑、无需 JDK；规则以 ELM 承载可版本化 |

代价：JS 参考实现的数值精度受 JS `Number` 限制（引擎自述），且 Simple 模型不是真实临床数据模型。两者都写进 `metrics.yaml` 的 caveat，不隐藏。

## 三态语义（本样板的重点）

| 输入 | 结果 | 理由 |
|---|---|---|
| 全队列判词与手算基准逐条一致 | pass | cohort_match |
| 任一患者判词与基准相反 | fail | cohort_mismatch（指到具体患者） |
| 有患者拿不到判词（缺出生日期） | undetermined | evidence_incomplete —— 「不知道」不是「不符合」 |
| 找不到引擎 / 引擎指到空目录 | undetermined | no_verifier，且**不回退**到别的引擎 |

第三条是本方向最容易被糊掉的地方：把 unknown 折成 false，指标会看起来「更严格」，实际是系统性偏差。

## 外部基准不来自引擎

`expected.json` 的期望值是按 2023-01-01 周岁手算写死的，不是跑完引擎再回填。
否则「引擎说什么就是什么」，这道门就只是复述。

## 引擎解析顺序

`CQL_EXECUTION_DIR`（显式）→ 样板自带 `node_modules` → 仓根 `node_modules`。
**显式给了就必须是引擎**，指到空目录时直接 `no_verifier`：否则「指着空目录也能 pass」会让环境受限被吞掉。

## 兼容与迁移

`check.mjs` 不 import 判定核，保持可单目录拷走；接 FHIR 时只换 `PatientSource`（`cql-exec-fhir`），证据形态与判据不变。
