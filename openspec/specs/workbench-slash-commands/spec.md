# workbench-slash-commands Specification

## Purpose
TBD - created by archiving change add-workbench-slash-commands. Update Purpose after archive.

## Requirements

### Requirement: `/` SHALL 进入命令模式

在命令面板输入框内键入以 `/` 开头的文本 SHALL 把结果集切换为命令（动词）清单，并以 `/` 之后的文本作为过滤；输入不以 `/` 开头时维持去/找（导航/动作/对象）结果。命令模式 MUST NOT 打开第二个浮层。

#### Scenario: 进入命令模式

- **WHEN** 用户唤起面板后输入 `/`
- **THEN** 结果切换为可用命令清单，且不再显示导航面与对象项

#### Scenario: 退出命令模式

- **WHEN** 用户删除开头的 `/`
- **THEN** 结果恢复为去/找分组

### Requirement: 命令 SHALL 复用既有动作且不新增后端

每条命令 SHALL 声明 `label / keywords / run()`，`run()` 复用既有路由或全局触发，MUST NOT 新增后端接口。命令结果 SHALL 与既有动作表同源，不复制业务逻辑。

#### Scenario: 命令执行既有流程

- **WHEN** 用户执行 `/新建空间`
- **THEN** 落到智语并进入其新建流程（与动作组「新建空间」等价）

### Requirement: 破坏性命令 SHALL 先确认

破坏性或不可逆命令（如结束当前会话/房间）SHALL 先经确认对话框再执行，MUST NOT 在命令层静默执行；回车默认路径 MUST NOT 直接触发破坏性动作。

#### Scenario: 结束需确认

- **WHEN** 用户执行 `/结束当前会话`
- **THEN** 先出现确认对话框，确认后才执行

### Requirement: 命令 SHALL 上下文相关且可发现

上下文不满足的命令（如无活动会话时的「结束当前会话」）SHALL 整条缺席，MUST NOT 呈现灰死项。`/` 后空过滤 SHALL 显示可用命令清单与简短说明，帮助发现。

#### Scenario: 上下文命令缺席

- **WHEN** 当前无活动会话
- **THEN** 「结束当前会话」不出现在命令清单
