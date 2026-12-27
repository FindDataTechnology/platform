# ai-native-language-human-ai-shared-surface Specification

## Purpose

锁定 `us-ainl-human-ai-shared-surface`（人机同面）故事的可执行证据口径：以 `research/ai-native-language/` 的等价性评审（真实法条与方言规格→需裁定差异、逐条裁定留痕、空报告判红）和构造级 diff（逐构造 accept/reject、未裁定保基线、合回同一 `.ainl` 文本）为判据对象，并要求声明与蓝图双侧登记，由 Tide gate/verdict 按证据判定故事状态。

## ADDED Requirements

### Requirement: 人机同面故事以等价性评审与构造级 diff 的真实原型为可执行证据

ai-native-language 蓝图的 `us-ainl-human-ai-shared-surface` SHALL 以 `research/ai-native-language/`
的 `equivalence.mjs`（等价性评审 + 裁定留痕）与 `diff.mjs`（构造级 diff + 逐构造接受/拒绝）为
证据对象，并挂在 `ai-native-language-story-evidence` change 下；场景判据 MUST 可执行，实现或
样本缺失时 MUST 具名报红。

#### Scenario: 真实法条等价性评审产生需裁定差异并有裁定记录，空报告判红（A1）

- **WHEN** 运行 `node scripts/test-ai-native-language-stories.mjs --story us-ainl-human-ai-shared-surface --scenario A1`
- **THEN** 退出 0：真实个税法条与对应法律方言规格经 `reviewEquivalence` 至少产生一条需裁定差异
  （含 `EQUIV_BOUND_MISMATCH` / `EQUIV_RANGE_INCOMPLETE` / `EQUIV_MODALITY_UNGROUNDED` /
  `EQUIV_VALUE_UNENCODED`），未裁定前 `needs_adjudication`；逐条裁定后 `adjudicated` 并写出
  `ai-native-adjudication-record/1` 裁定记录（API 与 CLI 均真实落盘回读）；0 差异空报告判红
  `EQUIVALENCE_REPORT_EMPTY`

#### Scenario: AI 规格改动以构造级 diff 呈现且人可逐构造接受/拒绝（A2）

- **WHEN** 运行 `node scripts/test-ai-native-language-stories.mjs --story us-ainl-human-ai-shared-surface --scenario A2`
- **THEN** 退出 0：对真实方言规格基线与 AI 生成的同语法修订跑 `diffSpec`，构造级 diff 逐字段给出
  before → after 与行号（未变化字段不出现）；`applyDiffDecisions` 逐构造 `accept` / `reject`，
  未裁定构造保持基线不静默合入，合入文本仍由同一 `parse` 解析为同一 `.ainl` 规格；决定写入
  `ai-native-adjudication-record/1`（kind=construction-diff）；非法/未知决定报错；CLI 落盘回读一致

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs ai-native-language-story-evidence`
- **THEN** 2 条 dotted 场景声明（`us-ainl-human-ai-shared-surface.A1` / `.A2`）valid；
  `product-blueprints/ai-native-language.yaml` 的 `us-ainl-human-ai-shared-surface` 的
  `links.changes` 含 `ai-native-language-story-evidence`，且 `status` 仍为 `ready`