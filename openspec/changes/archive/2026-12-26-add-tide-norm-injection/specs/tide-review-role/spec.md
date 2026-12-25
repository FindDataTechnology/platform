# Delta: tide-review-role

## Purpose

「tide 的机制里缺一个规范的机制，包括技术规范和词汇规范——grilling 是有的， 我们的系统（CONTEXT.md 语言节 / constraints / AGENTS.md）也有，但 tide 不是默认有。」

## RENAMED Requirements

- FROM: `### Requirement: 审核岗三维审查契约`
- TO: `### Requirement: 审核岗四维审查契约`

## MODIFIED Requirements

### Requirement: 审核岗四维审查契约

审核岗（`tide-reviewer`）MUST 对实施分支做四个维度的审查：①spec 一致性（实现是否满足 change 的每条 Requirement 与 Scenario，逐条对拍）；②代码质量（按 `ponytail-review` 纪律：每条发现必须带「具体输入或状态 → 错误结果」的复现案例、must-fix / should-fix / nice-to-have 分级、禁止 consider 式空话、按真实负载判断）；③工作区**五条**硬约束（判据真实数据触发 / 验证链到判定环 / 闭环探针与读者 / 抓数据走平台 / 单子项目任务，五条以 `finddata/constraints/*.md` 的实有文件为准——`subproject-task` 后加，此前 persona 写「四条」已漂）；④词汇（新增：变更进入用户可见文案、日志、UI 标签、文档与 report_status 槽位名的词 MUST 与根 `CONTEXT.md`「品牌与公开面」Language 节或 `paas-tide/CONTEXT.md` Language 节的正名一致，MUST NOT 使用其 `_Avoid_` 反名，未收录新词 MUST 在 reasons 里点名并建议补词条而不是自造）。四维任一维给出 block MUST 打回，四维 MUST NOT 互相替代。

#### Scenario: 质量维独立成立

- **WHEN** 一份实现逐条满足 change 的 Requirement/Scenario 且未违反五条硬约束，但存在带复现案例的 must-fix 级缺陷（如空输入崩溃、竞态、吞错）
- **THEN** 审核结论 MUST 为 block，reasons 点名缺陷与复现路径

#### Scenario: 结构维不被质量维替代

- **WHEN** 代码质量无发现，但实现偏离了 change 的某条 Scenario
- **THEN** 审核结论 MUST 为 block，reasons 点名未满足的 Scenario

#### Scenario: 词汇维独立成立

- **WHEN** 实现逻辑与结构均满足，但新增的用户可见文案用了 `CONTEXT.md` 标注为 `_Avoid_` 的反名（例：把「集群主人」写成「管理员」，或把「功能集」写成「插件包」）
- **THEN** 审核结论 MUST 为 block，reasons 点名文件:行号、错误词与正确正名

#### Scenario: 约束条数以真实文件为准

- **WHEN** 审核岗 persona 或 fleet 成员 `promptTemplate` 中的「N 条硬约束」与 `finddata/constraints/*.md` 实有文件数不一致
- **THEN** `node scripts/check-tide-norm-drift.mjs` MUST 判红并点名两个数字；一致时 MUST 退出 0
