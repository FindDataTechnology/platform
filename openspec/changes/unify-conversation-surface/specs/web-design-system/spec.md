# Spec Delta

## ADDED Requirements

### Requirement: 对话面纳入唯一原语层

对话的视觉名词（消息气泡、活动组、工具块、问询卡、提案卡、composer 外壳、欢迎态）SHALL 属于共享原语/对话套件层，与 Card、StatusPill、Tabs、StatesKit 同等对待；页面或宿主 MUST NOT 手写这些名词的第二实现。

#### Scenario: 手写气泡被判为债务
- **WHEN** 某页面新增一段自写的消息气泡或问询卡标记
- **THEN** 设计闸把该文件计入债务并阻止新增

#### Scenario: 原语升级全员生效
- **WHEN** 对话套件修正气泡或活动组的一个缺陷
- **THEN** 所有接入宿主在升级后同时获得该修正，无需逐面修改

### Requirement: 对话语义 token 与主题注入

设计系统 SHALL 提供对话面的语义 token（至少含对话强调色、用户气泡填充、活动块表面、工具三态色），并 MUST 与既有状态/系列 token 一样以成对的亮暗值定义。宿主 SHALL 只能通过注入 token 值改变品牌色，MUST NOT 在对话组件内写死颜色或另开主题分支。

#### Scenario: 强调色合法替换
- **WHEN** 萬星注入其品牌强调色
- **THEN** 对比度闸对亮暗两态均判定通过；组件内无硬编码颜色

#### Scenario: 第二种暗色机制被拒绝
- **WHEN** 某对话面以 URL 参数或局部开关切换暗色
- **THEN** 设计闸/评审判为违例，必须回落到 `color-scheme` 机制
