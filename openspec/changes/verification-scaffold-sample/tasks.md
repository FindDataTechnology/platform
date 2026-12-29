# Tasks: verification-scaffold-sample

- [ ] 新增 `samples/verification/fan-axial/`：`manifest.yaml`（合 `ability-manifest/1` 六槽）、`metrics.yaml`（指标契约含 owner 待签位）、`sample.csv`（3 行样本）、`check.mjs`（自包含：区间不相交→`fail`、完全包含→`pass`、跨越→`undetermined`、证据缺失→`undetermined`，注释写明「与判定核同语义的内联版」）、`README.md`（十分钟步骤）
- [ ] 新增 `scripts/ability-init.mjs`：`--template fan-axial --out <dir> [--self-check]` 复制模板、打印下一步命令，`--self-check` 就地运行 `check.mjs` 并透传退出码
- [ ] 新增 `scripts/probe-verification-sample.mjs`：`acc-us-vs-sample-fan-1`（空临时目录→生成五文件齐全、`manifest.yaml` 六槽通过、`check.mjs` 输出 `pass` 退出 0、无网络）
- [ ] 同探针补 `acc-us-vs-sample-fan-2`（改越界→`fail` 且非零退出；清空证据→`undetermined` 且非零退出；改回区间内→`pass` 退出 0，证明结果随输入变化）

## 收口

- [ ] 本 change 的探针两条场景全绿
- [ ] `node scripts/check-product-blueprint.mjs --strict product-blueprints/verification-scaffold.yaml` 与 `node scripts/check-story-acceptance-decl.mjs verification-scaffold-sample` 通过
