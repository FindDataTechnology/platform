# add-skill-prompt-budget — spec delta

## ADDED Requirements

### Requirement: 提示词预算按技能边界确定性裁剪

系统 SHALL 提供纯函数 `budgetSkillPrompt({ persona, skills, budgetChars })`：
persona 计数在前、`skills[]` 按 manifest 原顺序累计；当加入某技能会超过 `budgetChars` 时
SHALL 跳过该技能并记入 `excluded[{name, chars, reason}]`，继续检查后续技能能否放入；
不得截断单个技能内容。返回值 SHALL 含 `included`、`excluded`、`usedChars`、`budgetChars`、
`overflow`。该函数 MUST NOT 执行任何 IO 或读取进程状态。

#### Scenario: 小 pack 不溢出
- **WHEN** persona 800 chars、3 个技能分别 1200/1300/1500 chars，`budgetChars=10000`
- **THEN** `overflow=false`、`excluded=[]`、`usedChars=4800`，`included` 顺序为三技能原顺序

#### Scenario: 真实 tide-proposer 体量按技能边界排除
- **WHEN** persona 2089 chars、6 技能 chars 为 3645/1214/1633/1839/2398/2927，`budgetChars=10000`
- **THEN** `overflow=true`、`usedChars<=10000`、每个 `included` 项 chars 与 manifest 完全一致（无半截技能）

#### Scenario: persona 自身超预算单独报错
- **WHEN** persona 12000 chars、`budgetChars=10000`
- **THEN** 返回明确错误（persona 超预算），MUST NOT 对 persona 做字符串截断

#### Scenario: 缺省预算零排除（负向对照）
- **WHEN** 未声明 `prompt_budget_chars`（`budgetChars=Infinity`）
- **THEN** 所有技能全在 `included`、`overflow=false`，与今天行为一致

### Requirement: pack manifest 预算字段校验

pack manifest `agent` 块 MAY 声明 `prompt_budget_chars`（正整数）。解析器 SHALL 接受
正整数或缺省（缺省为 `Infinity`）；遇到 0、负数、非整数、非数字时 SHALL 以明确错误拒绝，
MUST NOT 静默当作无预算。

#### Scenario: 合法预算被接受
- **WHEN** `agent.prompt_budget_chars=10000`
- **THEN** 解析成功，预算值为 10000

#### Scenario: 非法预算被拒绝
- **WHEN** `agent.prompt_budget_chars=0` 或 `-1` 或 `"abc"`
- **THEN** 解析抛错并点名该字段

### Requirement: 派发汇总报告提示词预算而不改变派发结果

派发汇总 SHALL 为使用 pack 的每个 agent 输出一行
`skill-prompt: used=<n> budget=<m> excluded=<comma-separated names>`（`m` 为 `Infinity` 时也照写）。
该输出 MUST 为纯诊断：`overflow=true` 时 SHALL NOT 改变派发决策、卡顺序或退出码。

#### Scenario: 超限仍成功派发
- **WHEN** 一个 pack 超预算且被派发
- **THEN** 汇总含 `skill-prompt:` 行与 `excluded=` 技能名，派发退出码仍为 0
