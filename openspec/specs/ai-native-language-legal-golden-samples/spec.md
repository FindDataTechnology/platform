# ai-native-language-legal-golden-samples Specification

## Purpose

锁定 ai-native-language 蓝图 `us-ainl-legal-golden-samples` 故事的法律方言层
（`legal.tax_bracket` / `legal.sentencing_tier`）、公开黄金样本集（个税 20 条 / 量刑档 9 条）
与场景判据探针的可执行证据口径，并记录声明与蓝图双侧登记
（`links.changes` 指向已归档的 `ai-native-language-golden-samples-evidence`）。

## Requirements

### Requirement: 法律方言与公开黄金样本集的故事以逐例求值的真实原型为可执行证据

ai-native-language 蓝图的 `us-ainl-legal-golden-samples` SHALL 以 `research/ai-native-language/`
的 `legal-dialect.mjs`（`legal.tax_bracket` / `legal.sentencing_tier` 方言构造与显式边界求值）、
`golden-eval.mjs`（黄金样本逐例判定）与公开样本集 `samples/legal/`、`samples/golden/` 为证据对象，
并挂在 `ai-native-language-golden-samples-evidence` change 下；场景判据 MUST 可执行，实现或样本
缺失时 MUST 具名报红。

#### Scenario: 个税税率表方言表达 + 边界样本逐例求值与官方速算一致，改错 0.5pp 有区分度（A1）

- **WHEN** 运行 `node scripts/test-ai-native-language-golden-stories.mjs --story us-ainl-legal-golden-samples --scenario A1`
- **THEN** 退出 0：`tax.brackets.ainl` 解析出 7 档且边界口径显式（超过=exclusive、至=inclusive、顶档无上界），
  `tax.golden.json` 20 条样本逐例求值 20/20 绿，期望税额同时等于官方速算式（×税率−速算扣除数）与独立
  超额累进分段求和，边界成对样本跨档档位 +1 且税额到分连续；任一档税率 ±0.5pp 的 14 个变体各自整套判红
  且红项恰为该档对应用例；CLI `--all` 绿、`--mutate-rate tax.annual.2:+0.5` exit 1 且红项逐例可读

#### Scenario: 量刑档跨档边界归属与最高法解释一致，解释变更只红受影响边界用例（A2）

- **WHEN** 运行 `node scripts/test-ai-native-language-golden-stories.mjs --story us-ainl-legal-golden-samples --scenario A2`
- **THEN** 退出 0：`sentencing.tiers.ainl` 解析出 3 档（数额较大/数额巨大/数额特别巨大，法释〔2016〕9号
  第一至三条），`sentencing.golden.json` 9 条跨档边界/锚点样本逐例归属 9/9 绿（不足三万元无档位）；
  解释变更 20 万→30 万仅 `sentencing.boundary.200000` 红、300 万→500 万仅 `sentencing.boundary.3000000` 红
  （各余 8 例保持绿）；单侧改动被 `BOUNDARY_OVERLAP` 边界校验拦红并抛 `LegalSpecError`

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs ai-native-language-golden-samples-evidence`
- **THEN** 2 条 dotted 场景声明（`us-ainl-legal-golden-samples.A1` / `.A2`）valid；
  `product-blueprints/ai-native-language.yaml` 的 `us-ainl-legal-golden-samples` 的
  `links.changes` 含 `ai-native-language-golden-samples-evidence`，且 `status` 仍为 `ready`
