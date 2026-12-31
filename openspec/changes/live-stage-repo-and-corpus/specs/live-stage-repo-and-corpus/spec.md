# live-stage-repo-and-corpus Specification

## Purpose

把已在一台直播机上真跑的直播舞台收进仓库，使它可被评审、可被 CI 覆盖、可在另一台机器复现；并把语料版本化与三段式讲解这两个最容易退回人工的判断做成机检。

## ADDED Requirements

### Requirement: 舞台源在仓内、可复现

直播舞台的全部源文件 MUST 位于本仓 `live-stage/` 下，按 `server/`（服务端与大脑）、`pages/`（舞台/实操/放片/会议页面）、`ability/`（能力包）、`content/`（语料与配方）、`scripts/`（导演与场景装配）、`ops/`（启动脚本）分层。仓内 MUST NOT 包含 `node_modules/`、片库 `videos/` 或任何本机运行态文件（会话落盘、线索落盘、备份、探针产物）。`live-stage/README.md` MUST 写明四个面（舞台页、浏览器场景、片库、入场页）各自的启动步骤与外部依赖。

#### Scenario: 新机器按文档起得来

- **WHEN** 一台没有预装直播舞台的机器按 `live-stage/README.md` 执行安装与启动
- **THEN** 四个面均可访问，且启动日志打印当前生效的语料版本名

#### Scenario: 运行态与体积物不入仓

- **WHEN** 检查仓内 `live-stage/` 的文件清单
- **THEN** 不存在 `node_modules/`、`videos/`、`hall-sessions.json`、`hall-leads.jsonl`、`*.bak` 或探针产物

### Requirement: 无硬编码内网地址

仓内源码 MUST NOT 含内网 IP 字面值。入场页服务 MUST 从 `HALL_BASE` 环境变量或仓内未入库的配置文件取得公开基址；两者都不存在时 MUST 非零退出且不监听端口，MUST NOT 回落到任何内网地址。语料目录与跟进记录的默认路径 MUST 相对仓根解析，MUST NOT 指向某一台机器的绝对路径。

#### Scenario: 缺配置即失败

- **WHEN** 在既没有 `HALL_BASE` 也没有配置文件的环境启动入场页服务
- **THEN** 进程非零退出、打印缺哪个配置项，且不监听端口

#### Scenario: 仓内扫不到内网地址

- **WHEN** 对仓内文本文件做内网地址扫描
- **THEN** 零命中；命中即验收失败

### Requirement: 语料版本化，坏版本名不静默回落

`content/active.json` MUST 指向 `content/corpora/` 下真实存在的语料版本。指向不存在的版本名时，加载 MUST 以非零退出并列出可用版本，MUST NOT 静默回落到任意旧版本。

#### Scenario: 版本切换与回退

- **WHEN** 新增一版语料并把 `active.json` 指向它
- **THEN** 后续讲解来自新版本，且旧版本文件仍在、改回 `active.json` 即恢复

#### Scenario: 坏版本名如实报错

- **WHEN** `active.json` 指向一个不存在的版本名
- **THEN** 加载非零退出，并在输出中列出 `content/corpora/` 下实际可用的版本名

### Requirement: 三段式可机检

每条讲解语料 MUST 同时具备钩子（hook）、本体（body）、收尾（cta）三段。`node live-stage/scripts/lint.mjs live` MUST 在全部条目合规时以 0 退出；任一条目缺段时 MUST 非零退出并点名该条目。该检查 MUST 接入 CI，且在缺段夹具上 MUST 红一次。

#### Scenario: 合规语料通过

- **WHEN** 对仓内现行语料跑 `lint.mjs live`
- **THEN** 退出码 0

#### Scenario: 缺段被拦

- **WHEN** 向语料喂入一条缺少收尾段的条目
- **THEN** 退出码非零，输出点名该条目缺 cta
