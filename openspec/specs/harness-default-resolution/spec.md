# harness-default-resolution Specification

## Purpose
本地 facet 的 harness 选择配置：全局默认、pack 级、agent 级三层，叠加显式命令行覆盖，由单一解析序决定这一轮用哪个 harness；chat、tide 派发、ACP 二进制解析共用同一解析。

## Requirements

### Requirement: 分层配置 harness 选择

系统 SHALL 允许用户为本地 facet 配置 harness 选择，至少三层：全局默认、按 pack、按 (pack, agent)。配置只有显式设置才生效；无配置时行为与既有默认一致（内建 `dsh`）。

#### Scenario: 只有全局默认
- **WHEN** 用户设全局默认为 `doubao`，未设 pack/agent 级
- **THEN** 不指定 harness 的调用解析为 `doubao`，来源标注为 default

#### Scenario: agent 级覆盖 pack 级
- **WHEN** pack 级设为 `qwen`、其中某 agent 级设为 `opencode`
- **THEN** 该 agent 的调用解析为 `opencode`，同 pack 其他 agent 解析为 `qwen`

#### Scenario: 无配置回落内建默认
- **WHEN** 没有任何 harness 配置
- **THEN** 不指定 harness 的调用解析为 `dsh`，与既有行为一致（零回归）

### Requirement: 单一解析序且显式覆盖最高

系统 SHALL 用单一解析序决定 harness：显式命令行 `--harness` > agent 级 > pack 级 > 全局默认 > 内建 `dsh`。解析结果 SHALL 标注来源（explicit/agent/pack/default/builtin）。显式指定 MUST 永远胜过任何配置层。

#### Scenario: 显式胜过所有配置层
- **WHEN** 配置里 agent 级是 `opencode`，命令行显式 `--harness doubao`
- **THEN** 解析为 `doubao`，来源标注 explicit

#### Scenario: 来源如实标注
- **WHEN** 某调用解析出一个非显式指定的 harness
- **THEN** 返回的来源标注是 agent/pack/default/builtin 中实际命中那层，不是笼统"默认"

### Requirement: chat 与 tide 派发共用解析、不再写死

`facet chat` 与 tide 派发（`--runner facet`）SHALL 都经同一解析序决定 harness；派发时命令行 `--harness` MUST NOT 被 runner 静默旁路丢弃；ACP 二进制解析 SHALL 按解析出的 harness 名取对应 agent，MUST NOT 把 claude 当唯一候选。

#### Scenario: facet runner 不再丢 --harness
- **WHEN** 用户以 `--runner facet --harness doubao` 派发
- **THEN** 实际跑的 turn 用 `doubao`（而非被固定成 claude/acp），解析可知来源为 explicit

#### Scenario: 按名取 ACP agent 而非默认 claude
- **WHEN** 解析出的 harness 是 `doubao` 且本机装了豆包 ACP
- **THEN** 用豆包的 ACP agent 起会话；若该 harness 未装，则报"缺该 harness 的 agent"及安装指引，不静默回落到 claude

#### Scenario: 未知 harness 名被拒
- **WHEN** 配置写入一个 catalog 未知的 harness 名
- **THEN** 写入被拒并列出可选名，不落一个永远解析不到的配置
