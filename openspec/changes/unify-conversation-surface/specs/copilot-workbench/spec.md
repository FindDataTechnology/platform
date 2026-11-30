# Spec Delta

## ADDED Requirements

### Requirement: 副驾 dock 是共享对话壳的一种挂载

面内副驾 SHALL 作为共享对话套件的 `dock` 挂载呈现：上下文条、问询卡、提案/动作卡、工具活动组与流式指示 MUST 来自该套件。card 的壳/上下文/工具三轴语义与解析顺序 MUST 保持不变；本要求只约束呈现来源，不改变任何一轴的生效值。

#### Scenario: 换壳不换语义
- **WHEN** 某面副驾以 `dock` 壳打开
- **THEN** card 声明的读工具、上下文键与 `proposeOnly` 语义不变，仅面板外壳与共享套件一致

#### Scenario: 提案卡与主对话同形
- **WHEN** 副驾产出一条提案
- **THEN** 提案卡与主对话中的同语义卡片结构一致，确认/取消与审计入口行为不变
