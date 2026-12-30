# capability-skills Specification

## Purpose
把基础设施面（facet / tide / …）的上手知识做成随 CLI 发的第一方**能力 pack**，经 `facet connect <harness>` 一条命令注入任意受支持 harness 的落点（skills / commands / rules / subagents / instructions / MCP），受管块 + applied-ledger 保证可干净卸载；新能力 = 新 pack，机制通用。

## Requirements

### Requirement: 能力以上手 skill 的形式随 CLI 交付

系统 SHALL 以 pack 形式交付基础设施面的上手知识（至少 `facet-guide`、`tide-guide`），每个能力 pack 内至少含一个手写 `SKILL.md`，说明该面是什么、在 harness 里怎么用（真实命令 / MCP 工具名）、哪些任务触发它。能力包 SHALL 随 facet CLI 的发布物一起分发，使安装无需市场往返即可获得。

#### Scenario: 装 CLI 即得到能力 skill
- **WHEN** 用户在受支持的 harness 上执行 `facet connect <harness>`
- **THEN** 该 harness 的技能目录里出现 facet / tide 的能力 `SKILL.md`，内容能教会 agent 如何驱动这一面

#### Scenario: 新能力只是新 pack
- **WHEN** 维护者要新增一个基础设施面（如 steel）的上手能力
- **THEN** 只需新增一个 `packs/<name>/`（manifest + SKILL.md），落点机制自动把它装进目标 harness，无需改动安装内核或新增第二条路径

### Requirement: 一条命令按 harness 落点注入

`facet connect <harness>` SHALL 在既有的铸键 / MCP 挂载之后，经**与 `facet install` 相同的落点 pipeline** 把能力 pack 装进该 harness 在 harness catalog 中声明的落点（skills / commands / rules / subagents / instructions / MCP）。系统 MUST NOT 为能力包引入第二条安装路径。对某 kind，当 catalog 未声明该 harness 的落点时应如实 skipped，MUST NOT 猜测路径。

#### Scenario: 按 catalog 落点装
- **WHEN** `facet connect claude-code` 执行
- **THEN** 能力包的技能落到 `~/.claude/skills`、声明的命令/规则落到各自 declared 落点，逐项报告 status

#### Scenario: 不支持的 kind 如实跳过
- **WHEN** 某 harness 的 catalog 未声明某个 module kind 的落点
- **THEN** 该 kind 报告 skipped（带原因），不写任何猜测路径

#### Scenario: 可只铸键不装能力包
- **WHEN** 用户执行 `facet connect <harness> --no-guides`
- **THEN** 仅完成铸键 / MCP 挂载，不安装能力包；行为与引入本能力前一致

### Requirement: 受管注入可干净卸载且不误删

能力注入 SHALL 以受管块 / applied-ledger 记录它写的每一字节；`facet uninstall` SHALL 只撤回这些被记录的字节。受管块之外的用户内容 MUST 在注入与卸载前后逐字节保持不变。

#### Scenario: 卸载精确还原
- **WHEN** 用户先 `facet connect <harness>` 装能力包，再 `facet uninstall`
- **THEN** 能力包写入的技能/命令/块被撤回，用户原有的同名目录外内容与文件其余部分保持不变

#### Scenario: 块外内容不被误删
- **WHEN** 注入到一个已存在、用户手写内容的配置文件（如 `CLAUDE.md`）
- **THEN** 受管块之外的内容逐字节保留，仅块内被替换
