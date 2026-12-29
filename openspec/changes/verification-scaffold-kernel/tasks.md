# Tasks: verification-scaffold-kernel

- [ ] 新增 `lib/verification-kernel.js`：按 `docs/verification/contracts.md` D1.1 五步实现 `evaluate`（缺证据/等级不足/区间不相交/完全包含/跨越边界），导出 `VERDICT_REASONS` 封闭枚举
- [ ] 新增 `combine(verdicts)`：父 `state` 取最弱环（同时存在 fail 与 undetermined 时取 fail 并全部记入 `demoted_by`），父 `bound=max(children.bound)`，`reason=weakest_child`
- [ ] 新增 `scripts/probe-verification-kernel.mjs`：`acc-us-vs-kernel-tri-state-1` 覆盖缺证据→`undetermined`/`missing_evidence`、L2 超等级→`no_verifier`、区间内含→`pass` 三种结果
- [ ] 同探针补 `acc-us-vs-kernel-tri-state-2`：`[pass,undetermined]` 组合→父 `undetermined`/`weakest_child` 且父 `bound>=0.9`、`demoted_by` 含该子件；`[pass,fail]`→父 `fail`；全 pass→父 `pass`
- [ ] 新增 `docs/verification/kernel.md`：判定顺序、reason 枚举、组合规则，与 D1 同源

## 收口

- [ ] 本 change 的探针两条场景全绿
- [ ] `node scripts/check-product-blueprint.mjs --strict product-blueprints/verification-scaffold.yaml` 与 `node scripts/check-story-acceptance-decl.mjs verification-scaffold-kernel` 通过
