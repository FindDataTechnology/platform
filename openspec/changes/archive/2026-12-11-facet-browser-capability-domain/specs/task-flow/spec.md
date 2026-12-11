# Spec Delta

## MODIFIED Requirements

### Requirement: 卡片判据词表接纳便携判据

卡片级判据的 kind 闭集 MUST 在既有 `artifact-exists` / `command-succeeds` / `output-contains` / `llm-judged` / `file-contains` / `exit-code` 之上增加 `browser-steps`，使一张便携卡片能经由浏览器能力域执行一段页面步骤作为判据。新增 kind MUST 走既有校验函数，未知 kind MUST fail closed。

`file-contains` MUST 要求 `target`（文件路径）与 `expect`（子串）；文件读不到时求值 MUST 为 `unknown`，MUST NOT 为 `pass` 或 `fail`。`exit-code` MUST 要求 `expect`；未捕获退出码时求值 MUST 为 `unknown`。

`command-succeeds` 的 `target` MUST 变为可选：便携卡片没有具名 shell 命令时，执行本身就是命令；缺 target 不得被拒绝，也不得改变求值语义（仍读执行成功标志）。

`browser-steps` MUST 要求一个步骤序列（`steps`，非空）与可选 `provider`；求值经谦面浏览器能力域的 A 形态执行，全部步骤满足求值为 `pass`、明确不满足为 `fail`、页面不可达/超时/无可判定证据为 `unknown`。求值为 `unknown` 时 MUST NOT 记为 pass。

#### Scenario: 文件读不到是 unknown

- **WHEN** 一条 `file-contains` 判据指向不存在的文件
- **THEN** 该判据结果为 `unknown`
- **AND** 不被折算成通过

#### Scenario: 便携卡片不带 target 也能通过校验

- **WHEN** 一张卡片的 `command-succeeds` 没有 `target`
- **THEN** 校验通过
- **AND** 求值仍以执行成功标志为准

#### Scenario: browser-steps 在真浏览器上判 pass
- **WHEN** 一条 `browser-steps` 判据的步骤（导航到 X、断言出现 Y）在可用 provider 上全部满足
- **THEN** 该判据求值为 pass，并附当时页面截图作为证据

#### Scenario: 页面不可达求值为 unknown 不记通过
- **WHEN** 一条 `browser-steps` 判据的目标页面不可达或执行超时
- **THEN** 求值为 unknown，该判据不记为通过

#### Scenario: 缺步骤序列 fail closed
- **WHEN** 一条 `browser-steps` 判据没有步骤序列
- **THEN** 校验失败（未知/非法形状），不进入执行
