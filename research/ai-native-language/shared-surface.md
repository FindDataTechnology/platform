# 人机同面（Shared Surface）——构造级 diff 与等价性裁定

> 对应故事：`us-ainl-human-ai-shared-surface`（人机同面）。
> 状态：研究原型（`research/ai-native-language/`，不上产、不部署）。
> 依赖：`parser.mjs`（同一份 `.ainl` 规格文本）、`diagnose.mjs`（内核诊断 + 方言扩展点）。

## 1. 同面原则

人（领域专家 / 裁定者）与 AI（作者）读写**同一份 `.ainl` 规格文本**，不存在第二套机器专用格式：

- AI 的修订就是一版新的 `.ainl` 文本（与基线同一行式语法，同一解析器 `parse`）。
- 人在同一份文本上审阅**构造级 diff**：子句增删按其 id，子句内按构造字段
  `text` / `modality` / `bound` / `threshold` / `range` / `dialect` 逐项列出 before → after 与行号定位。
- 人逐构造接受/拒绝，决定以裁定记录留痕；被接受的构造合回**同一 `.ainl` 语法**的输出文本
  （`formatSpec` 序列化后仍由 `parse` 解析），未裁定构造保持基线、绝不静默合入。

## 2. 构造级 diff（A2）

API（`diff.mjs`）：

```js
import { diffSpec, applyDiffDecisions, formatDiff } from "./diff.mjs";

const diff = diffSpec(baseText, proposedText);   // { schema, changes[], summary }
// 每个 change:
// { id: "clause:<id>#<field>" | "clause:<id>", clauseId, kind: "field"|"clause",
//   field, action: "change"|"add"|"remove", before, after, line, summary }
console.log(formatDiff(diff));

const merged = applyDiffDecisions(baseText, proposedText, [
  { id: "clause:tax.quick_deduction#modality", decision: "accept", reason: "..." },
  { id: "clause:tax.quick_deduction#bound",    decision: "reject", reason: "..." },
], { adjudicator: "裁定者甲", decidedAt: "2026-12-27T10:00:00.000Z" });
// merged.text    — 合入后的同一 .ainl 文本
// merged.applied / rejected / pending
// merged.record  — ai-native-adjudication-record/1（逐条决定 + 裁定者 + 理由 + 时间）
```

规则：

- 同一子句按 `clause <id>` 对齐，只对值发生变化的构造产项（无变化字段不刷屏）。
- `accept` 应用该构造的 proposed 值；`reject` 保留基线值；未给决定的构造进 `pending` 且保留基线。
- 未知项、重复决定、非法决定（非 `accept|reject`）、缺裁定者、缺理由全部抛错。
- CLI：

```bash
node research/ai-native-language/diff.mjs --base base.ainl --proposed proposed.ainl
node research/ai-native-language/diff.mjs --base base.ainl --proposed proposed.ainl \
  --decisions decisions.json --adjudicator 裁定者甲 --out merged.ainl --record record.json
```

## 3. 等价性评审与裁定留痕（A1）

API（`equivalence.mjs`）：

```js
import { reviewEquivalence, adjudicateEquivalence, writeAdjudicationRecord } from "./equivalence.mjs";

const report = reviewEquivalence({ statuteText, specText, dialect });
// report.differences: 每条至少 { id, clauseId, code, question, statute, spec,
//                               requiresAdjudication: true, adjudicated: false }
// 空报告（0 条差异）判红：ok=false, verdict="red", code="EQUIVALENCE_REPORT_EMPTY"

const decided = adjudicateEquivalence(report, [
  { differenceId: "tax.quick_deduction:EQUIV_BOUND_MISMATCH", decision: "amend", reason: "..." },
], { adjudicator: "裁定者甲", decidedAt: "2026-12-27T11:00:00.000Z" });
// decision ∈ equivalent | amend | escalate（等价 / 修正 / 上报，逐条裁定）
// 全部差异都有裁定记录后 ok=true, verdict="adjudicated"

writeAdjudicationRecord("tax.adjudication.json", decided);
```

对真实法条与对应方言规格，评审从原文事实（数值区间、边界词「超过/以上/以下」、百分比、
情态词「可以/应当/必须」）与规格构造逐项对照，产出需裁定的差异码：

| 码 | 含义 |
| --- | --- |
| `EQUIV_MODALITY_UNGROUNDED` | 法条无对应情态词，规格却声明某情态 |
| `EQUIV_MODALITY_DISAMBIGUATED` | 法条情态词有两种读法（如「可以」），规格替人选了一边 |
| `EQUIV_MODALITY_MISMATCH` | 法条情态与规格声明不一致 / 规格仍歧义 |
| `EQUIV_BOUND_MISMATCH` | 法条边界词口径（「超过」= 排本数，「以上」= 含本数）与规格 `bound` 不一致 |
| `EQUIV_RANGE_INCOMPLETE` | 法条是双端区间，规格只用 `threshold` 表达单端、缺上界 |
| `EQUIV_RANGE_MISMATCH` / `EQUIV_THRESHOLD_MISMATCH` | 规格数值与法条端点不一致 |
| `EQUIV_THRESHOLD_MISSING` / `EQUIV_THRESHOLD_UNGROUNDED` | 法条区间在规格无构造承载 / 规格阈值在法条无来源 |
| `EQUIV_VALUE_UNENCODED` | 法条写明百分比等数值，规格没有结构化构造承载 |
| `EQUIV_CLAUSE_UNMATCHED` | 法条文本与规格子句无法配对 |

判据（`judgeEquivalenceReport`）：

- **空报告判红**：`differences.length === 0` → `ok:false, verdict:"red", code:"EQUIVALENCE_REPORT_EMPTY"`，
  不允许「零差异 = 恒绿」的空转评审。
- 差异未裁完 → `ok:false, verdict:"needs_adjudication", code:"ADJUDICATION_PENDING"`。
- 全部差异有合法裁定记录（`equivalent|amend|escalate` + 裁定者 + 理由）→ `ok:true, verdict:"adjudicated"`。
- 规格本身有内核诊断 → `verdict:"red", code:"SPEC_HAS_DIAGNOSTICS"`。

CLI：

```bash
node research/ai-native-language/equivalence.mjs \
  --statute research/ai-native-language/samples/equivalence/tax.statute.txt \
  --spec research/ai-native-language/samples/equivalence/tax.dialect.ainl \
  --dialect legal.tax_bracket --out report.json
node research/ai-native-language/equivalence.mjs \
  --report report.json --decisions decisions.json --adjudicator 裁定者甲 --out record.json
```

## 4. 样本与证据

- `samples/equivalence/tax.{statute.txt,dialect.ainl}`：个税预扣率表真实原文片段 + 对应方言规格。
  评审至少产生 4 条需裁定差异（`EQUIV_BOUND_MISMATCH` / `EQUIV_RANGE_INCOMPLETE` /
  `EQUIV_MODALITY_UNGROUNDED` / `EQUIV_VALUE_UNENCODED`）；逐条裁定后写出
  `ai-native-adjudication-record/1`。
- `samples/equivalence/sentencing.{statute.txt,dialect.ainl}`：量刑档真实原文片段（中文数字
  「三年以上十年以下」）+ 对应方言规格；产生 `EQUIV_RANGE_INCOMPLETE` 与
  `EQUIV_MODALITY_UNGROUNDED`，且「以上/以下」与 `bound_inclusive` 一致不误报。
- 测试：`diff.test.mjs`（构造级 diff + 逐构造接受/拒绝 + 同面 round-trip）、
  `equivalence.test.mjs`（真实法条差异 + 裁定留痕 + 空报告判红）。
- 场景证据探针：`scripts/test-ai-native-language-stories.mjs`（`change: ai-native-language-story-evidence`，
  `--story us-ainl-human-ai-shared-surface --scenario A1|A2`：真实法条等价性评审 + 逐条裁定留痕 +
  空报告判红；构造级 diff + 逐构造接受/拒绝 + 同一 `.ainl` 回读；均含 CLI 落盘回读）。