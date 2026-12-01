# Spec Delta

## ADDED Requirements

### Requirement: 角色卡关键字段有可见标签与填写引导

Studio 构建器的「角色」卡中，ID 与显示名之外，**角色设定（persona）** 这一决定 agent 行为的字段 SHALL 以带标签的字段呈现，并提供占位提示与一行填写引导；MUST NOT 以无标签、无提示的空框呈现。

填写引导 SHALL 与「AI 起草」内部使用的纪律一致（第二人称、写清角色与边界），使手动填写路径与 AI 起草路径给出同一套期望，MUST NOT 只让 AI 路径知情。

#### Scenario: persona 字段有标签与引导

- **WHEN** 用户在 Studio 打开一个 agent 文档并看「角色」卡
- **THEN** persona 字段显示字段标签、占位提示与一行写作引导，而非无名空框

#### Scenario: 引导不改变落库

- **WHEN** 用户按引导在 persona 中填写并保存、或经「AI 起草」采用 persona
- **THEN** 文本仍落入 `agents[].persona`，行为与加引导前一致（纯展示增强）

#### Scenario: 五语言齐全

- **WHEN** 切换界面语言
- **THEN** persona 的标签、占位提示、写作引导在五种语言下均有对应文案，无缺键
