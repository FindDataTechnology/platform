# facet-cli-tide-script-selfsufficiency Specification

## Purpose
全局 facet CLI 的 tide exec 型子命令（dispatch / pair-repair / env-round）的自足契约：打包进 bundle、不依赖包外脚本文件运行、源码树场景经 fallback 链可用、构建产物必须有冒烟覆盖。

## Requirements

### Requirement: 三子命令在全局包内自足

全局安装的 `@finddatatechnology/facet` 的 `tide dispatch`、`tide pair-repair`、`tide env-round` SHALL 在**只安装该包**的机器上可运行——它们的实现 SHALL 打包进 bundle 或作为包内文件随包分发，MUST NOT 依赖包目录之外（如 `facet/cli/scripts/`，该路径在 git 树与安装产物中都不存在）。

#### Scenario: 全局安装后 dispatch 可解析

- **WHEN** 在只装了 facet 包的干净环境运行 `tide dispatch --changes x --repo r --cwd w --dry-run`
- **THEN** 命令进入脚本主流程（不再报 `Cannot find module .../facet/cli/scripts/tide-run-backlog.mjs`）

#### Scenario: 三子命令同一判据

- **WHEN** 分别运行三子命令的帮助/dry 路径
- **THEN** 三者均不因缺少包外文件而失败

### Requirement: 源码树 fallback 链

当进程从 paas-tide 源码检出目录运行（REPO≠包目录）时，脚本解析 SHALL 按序尝试：`HOME_DIR/scripts/<name>` → `path.resolve(REPO, "scripts", <name>)` → `process.env.TIDE_SCRIPTS_DIR` 下的同名文件。全部失败时 SHALL 打印**查找过的全部路径**并退出非零，MUST NOT 只给裸 Cannot find module。

#### Scenario: 源码树命中

- **WHEN** 在 paas-tide 检出中运行全局 CLI 的 `tide dispatch`，且包内无 scripts
- **THEN** 命中 `REPO/scripts/tide-run-backlog.mjs` 并执行

#### Scenario: 显式覆盖命中

- **WHEN** `TIDE_SCRIPTS_DIR=<dir>` 下存在目标脚本
- **THEN** 该目录优先于 REPO fallback 被使用

#### Scenario: 全失时路径可诊断

- **WHEN** 三条路径均不存在
- **THEN** 退出非零，错误信息列出三条尝试过的绝对路径

### Requirement: 脚本以 main(argv) 暴露入口

三个脚本 SHALL 各导出 `export function main(argv)`（argv 显式传入，不读全局 `process.argv`）；CLI 薄壳保留 `process.argv` 读取并转调 `main`。这使 bundle 内联后可被 `tide` 子命令直接调用，不依赖子进程。

#### Scenario: main 可被直接调用

- **WHEN** 从 bundle 侧 `import { main } from "scripts/tide-run-backlog.mjs"` 并调 `main(["--changes","x",…])`
- **THEN** 行为与 CLI 薄壳逐字段一致（argv 语义不变）

#### Scenario: CLI 薄壳行为不变

- **WHEN** 直接运行 `node scripts/tide-run-backlog.mjs --changes x`
- **THEN** 与变更前一致

### Requirement: 构建后冒烟覆盖三子命令

`scripts/build-facet-cli.mjs` SHALL 在构建成功后对**打包产物**冒烟三子命令（各跑一次帮助或 dry 路径且断言退出码/关键输出），任一失败 SHALL 使构建失败。与既有「bundle 必须能跑 facet tide status」冒烟并列。

#### Scenario: 产物缺失脚本即构建红

- **WHEN** 构建产物缺任一三子命令的实现
- **THEN** 构建后冒烟失败，构建非零退出并指名

### Requirement: 回归测试钉住不依赖包外文件

测试 SHALL 断言三子命令的路径解析在「包内 scripts 不存在」的模拟环境下仍成功（或走 fallback），且断言无任何代码路径以 `facet/cli/scripts` 为唯一来源。

#### Scenario: 模拟缺脚本仍可跑

- **WHEN** 测试环境屏蔽 HOME_DIR/scripts 后运行路径解析
- **THEN** fallback 或 bundle 内联路径生效，测试绿
