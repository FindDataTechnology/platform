# guide-skill-cli-alignment Specification

## Purpose
guide pack（facet-guide / tide-guide）随包分发的 SKILL.md 是各 harness 里最先被读到的 facet/tide 文档，属于 CLI 的分发面：技能里给出的命令示例与 flag 说明必须与真实 CLI 行为一致，pack 维护方必须有落纸的源→副本同步链，防止文档随 CLI 演进而静默腐烂。

## Requirements

### Requirement: SKILL.md 命令示例与真实 CLI 一致

guide pack 中任何 SKILL.md 给出的命令示例（含 `--flag` 取值）MUST 在当前发布的 CLI 上真实可执行或明确标注为「需先配置」。凡 CLI 禁止的调用形态（如 `facet chat --harness <非 dsh|acp>`）MUST NOT 出现在示例中。两种命令对同名 flag 语义不同的（如 `tide dispatch --harness <agent名>` 与 `facet chat --harness dsh|acp`）MUST 在技能中显式点明差异。

#### Scenario: 触发 facet-chat 技能后照抄示例
- **WHEN** 用户在本机 harness 里触发 facet-chat 技能并照抄其第一条 `--harness` 示例命令
- **THEN** 该命令被 CLI 接受并进入会话（不出现 `Unknown option`），或示例本身已写明先经 `facet harness set-default` 配置

#### Scenario: 技能示例引用了已上线的 flag
- **WHEN** CLI 已提供某 flag（如 `tide dispatch --repos`、`--fleet`、`--runner`）且有真实用例
- **THEN** tide-dispatch 技能的说明覆盖该 flag 的用途与用法，技能读者不必翻 `tide --help` 才能发现它

### Requirement: 功能循环的阶段技能完整

参照 openspec 五技能模型（一个功能循环 = propose/apply/sync/archive 阶段技能，每步一个家），tide 的使用循环 SHALL 有完整阶段技能覆盖：dispatch（派波次）→ status/ask（收敛与追问）→ merge（收尾合并）。gate `pass` 之后的收尾步 SHALL 有专门技能，SHALL NOT 只散落在读技能的一句话里。

#### Scenario: gate pass 后用户想合并
- **WHEN** 用户问「波次过了合并好了吗 / 怎么把 worker 分支合进去」
- **THEN** tide-merge 技能被触发并给出收尾步骤（对账收敛产物、合并分支、按仓库纪律同步远端），用户不必在 status/ask 技能里翻找

### Requirement: 源→副本同步链落纸

每个 guide pack MUST 提供 README，写明三件事：SKILL.md 源位置（`packs/<pack>/skills/*/SKILL.md`）、装机副本的位置与同步方式（重装 pack）、内容变更时的版本 bump 约定。README 存在且非空。

#### Scenario: 新 harness 装机者要改技能
- **WHEN** 一位维护者想修正 guide pack 里某条技能说明
- **THEN** 无需询问他人即可从 README 找到源文件位置，知道改完如何同步到本机各 harness 的装机副本，并知道内容变更必须 bump pack manifest 版本
