# 判定核（kernel）

判定核是整套验证脚手架的唯一公共依赖：它把「claim + 证据 + 误差界」折成三态，任何下游（manifest / provider / 标签 / 扫描 / 样板）都消费同一个裁决结构，不允许各自发明「怎么算通过」。

实现：`lib/verification-kernel.js` · 契约：`docs/verification/contracts.md` D1

## 判定顺序（短路，先严后宽）

| # | 条件 | 结果 |
|---|---|---|
| 1 | 无带数值的证据 | `undetermined` / `missing_evidence` |
| 2 | claim 要求的等级高于环境可用等级 | `undetermined` / `no_verifier` |
| 3 | 证据区间与目标区间不相交 | `fail` / `out_of_tolerance` |
| 4 | 证据区间完全落在目标区间内 | `pass` / `within_tolerance` |
| 5 | 相交但不包含 | `undetermined` / `bound_overlaps_target` |

第 3–5 步用区间算，不用点值算：`target ± |target·tolerance|` 对 `value ± bound`。区间跨越边界时判 `undetermined` 而不判「差不多就行」，这是本产品的核心立场——**不确定必须显式**。

## reason 封闭枚举

`within_tolerance` · `out_of_tolerance` · `missing_evidence` · `no_verifier` · `bound_overlaps_target` · `not_implemented` · `unmeasurable_target` · `weakest_child`

新增值必须抬 `verification-verdict` 版本，不允许就地扩枚举。

## 组合（最弱环）

- `state` 取最弱：有 `fail` 取 `fail`；否则有 `undetermined` 取 `undetermined`；全 `pass` 才 `pass`。
- `bound` 取各子件最大（区间只能变宽，不能因为组合而变可信）。
- `demoted_by` 列出全部非 `pass` 子件 id，`reason=weakest_child`。

## 验收

```bash
node scripts/probe-verification-kernel.mjs
```

两条场景都含反例：缺证据、等级不足、跨越边界、含 `undetermined` 的组合。只跑 happy path 不算通过。
