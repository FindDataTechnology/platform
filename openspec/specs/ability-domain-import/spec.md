# ability-domain-import Specification

## Purpose
把领域目录（domains.json）中的 Ability 声明与真实 skills 内容汇总为可审计的导入报告，并支持幂等 apply 发布 ready manifest。

## Requirements

### Requirement: 领域能力声明可转为可校验的 ability manifest

`scripts/ability-domain-import.mjs` SHALL 读取 domains.json 的 abilities 声明与 skills-catalog 元数据，把技能文件内容真实嵌入 manifest；技能齐全的能力产出 `ready` 且能通过 `validateAbilityManifest`，缺少任一技能的能力产出 `blocked` 并列出 missingSkills，绝不生成占位 skill。

#### Scenario: 技能齐全迁移 ready，缺技能 blocked

- **WHEN** 某个 domain ability 的全部 skills 在 `--skills-dir` 中存在 `SKILL.md`，另一个 ability 缺至少一个 skill
- **THEN** 报告前者 `status=ready` 且 manifest 通过 `validateAbilityManifest`，后者 `status=blocked` 且 `missingSkills` 列出缺失技能；`--apply` 只发布 ready 项

### Requirement: 幂等发布与 pack 绑定建议

`--apply` SHALL 在发布前检查同 id 同版本是否存在并跳过，不得重复提交或覆盖不可变版本；报告 SHALL 按 domains.json 的 packId 聚合 `packBindings` 的 `abilityRefs`。

#### Scenario: 重复 apply 不重复发布

- **WHEN** 对同一批 ready manifest 连续执行两次 `--apply`
- **THEN** 第二次全部跳过，HTTP POST 次数不增加；packBindings 按 packId 汇总对应 ability id，range 为 "*"
