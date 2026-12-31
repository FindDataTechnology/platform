# mobile-parity-aging-and-ledger — 蓝图记账对齐 r25–r27、生产证据入库、给「计划中」加老化

## 为什么

移动端一天跑了 r14–r27（全部合进 `fb86327d63`），但迭代的**记账与门**落后于迭代本身：

1. `product-blueprints/mobile-clients.yaml` 停在 version 19 / history 最后一条 r24；已合入的 r25（登录页三态+44pt）以及两批 r27 生产验收都没登记。
2. 生产实测证据 `evidence/mobile-audit/prod-rollout-r27-{ff04373,38eb4f8}/` 被 `paas/.git/info/exclude:34` 整目录排除，蓝图/门引用的路径是本机独有文件，别人与 CI 都看不到。
3. `scripts/mobile-parity-gate.mjs` 只在「未分类」「引用失效」时生成候选；一旦分类为「计划中」，门永远绿。现在 27 条 × 小程序 / 26 条 × 原生躺在计划中，`parity-candidates.json` 是 `count: 0` —— 这正好绕过了 `S-mobile-version-drift-gate` 想解决的「不符合版本现状」问题。

## 故事

- story: `product-blueprints/mobile-clients.yaml#S-mobile-version-drift-gate`

## 范围

- `scripts/mobile-parity-classification.json`：给每条 `计划中` 状态对象补 `since`（该条首次登记的日期，现有条目统一 `2026-12-30`，此后新增用当天），保持 `schema: mobile-parity-classification/1` 不变。
- `scripts/mobile-parity-gate.mjs`：`evaluateParity` 增加 `now` / `maxPlannedAgeDays`（默认 14 天，可由 `MOBILE_PLANNED_MAX_AGE_DAYS` 覆盖）；`计划中` 且 `since` 早于阈值的条目生成 `kind: mobile-parity-aged-planned` 候选写入 `parity-candidates.json`，并在 md 报告列出「老化计划中」清单；分类本身仍合法（门不因老化判红，避免把决策表变成永不绿的门），候选供 Tide 消费。缺 `since` 的 `计划中` 条目算 problem 判红。
- `scripts/check-product-blueprint.mjs` 或现有 `test/mobile-parity*.test.mjs` 增负例测试：新鲜计划中不产候选、老化计划中产候选、缺 `since` 判红。
- `product-blueprints/mobile-clients.yaml`：升到 version 20，补 r25 + r27 生产验收的 history 条目（含 `sourceCommit fb86327d63`、两批 `11/11 PASS`、诚实列出仍欠的真机/商店/审核材料），给 `S-mobile-version-drift-gate` 补 A3 钉住老化候选行为。
- 把两批 r27 的 `.md` 与 `.json` 摘要（不含 PNG）落到随仓可追踪的 `docs/verification/mobile-r27-rollout/`，蓝图与门引用改为该路径；不修改 `.gitignore`，不提交截图二进制。

## 非目标

- 不实现具体移动端页面（那是另一个 change）。
- 不把老化候选自动转成 Tide 波次；候选只落账，由主会话决定派发。
