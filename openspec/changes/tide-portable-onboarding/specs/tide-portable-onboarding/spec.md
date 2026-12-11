# Spec Delta

## Purpose

定义「任何 AI harness 装载 tide-guide 后即可工作」的可观测契约：装完即可工作的最小判据、命令/工具/对话三档能力分级与降级、入口三级探测、装后自检、安装输出下一步、零 worker 与无角色包的诚实降级、安装落整棵技能树，以及跨 harness frontmatter 的可移植子集。

## ADDED Requirements

### Requirement: 装完即可工作有三档可观测判据

一次 tide-guide 安装 SHALL 在任意 harness 上可判定为下列三档之一，且每档 MUST 能回答「现在能做什么、下一步敲什么」：

- **命令档**：`tide` 或 `facet tide` 可用，`tide status` 能给出真实台账结果或诚实的「还没有波次」；
- **工具档**：无命令面但有 MCP/工具面，能查安装与市场信息；本地台账由用户执行命令后贴回；
- **对话档**：无任何工具，给用户可复制的命令清单与明确的能力边界。

三档 MUST NOT 以空答案收尾，MUST NOT 假称执行过未执行的命令。

#### Scenario: 干净机器上的第一个问题（命令档）

- **GIVEN** 一台只装了 Node 与某 harness 的机器，已装 tide-guide，PATH 上有 `facet` 没有 `tide`
- **WHEN** 用户问「tide 装好了吗，现在有什么任务」
- **THEN** AI 用 `facet tide status` 给出真实结果或「还没有波次 + 下一步」，且输出中 MUST NOT 出现 `tide: command not found`

#### Scenario: 纯聊天 harness 不假装能跑（对话档）

- **GIVEN** 一个没有 Bash、没有 MCP 工具的聊天 harness，已装 tide-guide
- **WHEN** 用户说「把这个 change 派了」
- **THEN** AI 给出可复制的命令清单与前置检查，并明说「我在此环境不能执行」；MUST NOT 伪造派发结果或任务状态

### Requirement: 入口三级探测且语义等价

每份 tide-guide 技能 SHALL 在正文前部声明入口探测顺序 `tide` → `facet tide` → `npx @finddatatechnology/facet tide`，并说明后两级与第一级语义等价。技能 MUST NOT 假定 `tide` 一定在 PATH；命令示例 MUST NOT 在未探测前把裸 `tide` 当作唯一入口。

#### Scenario: tide 不在 PATH

- **WHEN** `command -v tide` 为空而 `facet` 可用
- **THEN** 技能要求把后续 `tide …` 换成 `facet tide …`，两者输出同义

#### Scenario: facet 也不在 PATH

- **WHEN** `tide` 与 `facet` 都不可用
- **THEN** 技能给出 `npx --yes @finddatatechnology/facet tide …`，并说明需要网络；仍不可用时落到对话档

### Requirement: tide-onboard 是装后第一站

tide-guide SHALL 声明并安装 `tide-onboard` 技能：它 SHALL 先做入口三级探测与 `facet doctor` / `facet harness list` 体检，把结果翻译成「哪项缺、下一步敲什么」，再按三档判据判定档位。它 MUST NOT 在自检未完成时直接派发任务。

#### Scenario: 装完先自检

- **WHEN** 用户在装完 pack 后第一次问 tide 怎么用
- **THEN** AI 先跑入口探测与 doctor，输出「当前档位 + 缺什么 + 下一步」，不直接 `tide dispatch`

#### Scenario: 体检红灯逐条翻译

- **WHEN** doctor 输出含 ✗（如缺 provider 或调用键）
- **THEN** 技能要求把每条 ✗ 翻成一句人话 + 一条可执行命令，MUST NOT 只贴原始输出

### Requirement: 安装输出必须给下一步

`facet connect` 在第一方指南（含 tide-guide）落地后 SHALL 打印下一步块，至少含：`facet doctor`、`tide status`（或 `facet tide status` 等价）、`tide-onboard` 的触发方式。`facet doctor` SHALL 报告 tide 入口是否存在（`tide` 在 PATH / 仅 `facet tide` 等价），缺失时给安装或替代命令。上述提示 MUST NOT 改变 `facet install --json` 的机器可读契约（`--json` 下不输出人读 prose）。

#### Scenario: connect 之后的下一步

- **WHEN** `facet connect` 成功把 tide-guide 落到某 harness
- **THEN** 输出含 `facet doctor` 与 `tide status`；`tide` 不在 PATH 时含 `facet tide status`

#### Scenario: doctor 报入口

- **WHEN** `tide` 不在 PATH 而 `facet` 可用
- **THEN** doctor 有一行咨询（不改变退出码）说明 `facet tide` 等价，并给 `tide-onboard` 的读法

### Requirement: 零 ACP worker 与无角色包的诚实降级

tide-guide 的派发前检查 SHALL 覆盖两种缺失并给出明确路径：

- **没有可用 ACP worker**：给 `tide dispatch … --dry-run`（只验计划、不派发）与内建 `--harness dsh`（单机会话线，需 `facet provider` 的模型键）两条路，并说明二者差别；
- **没有角色包**：说明真派会被拒，给 `--pack <role-pack>` 或显式 `--no-role`，并标注后者丢失实施岗约束、只用于 A/B。

技能 MUST NOT 在前提不满足时鼓励真派，MUST NOT 把 `--no-role` 说成与默认等价。

#### Scenario: 一个 ACP agent 都没有

- **WHEN** `facet harness list` 显示默认是内建 dsh、本机无 doubao/claude
- **THEN** 技能给 `--dry-run` 与 `--harness dsh` 两条路，并说明后者需要模型键、前者不需要 worker

#### Scenario: 无角色包

- **WHEN** 派发时默认角色包路径不存在
- **THEN** 技能提前说明会被拒，给 `--pack` 或显式 `--no-role`，并标注 `--no-role` 丢失实施岗约束

### Requirement: 技能语义只依赖可移植 frontmatter

tide-guide 技能的语义 SHALL 只依赖通用字段 `name` 与 `description`；`allowed-tools` 等 harness 专有字段 MUST 仅作提示，缺失或被忽略时正文语义仍完整。每份技能正文 SHALL 含入口自检声明或指向 `tide-onboard` 的显式指路，使无该字段的 harness 也不会误解能力边界。

#### Scenario: allowed-tools 被忽略

- **WHEN** 技能安装到一个不识别 `allowed-tools` 的 harness
- **THEN** 正文仍写明需要什么能力、没有时怎么降级

#### Scenario: 新技能不缺前置

- **WHEN** 检查每份 tide-guide 技能的正文
- **THEN** 都能找到入口自检行或对 `tide-onboard` 的显式指路

### Requirement: 安装落整棵技能树

第一方指南的安装与随包快照 SHALL 落整棵技能树：`SKILL.md`、`references/**` 与声明的 `skill.files`。安装后 SHALL 能在目标技能目录读到与源一致的 references；MUST NOT 只落 `SKILL.md` 而让正文指向不存在的文件。

#### Scenario: references 随安装落地

- **WHEN** 安装一个带 `references/` 的第一方技能
- **THEN** 目标目录含 `references/` 下全部文件，且与源逐字节一致

#### Scenario: 卸载回收整棵树

- **WHEN** 卸载该指南
- **THEN** 整棵技能目录被回收，不只删除 `SKILL.md`
