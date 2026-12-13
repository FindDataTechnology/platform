# product-blueprint Specification

## Purpose
定义产品蓝图工件：YAML 声明「为什么造这个产品、给谁、做成什么样、明确不做什么」，含用户故事数组，经 strict 机检，生命周期独立于 OpenSpec change。

## Requirements

### Requirement: 产品蓝图以 YAML 声明

系统 SHALL 支持 `product-blueprints/<product>.yaml` 形态的产品蓝图：顶层含 `vision`（一句话价值）、`problem`（要解决的真问题）、`outcomes[]`（期望结果，人可判）、`roles[]`（谁用，每个角色至少一句「他要什么」）、`out_of_scope`（明确不做什么，防蔓延）、`user_stories[]`（见 user-story-acceptance）。文件 MUST 可被人直接编辑，也 MUST 经机器校验。

#### Scenario: 最小蓝图通过 strict

- **WHEN** 编写含 vision/problem/outcomes/roles/out_of_scope 与 ≥1 条 story 的 YAML
- **THEN** `check-product-blueprint --strict` 退出 0

#### Scenario: 缺关键字段即红

- **WHEN** 蓝图缺 `out_of_scope` 或缺 `roles`
- **THEN** 校验器非零退出并指名缺失字段（缺 out_of_scope 是硬红——「不做什么」是防蔓延必需）

### Requirement: 蓝图生命周期独立于 change

产品蓝图 SHALL 存放于 `product-blueprints/`，MUST NOT 建于 `openspec/changes/` 内；change 归档 MUST NOT 连带蓝图归档；蓝图修订通过自身的版本记录（`version` 字段 + 可选 changelog 段）留痕。

#### Scenario: change 归档不触及蓝图

- **WHEN** 归档一个关联了某故事的全部 change
- **THEN** 蓝图文件与该故事的 `links.changes[]` 保持不变（关系仍可追溯，归档的是 change 不是故事）

### Requirement: 蓝图可引用平台能力图

蓝图的 `uses` 段（可选）SHALL 可引用平台能力图的三种物种：`domains[]`（领域 id）、`components[]`（facet-components 的组件 id）、`capabilities[]`（能力轴 slug）。引用 id SHALL 由校验器与来源交叉核验（引用不存在的 id 即红）。

#### Scenario: 引用领域可核

- **WHEN** 蓝图 `uses.domains: ["serious-text"]`
- **THEN** 校验器确认该域存在于平台能力图；不存在则红并指名

### Requirement: 蓝图版本与变更留痕

蓝图 SHALL 含 `version`（单调递增）与可选 `history[]`（每条：version、日期、一句话变更理由）。校验器 SHALL 在 version 未递增而内容变化时报警（warn 或红，实施时定档）。

#### Scenario: 版本单调

- **WHEN** 比较相邻两次提交的蓝图
- **THEN** version 递增至少 1；未递增而内容变则校验器报出
