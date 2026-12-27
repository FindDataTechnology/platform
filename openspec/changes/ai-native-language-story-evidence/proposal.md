---
lane: fix
stories:
  - us-ainl-human-ai-shared-surface
---

# ai-native-language 故事证据：人机同面

## Stories

- `us-ainl-human-ai-shared-surface` — 作为裁定者，人和 AI 读写同一份 `.ainl` 规格，AI 改动以构造级 diff 呈现并由人逐构造裁定（等价性评审 + 构造级 diff）。

## Why

`us-ainl-human-ai-shared-surface` 的实现原型已在 `research/ai-native-language/` 落地
（`diff.mjs` 构造级 diff 与逐构造 accept/reject、`equivalence.mjs` 等价性评审与裁定留痕、
`shared-surface.md` 契约说明、`samples/equivalence/` 真实法条与方言规格样本），但蓝图故事
没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，场景证据链无法闭合。

本 change 只补故事证据载体与可复跑场景判据：不改既有故事正文与 `status: ready`，不把故事
手改成 `verified`（由 Tide gate/verdict 按证据判定）。

## What Changes

1. `product-blueprints/ai-native-language.yaml`：`us-ainl-human-ai-shared-surface` 登记
   `links.changes: [ai-native-language-story-evidence]`（蓝图版本 1→2，追加 history）。
2. 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 绑定蓝图两条验收场景
   `A1` / `A2` 到可复跑探针。
3. 新增 `scripts/test-ai-native-language-stories.mjs`：真实加载 `research/ai-native-language/`
   的等价性评审 / 构造级 diff 实现与真实法条样本，逐场景断言（含 CLI 与真实磁盘裁定记录）。
4. 修 `research/ai-native-language/{diff,equivalence}.mjs` CLI 参数解析：末尾布尔标志 `--json`
   原先被当成空值吞掉（`if (flags.json)` 为假，输出退化成人读文本），改为不吞后续参数的真布尔标志，
   并补研究单测 `cli-json` / `equivalence-cli` 钉住。
5. 新增 `specs/ai-native-language-human-ai-shared-surface/spec.md`，锁住两场景口径与判据可执行性。

## 判据口径

- `A1`（真实法条 + 对应方言规格 → 等价性评审）：读真实个税预扣率表法条片段
  `samples/equivalence/tax.statute.txt` 与对应方言规格 `tax.dialect.ainl`（`legal.tax_bracket`），
  评审至少产生一条 `requiresAdjudication: true` 的差异（含 `EQUIV_BOUND_MISMATCH` /
  `EQUIV_RANGE_INCOMPLETE` / `EQUIV_MODALITY_UNGROUNDED` / `EQUIV_VALUE_UNENCODED`），未裁定前
  `verdict=needs_adjudication`；逐条裁定（`equivalent|amend|escalate` + 裁定者 + 理由）后
  `ok=true, verdict=adjudicated` 并写出 `ai-native-adjudication-record/1` 裁定记录（含 CLI 真实落盘回读）；
  空报告（0 条差异）判红 `EQUIVALENCE_REPORT_EMPTY`；量刑档样本同样产生需裁定差异且
  「以上/以下」与 `bound_inclusive` 一致不误报。
- `A2`（AI 生成一版规格改动 → 人审）：以真实方言规格样本为基线，对 AI 生成的同语法修订跑
  `diffSpec`，改动以构造级 diff 呈现（`clause:<id>#<field>` 字段级 before → after 与行号定位、
  新增子句 `clause:<id>`，未变化字段不出现）；`applyDiffDecisions` 支持逐构造 `accept` / `reject`，
  未裁定构造保持基线不静默合入，合入结果是同一 `.ainl` 文本并由同一 `parse` 回读；逐条决定 +
  裁定者 + 理由 + 时间写入 `ai-native-adjudication-record/1`（kind=construction-diff）；未知项 /
  非法决定 / 缺裁定者 / 缺理由报错；CLI 真实落盘回读一致。

## Non-goals

- 不改 `research/ai-native-language/` 既有评审/构造级 diff 语义与内核规范文本（除上述 CLI 布尔标志解析缺陷）；
  不新增产品线实现；
- 不改故事正文与 `status: ready`，不把故事标成 `verified`；
- 不做通用 NL→规格的全自动无损翻译（研究期边界不变）。