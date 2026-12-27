---
lane: fix
stories:
  - us-ainl-legal-golden-samples
---

# ai-native-language 故事证据：法律方言 + 黄金样本集

## Stories

- `us-ainl-legal-golden-samples` — 作为领域专家，用法律方言表达税则/量刑档，并有公开黄金样本集逐例判定，
  方言语义的正确性由真实数据判，不靠演示。

## Why

法律方言层（`legal-dialect.mjs`：`legal.tax_bracket` / `legal.sentencing_tier` 两个构造 + 显式边界口径）、
黄金样本评测（`golden-eval.mjs`）、真实法条规格与公开样本集（`samples/legal/`、`samples/golden/`）
以及场景探针 `scripts/test-ai-native-language-golden-stories.mjs` 已随 sprint 2026-12-27 pkt-037
（`d9e2498fae`）落地，但蓝图故事 `us-ainl-legal-golden-samples` 没有 `links.changes`，也没有承载它的
change 与 `acceptance.yaml`，场景证据链无法闭合（仍被列为「ready 且无 change 挂」）。

本 change 只补故事证据载体与双侧登记：不改既有故事正文与 `status: ready`，不把故事手改成 `verified`
（由 Tide gate/verdict 按证据判定）。

## What Changes

1. 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 把蓝图两条验收场景 `A1` / `A2` 绑定到
   可复跑探针 `scripts/test-ai-native-language-golden-stories.mjs`。
2. `product-blueprints/ai-native-language.yaml`：`us-ainl-legal-golden-samples` 登记
   `links.changes: [ai-native-language-golden-samples-evidence]`（蓝图版本 2→3，追加 history；status 保持 ready）。
3. `research/ai-native-language/samples/README.md`：补法律方言规格（`legal/`）与公开黄金样本集（`golden/`）
   的来源、覆盖范围与 CLI 复跑方式，使「公开样本集」可被外部审阅者直接核对。
4. 新增 `specs/ai-native-language-legal-golden-samples/spec.md`，锁住两场景口径与判据可执行性。

## 判据口径

- `A1`（个税累进税率表方言表达 + 各档边界值样本 → 求值与官方速算一致，改错 0.5pp 有区分度）：
  `samples/legal/tax.brackets.ainl` 7 档（超过=exclusive、至=inclusive、顶档无上界），
  `samples/golden/tax.golden.json` 20 条样本（6 个边界值成对 `边界` / `边界+0.01` + 各档内部锚点 + 0 元）
  逐例求值 20/20 绿；期望税额同时等于「×税率−速算扣除数」与独立「超额累进分段求和」两种官方口径，
  边界跨界档位 +1 且税额到分连续；任一档税率 ±0.5pp（7 档 × 2 = 14 个变体）后整套判红且红项恰为该档
  对应用例；CLI `--all` 绿、`--mutate-rate tax.annual.2:+0.5` exit 1 且红项逐例可读。
- `A2`（量刑档跨档边界样本 → 档位归属与最高法解释一致，解释变更只红受影响边界用例）：
  `samples/legal/sentencing.tiers.ainl` 3 档（数额较大/数额巨大/数额特别巨大，法释〔2016〕9号 第一至三条），
  `samples/golden/sentencing.golden.json` 9 条跨档边界/锚点样本逐例归属 9/9 绿（不足三万元无档位）；
  解释变更①（巨大下界 20 万→30 万）仅 `sentencing.boundary.200000` 红、其余 8 例绿；
  解释变更②（特别巨大下界 300 万→500 万）仅 `sentencing.boundary.3000000` 红、其余 8 例绿；
  单侧改动被边界校验 `BOUNDARY_OVERLAP` 拦红并抛 `LegalSpecError`，不静默求值。

## Non-goals

- 不改 `research/ai-native-language/` 的法律方言/评测语义与内核规范文本（`kernel-spec.md` 零改动）；
- 不改故事正文与 `status: ready`，不把故事标成 `verified`；
- 不扩展开篇之外的法条范围（量刑档仅覆盖按数额归入的一般档位，不含「其他较重/严重情节」）。