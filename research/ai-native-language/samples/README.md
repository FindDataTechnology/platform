# ai-native-language kernel samples

原文片段来自：

- 个人所得税预扣率表（综合所得适用）/ 速算扣除数解释片段（`tax.*.ainl`）；
- 量刑档位解释原文片段「判处三年以上十年以下有期徒刑」（`sentencing.*.ainl`）。

`*.undisambiguated.ainl` 为未消歧版本，`diagnose.mjs --samples` 逐条断言三类诊断码
`MODALITY_AMBIGUOUS` / `BOUND_UNSPECIFIED` / `DIALECT_LEAK` 每码至少红一次；`*.disambiguated.ainl`
为显式声明后的版本，断言零诊断。与 `diagnose.test.mjs` 的负例自证共同证明检查器不恒红。

## 等价性评审样本（`equivalence/`）

同一批真实法条原文片段与对应的**法律方言规格**（经 `createDialectExtension` 扩展点注册，
内核规范文本零改动），用于 `equivalence.mjs` 的等价性评审与裁定留痕：

- `equivalence/tax.statute.txt` + `equivalence/tax.dialect.ainl`：个税预扣率表原文与方言规格
  （`legal.tax_bracket`）；评审产生需裁定差异（边界口径「超过」vs `bound_inclusive`、缺上界构造、
  未编码的 10% 比例、法条无情态词而规格声明 `permission`）。
- `equivalence/sentencing.statute.txt` + `equivalence/sentencing.dialect.ainl`：量刑档解释原文
  「判处三年以上十年以下有期徒刑」与方言规格（`legal.sentencing_tier`）；中文数字被解析为区间
  `[3, 10]`，产生缺上界与情态无依据两条差异，且「以上/以下」与 `bound_inclusive` 一致不误报。

```bash
node research/ai-native-language/equivalence.mjs \
  --statute research/ai-native-language/samples/equivalence/tax.statute.txt \
  --spec research/ai-native-language/samples/equivalence/tax.dialect.ainl \
  --dialect legal.tax_bracket
```

空报告（0 条差异）判红（`EQUIVALENCE_REPORT_EMPTY`）；逐条裁定（`equivalent` / `amend` /
`escalate`）后才转绿并写出 `ai-native-adjudication-record/1`。

## 法律方言规格与公开黄金样本集（`legal/`、`golden/`）

法律方言层（`legal-dialect.mjs`，经 `createDialectExtension` 扩展点注册，内核规范文本零改动）
用同一份行式 `.ainl` 文本表达税则与量刑档；边界口径逐项显式（`inclusive` / `exclusive`），
省略即 `ParseError`，绝不按「以上/以下」字面默认解释。

- `legal/tax.brackets.ainl`：个人所得税税率表一（综合所得适用）7 档超额累进税率表；
  来源国家税务总局政策法规库。`golden/tax.golden.json` 20 条公开样本：6 个档位上限成对
  `边界`（含本数）与 `边界+0.01`（下一档首个分值）、各档内部锚点与 0 元，期望值按官方速算式
  `应纳税额 = 全年应纳税所得额 × 适用税率 − 速算扣除数`（四舍五入到分）给出。
- `legal/sentencing.tiers.ainl`：贪污、受贿罪「数额较大 / 数额巨大 / 数额特别巨大」三档
  （法释〔2016〕9号 第一条至第三条）；`golden/sentencing.golden.json` 9 条跨档边界/锚点样本，
  覆盖不足三万元无档位与各档边界的含/不含本数归属。

```bash
# 两套件逐例判定（任一用例红 → verdict red，exit 1）
node research/ai-native-language/golden-eval.mjs --all
# 判据区分度负例：把某档税率故意改错 0.5pp → 仅该档对应用例红
node research/ai-native-language/golden-eval.mjs --suite tax --mutate-rate tax.annual.2:+0.5
```

场景判据探针：`scripts/test-ai-native-language-golden-stories.mjs`
（`--story us-ainl-legal-golden-samples --scenario A1|A2`）。
