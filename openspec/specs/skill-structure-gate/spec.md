# skill-structure-gate Specification

## Purpose
TBD - created by archiving change equip-skill-structure-gate. Update Purpose after archive.

## Requirements

### Requirement: Skill 结构闸判六条骨架规则

`scripts/check-skill-structure.mjs` SHALL 对指定 pack 的每个 `SKILL.md` 判定六条结构规则，每条以固定 code 报告：`ENTRY_SELFCHECK`（环境自检段存在且含至少一条只读探测命令）、`INPUT_CONTRACT`（参数缺省与歧义处理写明）、`HANDLE_STATES`（至少两个 state→动作分支，且至少一条分支的动作部分落到可执行动作：反引号命令 / `exit N` / 大写错误码 / 裸 CLI——纯散文不算）、`OUTPUT_CONTRACT`（完成后向用户报告什么）、`GUARDRAILS`（不做清单节）、`ENTRY_TYPES`（模糊进入与明确进入的分型）；另有第七条 `REFERENCE_DANGLING`（正文提到的 `references/<x>.md` 必须相对技能目录或仓库根真实存在；无技能目录上下文时该条不判红）。退出码 SHALL 三态：0 = 全绿或仅白名单内债；1 = 白名单外结构违规（逐条点名 file + code）；2 = 判不出（pack 不存在/无 SKILL.md）。

#### Scenario: 存量技能缺骨架时被点名

- **WHEN** 对 2026-12-15 的 `packs/tide-guide` 跑闸（`tide-status/SKILL.md` 当期无 Input 契约/状态分支/输出契约/guardrails 节）
- **THEN** 输出含该文件的 `INPUT_CONTRACT` `HANDLE_STATES` `OUTPUT_CONTRACT` `GUARDRAILS` 四条 finding，rc=1（未进白名单时），白名单内的文件不计入 rc

#### Scenario: 合规技能全绿

- **WHEN** 对一份六条齐备的 SKILL.md 跑闸
- **THEN** rc=0，无 finding

#### Scenario: 判不出不是通过

- **WHEN** `--pack` 指向不存在的目录，或目录下无任何 SKILL.md
- **THEN** rc=2 并在 stderr 说明原因

### Requirement: 参照系回归——openspec 技能过闸率

闸 SHALL 提供 `--reference-dir <dir>` 模式对任意技能目录跑只读报告（不改文件、不影响 rc 语义之外的判据）：对 openspec-* 五份技能跑出结构达标率，作为规则松紧度的校准面。若参照系达标率低于 4/5，说明规则定得过严，MUST 调整规则而不是改参照系文件。

#### Scenario: 参照系校准

- **WHEN** 对 openspec-apply-change / propose / archive-change / explore / sync-specs 五份跑 `--reference-dir`
- **THEN** 报告每份的六条命中情况；达标（无 finding）数 < 4 时，闸输出 `REFERENCE_UNDERFIT` 警告提示规则需放宽

### Requirement: Ratchet 白名单只减不增

`scripts/skill-structure-baseline.json` SHALL 记录存量债（file → codes 数组）。闸对白名单内条目只报告不计红；白名单条目数 MUST 单调递减——任何提交让条目数增加时，白名单校验（闸内置）SHALL 报 `BASELINE_GREW` 并 rc=1。

#### Scenario: 新债不能进白名单

- **WHEN** 某提交把一份原本无债的技能文件加入白名单，或给已有条目追加新 code
- **THEN** 闸报 `BASELINE_GREW`，rc=1

#### Scenario: 消债后白名单收缩

- **WHEN** 某技能改写后六条齐备、白名单条目被移除
- **THEN** 闸对全 pack rc=0，条目数比上一版少
