# 任务：tide-gate-judgment-quality

- [x] 1.1 gate 增 lint check（改动文件 biome lint；无入口仓 not_applicable） — **verify**: 带错交付 blocked 且点名 文件:行；干净交付 pass；python 仓 not_applicable（验证：`node --test /tmp/tide-gate-lint.test.mjs` 7/7 绿；带错 dirty.js:1 block、干净 clean.js pass、python 仓 not_applicable_lint_entry；`node --test server/tide-gate.test.js server/tide-gate-ci-not-applicable.test.js scripts/test-tide-gate-wire.mjs scripts/tide-env-round.test.mjs scripts/test-probe-tide-gate.mjs` 全绿）
- [ ] 2.1 计划校验增弱判据 WARN（file-contains expect 在 base 已存在 → WARN 带提示） — **verify**: dls 反例真跑出 WARN 命名该判据；强判据不 WARN
