# Spec Delta

## ADDED Requirements

### Requirement: 访客 widget 复用共享房间状态机与消息渲染

智语访客嵌入 SHALL 复用与站内房间相同的房间状态机（尾部优先、去重、追赶、翻页）与共享消息渲染（含 Markdown）；MUST NOT 另行手写流订阅、去重或第二套消息渲染。

#### Scenario: 访客与站内看到同一条消息同形
- **WHEN** 同一房间消息分别由访客嵌入与站内房间接收
- **THEN** 两者的去重、排序与消息渲染一致，助手内容同样经 Markdown 渲染

#### Scenario: 断线追赶行为一致
- **WHEN** 访客嵌入断线后重连
- **THEN** 它按共享状态机的追赶语义补齐缺失消息，MUST NOT 出现重复或乱序
