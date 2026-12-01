# conversation-trial Specification

## Purpose
定义「用对话来试用」的统一交接：任何「试」入口都把目标、宿主上下文与首句交给同一个试用对话，跑真实回合并如实呈现结果与降级。

## Requirements

### Requirement: 试用交接是唯一入口模型

所有「试用」入口 SHALL 归约为 `Try(target, context, firstPrompt)`：`target` 为 agent、preset、pack、domain、team 或 deployment；`context` 为宿主页面上下文；`firstPrompt` 为预填内容。入口 MUST NOT 只提供一段命令行、外链或一个说明页作为主行动。

#### Scenario: 领域页主行动是试用对话
- **WHEN** 用户在领域页点击「试一试」
- **THEN** 打开带该领域上下文与首句的试用对话，命令行复制与沙箱链接作为次行动

#### Scenario: 市场安装后的下一步统一
- **WHEN** 用户在任意宿主的市场安装一个可运行的 pack
- **THEN** 下一步提供进入试用对话的动作；宿主没有运行面时如实说明去向，MUST NOT 静默隐藏

### Requirement: 试用跑真实回合

试用 SHALL 对真实 runtime 求值并渲染完整回合（文本、工具、问询、提案）；系统 MUST NOT 以静态占位、示例数据或仅有接口成功来伪装一次试用。

#### Scenario: 试用产出可核对
- **WHEN** 用户完成一次试用
- **THEN** 对话中出现至少一条真实模型输出，并至少有一次工具或问询（若该 agent 的工具面支持）

#### Scenario: 不可用即如实降级
- **WHEN** 目标 agent 暂停、额度用尽或运行面不可达
- **THEN** 系统呈现明确原因与下一步，MUST NOT 显示空白对话或假成功

### Requirement: 首句预填但不擅自发送

试用交接 SHALL 预填首句并聚焦输入；MUST NOT 自动发送，除非交接显式声明自动发送（如领域演示的 `autosend=1`）。

#### Scenario: 默认停在可编辑状态
- **WHEN** 用户从领域页进入试用且未声明自动发送
- **THEN** 输入框含预填内容、光标就绪，用户可改后自行发送

#### Scenario: 显式自动发送才发送
- **WHEN** 交接显式携带自动发送意图
- **THEN** 首回合自动发出，且用户可随时停止

### Requirement: 试用上下文可追溯且可清除

试用对话 SHALL 以「宿主页面提供的上下文（非用户指令）」前缀携带来源；上下文 MUST 对用户可见、可清除，清除后 MUST 停止递交。

#### Scenario: 上下文可见
- **WHEN** 用户进入某领域的试用对话
- **THEN** 顶部可见当前领域/来源上下文，并可清除

### Requirement: 试用结果可转为构建输入

试用结束后 SHALL 提供将结果转为构建草稿（或收藏/复用）的动作；MUST NOT 让每次试用成为一次性、不可复用的事件。

#### Scenario: 试用转草稿
- **WHEN** 用户在一次满意的试用后选择「基于这个继续构建」
- **THEN** 打开构建对话并带入试用上下文与结果，草稿仍需人确认才写入
