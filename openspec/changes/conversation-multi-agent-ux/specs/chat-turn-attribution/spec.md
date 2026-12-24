# Spec Delta: chat-turn-attribution

## Purpose

对话流里的每条回答标明它是谁答的（角色 · 模型 · harness）：服务端随回合下发署名元数据，同轮多角色各自成卡、工具轨迹归属调用者，缺失时诚实占位。

## ADDED Requirements

### Requirement: 助手回合署名来自服务端元数据

每个 assistant 回合 SHALL 渲染署名行，显示回答者的「角色名 · 模型 · harness」三个字段；值 SHALL 来自服务端随回合下发的元数据（speaker：角色 kind/id/name + model + harness），客户端 MUST NOT 凭当前界面选择猜测补齐。元数据未上报的旧回合 SHALL 显示缺失占位或省略该字段，MUST NOT 伪造标签或张冠李戴。

#### Scenario: 新回合显示角色·模型·harness

- **WHEN** 一个由对话 preset 或团队成员回答的新回合完成
- **THEN** 该回合头部显示「角色名 · 模型 · harness」三字段，值与服务端下发的 speaker 元数据逐字段一致

#### Scenario: 未上报元数据的旧回合不伪造

- **WHEN** 加载一条没有 speaker 元数据的历史回合
- **THEN** 该回合不显示伪造的角色/模型/harness 标签（显示缺失占位或省略），不报错

### Requirement: 同轮多角色并列回答卡

同一轮用户消息被多个角色回答时，每个角色 SHALL 渲染为独立署名的回答卡（各自的署名、工具轨迹、状态与 usage 脚注），互不并入同一条正文；单角色回合 MUST 只渲染一张卡，MUST NOT 出现空壳角色卡。

#### Scenario: 多角色同轮各自成卡

- **WHEN** 一轮 @ 了角色 A 与 B 并返回两条回答
- **THEN** 渲染两张卡，A 卡署名 A、B 卡署名 B，各自带自己的状态与 usage 脚注

#### Scenario: 单角色不出现空壳卡

- **WHEN** 一轮只有一个回答者
- **THEN** 只渲染一张回答卡，不出现第二个空壳角色卡

### Requirement: 工具轨迹按角色归属

某角色回合调用工具或子代理时，工具轨迹 SHALL 只出现在该角色的回答卡内（名称/参数摘要/状态/耗时），MUST NOT 串到同轮其他角色卡；未调用工具的角色卡 MUST NOT 渲染空轨迹块。

#### Scenario: 甲的轨迹不进乙的卡

- **WHEN** 同轮中角色甲调用了工具、角色乙没有调用
- **THEN** 展开该轮时工具轨迹只在甲卡内出现，乙卡没有轨迹块与空占位