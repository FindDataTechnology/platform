---
story: none
story_exempt_reason: "纯工具/测试基建：collector 提交前仓库门（lint/locales）——交付回路机制面，产品故事由 tide 蓝图另行承接"
---
# Proposal: add-collector-repo-gates

## Why（数据）

- **事故链**：memo §B5
  （`openspec/changes/tide-runtime-optimization-set/notes/2026-12-12-b7-optimization-memo.md:45-49`）
  ：2.1 的 collector 用白名单提交保住了 586 行产物，但没跑 biome/locales，两处 FIXABLE
  lint 直接红了一刀公开快照 `49b52e78`（本仓可查：`git log -1 49b52e785` →
  `2026-12-12 21:44:39 +0800 snapshot: paas gitee/main d4f902a26`）。
- **代码锚点**：collector 的提交函数 `commitDelivery`
  （`scripts/tide-run-backlog.mjs:546`）在 `:575` `git add -A -- <白名单路径>`、
  `:594` `git commit -q --no-verify -m ...`——**`--no-verify` 显式跳过全部 git hook**，
  且函数体内对 `lint-changed.mjs` / `biome` / `check-locales` 零调用（缺席证明：
  `git grep -n "lint-changed\|check-locales\|biome" -- scripts/tide-run-backlog.mjs`
  零命中）。调用点 `:3199` 只在 gate pass 后提交，没有任何仓库门。
- **口径修正（memo 与代码对账）**：memo 写「若 facet/web 有变化」，但仓内 locale 门实际判的
  是 `web/src/locales` 与 `app/src/i18n` 两棵树（`scripts/check-locales.js:25-47`；
  `facet/web` 下今天无 locales 目录）。本 change 以代码为真源：locale 门按
  `check-locales.js` 实际覆盖面触发。
- **仓内已有门现成可复用**：`scripts/lint-changed.mjs --files a b c`（CI 入口形态，
  `:17` 用法注释；`:104` `--files` 分支；`:31-32` 判码文件口径；`:165` biome 二进制
  `node_modules/.bin/biome`）；`scripts/check-locales.js`（`package.json:27` 接
  `check:locales`；`:25-47` 判 web 与 app 两棵 locale 树）。两门都已存在——本 change
  只补「collector 提交前必须过它们」的接线与断言。
- **为什么必须现在**：`--no-verify` 使 pre-commit/pre-push 钩子对 collector 不可见，
  这是唯一绕过仓库门自动化的提交路径（worker 自己不提交，见 tide-worker-commit-discipline）。

## What Changes

1. **纯决策函数 `collectorGatePlan({ files, hasBiome })`**（新文件
   `scripts/lib/collector-gates.mjs`，无副作用）：按 `lint-changed.mjs` 的
   `isCode()` 口径（`CODE_PATH`/`CODE_EXT`，`:31-32`）分出代码文件；
   `check-locales` 仅在改动触及 locale 树（`web/src/locales/`、`app/src/i18n/`）时纳入。
   返回 `{ biomeFiles, locales }`。
2. **collector 提交前跑门**：`commitDelivery` 在 `git commit` 之前，对 `plan.files` 里的
   代码文件执行 `node scripts/lint-changed.mjs --files ...`（沿用它的 biome 判定与退出码），
   对 locale 树改动执行 `node scripts/check-locales.js`；任一非零 → 不提交，返回
   `{ committed: false, reason: "repo_gate_failed", gateOutput }`——worktree 保持原样，
   red 快照被挡在 collector 内。
3. **与 gate 的独立性**：仓库门在卡 gate pass **之后**、`git commit` **之前**执行；
   gate 判定逻辑零改动。
4. **缺 biome 二值的诚实处理**：`node_modules` 未安装时 `lint-changed.mjs:166-175` 本身
   exit 1（自己的失效必须响）；collector 把该结果按门失败处理并在日志点名原因——
   与本包交付纪律「失败必须大声」一致，不静默放行。

## Impact

- 代码面：`scripts/lib/collector-gates.mjs`（新）、`scripts/tide-run-backlog.mjs`
  （`commitDelivery` 内接线，`:546-610`）、`scripts/test-collector-gates.mjs`（新）。
- 行为面：collector 提交变慢一次 biome 检查（仅本卡改动文件）；lint 违规的交付
  从此停在 collector，不再红快照。
- 零行为变化：无 lint 违规时输出一字节不变；`--no-verify` 保留（hook 可能改文件，
  collector 只对判过的快照负责——门是我们显式跑的，不是 git hook）。
- 基线：远端 main=`444987dd503bd3bfa945b7b2234c8c3397cca550`。

## 判据

- `node --test scripts/test-collector-gates.mjs` rc=0，覆盖正例（含代码文件→biome 名单）、
  负向对照（纯文档提交→空 plan、不跑门；locale 无关改动→locales=false）。
- 既有 collector 测试不回归：`node --test scripts/test-auto-regate.mjs`、
  `node --test scripts/test-tide-regate.mjs` 仍绿（两测试以源码锚点断言 commitDelivery
  结构，`scripts/test-auto-regate.mjs:234-237`）。
- `npx openspec validate add-collector-repo-gates --strict` rc=0。
