# Spec Delta

## ADDED Requirements

### Requirement: 未配对的首屏是聊天模式，不是配对墙

App 的一次启动 SHALL 在未配对时直接进入可用的聊天模式（见 mobile-chat-and-work-modes），MUST NOT 用配对表单挡住首屏。配对（`POST /api/app/pair` 的既有流程）仍然存在，但它是**进入工作模式/连接自有实例**的前置动作，由用户在需要时触发，而非启动即强制。

#### Scenario: 首次启动不被配对墙拦住
- **WHEN** 用户在未配对的新设备上打开 App
- **THEN** 它进入聊天模式并可立即发问；配对表单只在用户进入需要实例的模式时出现

#### Scenario: 配对后仍需静默登录
- **WHEN** 用户进入工作模式并完成配对
- **THEN** 后续启动在该模式下沿用既有的静默挑战登录，不重复配对
