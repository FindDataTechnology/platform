# harness-library-modules Specification

## Purpose
扩展 FACET 功能集可装配的模块种类：在今天的 skills 与 MCP 引用之外，让 pack 声明 **纯声明类** 的 instructions、slash commands、rules、subagents，并写入目标 harness 的原生落点。这些模块让一个「预设套件」能表达一个人整套 AI 工作方式，而不只是几个技能。**可执行类模块（hooks、envVars）明确排除在市场 pack 之外**——这是信任边界，不是能力缺口。

## Requirements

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

### Requirement: 每个 harness 按 catalog 声明各模块落点，缺省诚实降级

harness catalog 的 `install` facet SHALL 可声明每个模块种类在目标 harness 的原生落点（指令文件、命令目录、规则目录、子代理目录）。对一个**未声明**某模块落点的 harness，安装该模块 MUST NOT 猜测路径：该模块对该 harness 被如实标注为「不支持」或按降级规则跳过，并给出可读原因，MUST NOT 静默写入错误位置。

#### Scenario: 支持的 harness 写到原生落点

- **WHEN** 向一个在其 catalog 记录里声明了 `commandsDir` 的 harness 安装 commands
- **THEN** 命令文件写到该声明目录，用户在该 harness 里以 `/name` 可调用

#### Scenario: 不支持的 harness 诚实降级

- **WHEN** 向一个未声明 `subagentsDir` 的 harness 安装一个带 subagent 的 pack
- **THEN** 该 subagent 被标注为「该 harness 不支持子代理」并跳过，其余模块照常安装，安装报告如实列出跳过项

### Requirement: 模块写入走托管区块并登记台账

每一类模块写入 harness 文件时 SHALL 遵守托管区块纪律：只写自己标记的区块，区块外字节 MUST 不变；重复写入 MUST 幂等（区块内容替换而非追加）。每一次写入 SHALL 登记到应用台账（见 `harness-library-applied-ledger`），撤回与更新据此只动自有字节。

#### Scenario: 区块外不动、重复幂等

- **WHEN** 对已装过一次的 harness 再次安装同样的模块
- **THEN** 文件在第二次后与第一次后完全相同，区块外字节不变

#### Scenario: 撤回经台账

- **WHEN** 撤回某 pack 的四类模块
- **THEN** 按台账逐条只移除对应区块，用户自有指令文本保持原样

### Requirement: 市场 pack 不得携带可执行模块

pack manifest MUST NOT 接受 `hooks`（在 harness turn 生命周期执行 shell 命令）或 `envVars`（写入 harness 进程环境的变量）章节。校验 SHALL 拒绝这两类键并给出理由：在多方市场里，一个第三方 pack 装配 hooks 即等于在订阅者机器上执行任意命令，装配 envVars 即等于把任意值写进 agent 的 shell 环境——二者都是单机个人工具（如 magpie）才可默认成立的信任等级，不是市场包可默认享有的。

是否需要这类能力 SHALL 走显式、单独授权、默认关闭的另案，MUST NOT 作为普通 pack 模块进入市场。

#### Scenario: 带 hooks 的 pack 被拒

- **WHEN** 某个 pack manifest 声明了 `hooks` 章节
- **THEN** publish 校验拒绝它并指名 hooks 不在市场 pack 的允许模块内

#### Scenario: 带 envVars 的 pack 被拒

- **WHEN** 某个 pack manifest 声明了 `envVars` 章节
- **THEN** 校验拒绝并给出「凭据/环境写入不在市场 pack 信任范围内」的理由
