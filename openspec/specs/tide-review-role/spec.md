# tide-review-role Specification

## Purpose
TBD - created by archiving change redesign-tide-reviewer-role. Update Purpose after archive.

## Requirements

### Requirement: 审核岗三维审查契约

审核岗（`tide-reviewer`）MUST 对实施分支做三个维度的审查：①spec 一致性（实现是否满足 change 的每条 Requirement 与 Scenario，逐条对拍）；②代码质量（按 `ponytail-review` 纪律：每条发现必须带「具体输入或状态 → 错误结果」的复现案例、must-fix / should-fix / nice-to-have 分级、禁止 consider 式空话、按真实负载判断）；③工作区四条硬约束（判据真实数据触发 / 验证链到判定环 / 闭环探针与读者 / 抓数据走平台）。三维任一维给出 block MUST 打回，三维 MUST NOT 互相替代。

#### Scenario: 质量维独立成立

- **WHEN** 一份实现逐条满足 change 的 Requirement/Scenario 且未违反四条硬约束，但存在带复现案例的 must-fix 级缺陷（如空输入崩溃、竞态、吞错）
- **THEN** 审核结论 MUST 为 block，reasons 点名缺陷与复现路径

#### Scenario: 结构维不被质量维替代

- **WHEN** 代码质量无发现，但实现偏离了 change 的某条 Scenario
- **THEN** 审核结论 MUST 为 block，reasons 点名未满足的 Scenario

### Requirement: 审核岗只读工具面

审核岗 MUST 声明 `resources.toolFace = "review"`；物化后的内置工具面 MUST 拒绝 `Edit`/`Write`/`NotebookEdit`/`Bash(git push *)`。声明了 `toolFace` 而目标 harness 不支持设置文件时 MUST fail-loud，MUST NOT 静默降级为全工具面。

#### Scenario: 写操作被拒

- **WHEN** 审核岗回合尝试 `Edit` 或 `Write` 工作树文件
- **THEN** 该调用 MUST 被 harness 的权限面拒绝并记录

### Requirement: 留痕通道必须可达

审核岗的 persona 与 promptTemplate 中承诺的每一次表态 MUST 走真实存在的工具面通道（当前为 fd-memory 的 `memory_write_page`，写 `tide/<wave>/review/<change>` 页，含 verdict 与非空 reasons）；MUST NOT 承诺无生产调用者的函数或路由。`TIDE_ROLE_TOOLS["tide-reviewer"]` 与 pack `resources.mcpTools` MUST 双处声明该通道，缺一处 `validateTideTopology` 判红。

#### Scenario: 只改一处即红

- **WHEN** pack `mcpTools` 声明了 `memory_write_page` 而 topology 的 duty 面未同步（或反之）
- **THEN** `validateTideTopology` MUST 报 `TIDE_ROLE_MCP_TOOLS_WIDEN`（或对向的缺失错误）并点名角色

#### Scenario: 打回必须带理由

- **WHEN** 审核岗给出 block 结论
- **THEN** 落库留痕的 reasons MUST 非空且逐条带证据（文件:行号或复现命令）

### Requirement: 代码审查技能随包分发

审核岗 MUST 携带 `ponytail-review` 与 `ocr-code-review-delegate` 两件内联技能（`provenance.kind = "vendor"`，revision pin 到 40 位 commit，license 为 SPDX id）；`ocr` CLI 在运行环境不可用时，技能正文声明的降级纪律 MUST 生效（按 preview 文件选取纪律逐文件自审，报数标明 `ocr-unavailable`），MUST NOT 以「跑过 ocr」冒充降级执行。

#### Scenario: 溯源完整

- **WHEN** 发布 pack 校验运行 `skillProvenanceErrors`
- **THEN** 两件 vendor 技能各自带 origin/revision/license，零错误

#### Scenario: 降级不可冒充

- **WHEN** 审核岗回合运行在无 `ocr` 的环境且报数中出现 `ocr-unavailable`
- **THEN** 报数 MUST 同时给出逐文件自审的依据（文件清单与发现），MUST NOT 声称执行了 ocr 管线
