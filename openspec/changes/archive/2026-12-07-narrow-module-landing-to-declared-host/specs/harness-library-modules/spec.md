# Spec Delta

## MODIFIED Requirements

### Requirement: Pack 可声明四类纯声明模块

pack manifest SHALL 接受四个可选的模块集合：`instructions`（写入 harness 读取的指令文件，带标题与 Markdown 正文）、`commands`（slash 命令：名称、一行描述、prompt）、`rules`（规则：名称、Markdown 正文、可选 path globs）、`subagents`（子代理：名称、一行描述、prompt、可选引用的技能与 MCP 服务器名）。四者全部可选；缺省时 manifest 与今天的行为逐字节等价。

这些模块 MUST be **纯声明**：内容只有指令文本、prompt、以及对同 pack 已声明技能 / 已注册 MCP 服务器名的引用；MUST NOT 引入可执行命令、shell 调用、环境变量写入或任何凭据。

每个集合 SHALL 受 pack 策略上限约束（条目数上限，遵循既有的 skills/MCP 上限纪律）。未知键、指向未声明技能或未注册 MCP 的引用 SHALL 被 publish 与 install 两处校验拒绝，并指名具体条目。

#### Scenario: 四类模块都可声明并校验

- **WHEN** 一个 pack 声明了 instructions、commands 各一条，rules 一条，subagents 一条
- **THEN** publish 与 install 两处校验都通过，且条目落到**声明了该 kinds 落点的宿主**对应模块集合；宿主未声明该 kinds 落点时，安装报告如实标注该 kinds 不支持并给出原因，MUST NOT 静默跳过

#### Scenario: 指向未声明对象的引用被拒

- **WHEN** 一个 subagent 引用了 pack 未在 skills 里声明的技能名
- **THEN** 校验失败并指名该 subagent 与该引用

#### Scenario: 声明里夹带可执行内容被拒

- **WHEN** 任一模块条目试图携带 shell 命令、环境变量赋值或凭据字段
- **THEN** 校验失败，指名该条目与不允许的键

#### Scenario: 缺省时行为不变

- **WHEN** 一个 pack 不声明任何新模块集合
- **THEN** 其 manifest 与安装、卸载行为与引入本能力前逐字节等价