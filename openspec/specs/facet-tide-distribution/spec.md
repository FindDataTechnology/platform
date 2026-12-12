# facet-tide-distribution Specification

## Purpose
tide 作为独立开源包/仓 `facet-tide` 的发行形态：包名、bin、对 facet 的 peer 依赖、仓结构、README/License、以及拆仓与发布的前置与步骤。

## Requirements

### Requirement: tide 作为独立可安装的开源包

系统 SHALL 以独立包 `@finddatatechnology/facet-tide`（MIT）提供 tide，安装后 `tide` 命令在 PATH 上可用，无需主仓或任何硬编码本地路径。该包 SHALL 在 `github.com/FindDataTechnology/facet-tide` 以与 openspec 同级的形态开源（`bin/` + `README` + `LICENSE` + `package.json`）。

#### Scenario: 独立安装即用
- **WHEN** 用户 `npm i -g @finddatatechnology/facet-tide` 后运行 `tide status`
- **THEN** 命令可用且不引用任何主仓 worktree 路径

#### Scenario: 开源仓自足
- **WHEN** 外部人克隆 `facet-tide` 仓
- **THEN** 仓内含 README、LICENSE、package.json 与全部 tide 代码，能据此安装与理解

### Requirement: facet 经 peer 依赖、单一命令面交互

tide SHALL 把 `facet` 声明为 peerDependency，且 SHALL 经 `facet` 的命令面（`FACET_BIN` 默认 `facet`：`facet chat`、`facet harness`）与 facet 交互，MUST NOT 直接 import 主仓 `server/`/`agent-runner/` 等内部模块。tide 与 facet 共用 `~/.facet/tide.db` 台账路径。

#### Scenario: 走命令面不跨仓 import
- **WHEN** tide 派发一个任务需要跑 agent 回合
- **THEN** 它经 `FACET_BIN chat --harness … --json` 调 facet，而不是 import facet 内部源文件

#### Scenario: facet 可安装是前置
- **WHEN** 外部用户安装 facet-tide
- **THEN** facet 能从同一（公共）来源装到；facet 不可公共安装时，安装文档如实说明前置，不给出装不上的命令

### Requirement: README 讲清定位与纪律

仓 SHALL 提供 README（英文主 + 中文副），说明：一句话定位、与 facet / openspec 的关系、quickstart（安装 + 第一条命令）、命令面、gate 语义（pass/fail/unknown，unknown 不算过）、License。

#### Scenario: 定位一句话可懂
- **WHEN** 外部人读 README 首段
- **THEN** 能知道 tide 是"基于 facet 的 spec-driven coding 编排"，以及与 openspec 的区分

#### Scenario: 纪律如实
- **WHEN** README 讲 gate
- **THEN** 明确 unknown 不算 pass、只认 pass 才可合并，不让外部误用
