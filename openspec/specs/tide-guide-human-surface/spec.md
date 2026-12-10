# tide-guide-human-surface Specification

## Purpose
定义 tide 动词技能的人读面合同：SKILL.md 正文写给「人」看，允许人只看正文就完成一次 dispatch→status→merge；agent 才需要的内部枚举、判定函数与 JSON 形状下沉到 references/，并由安装同步闸保证人读面在 harness 里不漂移。

## Requirements

### Requirement: SKILL.md 是人读面

四份 tide 技能（`tide-dispatch` / `tide-status` / `tide-ask` / `tide-merge`）的 `SKILL.md` 正文 SHALL 按人读骨架组织：何时用 → 一条命令 → 人话输出样例 → 人会犯的错 → 失败了怎么办。每份正文 MUST NOT 超过 60 行（不含 frontmatter）。

#### Scenario: 人只读正文就能操作

- **WHEN** 一个人只读 `tide-merge/SKILL.md`（不打开 references/）
- **THEN** 能答出「能不能合、敲哪条命令、哪些 git 动作禁止」，无需理解 gate 枚举

#### Scenario: 正文长度受控

- **WHEN** 检查四份 SKILL.md 正文行数
- **THEN** 每份 ≤60 行；超限即判违例并指名文件

### Requirement: 内部语义下沉到 references/

agent 消费的内部语义（gate 四态枚举、四项检查、`assertMergeAllowed` / `MERGE_REQUIRES_CONDUCTOR` / `env_gated_pending`、runner/fleet/pairing/capacity、queueHealth 判读、JSON 形状）SHALL 放在各技能的 `references/*.md`，MUST NOT 出现在 SKILL.md 正文。正文被拒原因 MUST 译成人话，MUST NOT 只给错误码。

#### Scenario: 正文无内部术语黑名单

- **WHEN** 对 SKILL.md 正文扫描黑名单：`assertMergeAllowed`、`MERGE_REQUIRES_CONDUCTOR`、`env_gated_pending`、`TIDE_SESSION_MAX`、`pairId`、`queueHealth`
- **THEN** 零命中；命中即报违例并指名文件与行

#### Scenario: 信息不丢失

- **WHEN** 比对下沉前后四份技能的总信息章节
- **THEN** 原 gate 四态表、assertMergeAllowed 语义、并行度三要素、跨仓配对规则在 `references/` 中全部可找到

#### Scenario: 拒绝原因可读

- **WHEN** 正文描述「不能合」的情形
- **THEN** 给人话原因（如「gate 还没判，任务只是 ready」），MUST NOT 只打印 `MERGE_GATE_NOT_PASS`

### Requirement: 样例输出与真实 CLI 对拍

SKILL.md 中的命令与输出样例 SHALL 与当前 `tide`/`tide` CLI 的实际人读输出一致；正文示例 MUST NOT 展示数据库主键作为唯一标识。

#### Scenario: 样例含 change 名称

- **WHEN** 检查正文中的 `tide status` / `tide list` 输出样例
- **THEN** 样例行首为 change 名称（如 `facet-components`），内部 id 仅在行尾括号出现

#### Scenario: 样例命令真实可执行

- **WHEN** 逐条复制正文的 `tide` 命令执行
- **THEN** 命令均可解析（未知子命令/错误 flag 视为违例）

### Requirement: 安装副本与 pack 源同步可判

技能 pack 源（`packs/tide-guide/skills/`）与各 harness 安装副本（如 `~/.claude/skills/tide-*`）SHALL 逐文件 hash 与 version 一致；不一致时 SHALL 被 `scripts/check-tide-skill-sync.mjs` 判为漂移并给出一行修复命令，MUST NOT 静默通过。

#### Scenario: 版本漂移被发现

- **WHEN** pack 源 version 为 1.4.0、安装副本为 1.2.0
- **THEN** 脚本报漂移、指名文件与两侧版本，输出一行**可执行**的修复命令 `node scripts/check-tide-skill-sync.mjs --fix`
- **AND** MUST NOT 输出 `facet install tide-guide`：第一方 guide pack 不在市场（实测 `Agent not found`），且安装器只写 `SKILL.md`、不落 `references/`——给一条跑不通的命令等于让人再踩一次

#### Scenario: 整棵技能树都参与比对

- **WHEN** 安装副本缺 `references/*.md`，或源里已删的文件仍留在副本里
- **THEN** 判为漂移（`missing` / `extra`），`--fix` 补齐缺失并删除残留，使两侧文件集合与内容逐一相等

#### Scenario: 负例自证

- **WHEN** 人为修改安装副本一个字节
- **THEN** 脚本必报违例（证明判据不是恒绿）

#### Scenario: 同步后一致

- **WHEN** 重装 pack 后再次运行脚本
- **THEN** 四份技能 hash 与 version 全一致，退出码 0
