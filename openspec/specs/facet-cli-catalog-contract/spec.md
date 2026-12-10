# facet-cli-catalog-contract Specification

## Purpose
TBD - created by archiving change facet-cli-machine-surface. Update Purpose after archive.

## Requirements

### Requirement: 命令目录是单一真源

CLI SHALL 以内建的命令元数据表（name / summary / usage / flags / subcommands / exitCodes）作为命令目录的单一真源；面向人的用法文本与面向机器的 `--json` 目录 MUST 由同一份元数据派生，MUST NOT 各自手写一份漂移的副本。

#### Scenario: 人读与机读同源

- **WHEN** 在元数据表里新增或修改一个命令
- **THEN** `facet help`（人读）与 `facet help --json`（机读）同时反映该改动，无需另改第二处

#### Scenario: 表内命令与可分派命令一致

- **WHEN** 跑 `facet help --json`
- **THEN** 列出的命令集合与分发器实际接受的命令集合相等（不多列不存在的命令，不漏可用的命令）

### Requirement: 机器可读的帮助

CLI SHALL 支持 `facet help --json`（或等价顶层形式），输出结构化命令目录，含每个命令的 `name`、`summary`、`usage`、`flags`、`subcommands`（如有）、`exitCodes`；输出为单行或多行合法 JSON，MUST NOT 混入面向人的装饰文本。

#### Scenario: 机器消费帮助

- **WHEN** 一个 agent 跑 `facet help --json` 并解析
- **THEN** 得到每个命令的结构化条目，可直接据此拼出子命令调用

### Requirement: 逐命令帮助

CLI SHALL 支持 `facet <command> --help`，输出该命令的详细说明（用途、参数、示例、退出码），且同样可由 `--json` 给出结构化形态。未知命令的 `--help` SHALL 报错并指向 `facet help`。

#### Scenario: 单命令 help

- **WHEN** 跑 `facet install --help`
- **THEN** 只输出 install 命令的说明（不输出整份目录），并含其参数与退出码

### Requirement: install 的机器可读输出

`facet install` SHALL 支持 `--json`，输出一行结构化安装结果：`ok`、`packId`、`name`、`version`、`target`、`scope`、`written[]`、`skippedKinds[]`、`mcp[]`（每项含 `registryName`、`status`）。`--json` 存在时 MUST NOT 同时输出人读 prose。失败时 `ok:false` 携 `error`，退出码非零。

#### Scenario: AI 一条命令装并读到结果

- **WHEN** 一个 agent 跑 `facet install <id> --target <t> --write-mcp --json`
- **THEN** 读到的 JSON 含写入的文件路径清单与 MCP 连接写入状态，可据此判断是否装成

#### Scenario: 部分降级如实

- **WHEN** 某 target 不支持某类模块（catalog 未声明落点）
- **THEN** 该类型出现在 `skippedKinds[]`，安装结果仍 `ok:true` 且不谎报已写
