# Spec Delta

## MODIFIED Requirements

### Requirement: SKILL.md 是人读面

tide-guide 的技能（`tide-dispatch` / `tide-status` / `tide-ask` / `tide-merge` / `tide-pack-change` / `tide-onboard`）的 `SKILL.md` 正文 SHALL 按人读骨架组织：何时用 → 一条命令 → 人话输出样例 → 人会犯的错 → 失败了怎么办；`tide-onboard` 采用同构骨架（何时用 → 入口探测 → 体检 → 档位与下一步 → 失败怎么办）。每份正文 MUST NOT 超过 60 行（不含 frontmatter），`tide-status` MUST NOT 超过 45 行、`tide-ask` MUST NOT 超过 30 行。

#### Scenario: 人只读正文就能操作

- **WHEN** 一个人只读 `tide-merge/SKILL.md`（不打开 references/）
- **THEN** 能答出「能不能合、敲哪条命令、哪些 git 动作禁止」，无需理解 gate 枚举

#### Scenario: 正文长度受控

- **WHEN** 检查各份 SKILL.md 正文行数
- **THEN** 每份 ≤60 行（`tide-status` ≤45、`tide-ask` ≤30）；超限即判违例并指名文件

#### Scenario: 无 Bash 档仍可读

- **WHEN** 一个没有命令工具的 harness 读 `tide-onboard/SKILL.md`
- **THEN** 能按「对话档」给出可复制命令清单，不需要 `allowed-tools` 字段

### Requirement: 安装副本与 pack 源同步可判

技能 pack 源（`packs/tide-guide/skills/`）与各 harness 安装副本（如 `~/.claude/skills/tide-*`）SHALL 逐文件 hash 与 version 一致，且 SHALL 覆盖整棵技能树（`SKILL.md` + `references/**` + 声明的 `skill.files`）；不一致时 SHALL 被 `scripts/check-tide-skill-sync.mjs` 判为漂移并给出一行修复命令，MUST NOT 静默通过。

#### Scenario: 版本漂移被发现

- **WHEN** pack 源 version 为 1.6.0、安装副本为 1.5.0
- **THEN** 脚本报漂移、指名文件与两侧版本，输出一行**可执行**的修复命令 `node scripts/check-tide-skill-sync.mjs --fix`
- **AND** MUST NOT 输出 `facet install tide-guide`：第一方 guide pack 不在市场，且安装器只写 `SKILL.md`、不落 `references/`——给一条跑不通的命令等于让人再踩一次

#### Scenario: 整棵技能树都参与比对

- **WHEN** 安装副本缺 `references/*.md`，或源里已删的文件仍留在副本里
- **THEN** 判为漂移（`missing` / `extra`），`--fix` 补齐缺失并删除残留，使两侧文件集合与内容逐一相等

#### Scenario: 负例自证

- **WHEN** 人为修改安装副本一个字节
- **THEN** 脚本必报违例（证明判据不是恒绿）

#### Scenario: 同步后一致

- **WHEN** 重装 pack 后再次运行脚本
- **THEN** 全部技能 hash 与 version 一致，退出码 0
