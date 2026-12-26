---
stories: [us-collab-bdd-acceptance-coverage]
---

# Change: facet-bdd-acceptance-gate

## Why
长期协作层已经具备故事级 verdict、`acceptance.yaml` 声明契约与门禁执行证据，但 BDD 验收层还缺三块闭环：全仓没有可复用的声明覆盖审计，大量 change 只挂故事不声明场景；`check-product-blueprint changes` 只校验已有声明引用是否合法，open change 缺声明/漏场景仍能通过；`/api/tide/stories` 与看板只展示证据覆盖，看不到「哪些故事场景根本没有证据生产者」。O11 归档目录缺 `acceptance.yaml` 就是直接暴露的缺口。与此同时，软件层 verify 的 GitHub CI 模式已在另一会话落地：CI 只产 raw 证据、Tide 侧用 `verify-evidence-map/1` 受管映射消费；BDD 声明覆盖与 CI 映射必须保持解耦但沿同一场景 id 口径兼容。

## What Changes
- 新增纯函数模块 `lib/story-acceptance-audit.js`（`story-acceptance-audit/1`）：`storyScenarioIds`、`acceptanceGateForChange`（open 缺场景 = error；archived 历史 = warning 债务）、`buildAcceptanceAudit`（蓝图/故事/场景声明覆盖与 change 债务明细）、`summarizeBoardAcceptance`。
- 新增磁盘装配 `scripts/lib/story-acceptance-repo.js` 与 CLI `scripts/tide-audit-acceptance.mjs`（`--root` / `--blueprint` / `--json` / `--limit`），输出全仓声明覆盖率、完整覆盖故事数、缺失场景与 change 有/无声明及归档债务。
- 补齐 O11 归档 change `2026-12-26-facet-collab-metrics-regression/acceptance.yaml`，两条场景绑定可执行 `command-succeeds` 测试命令。
- 升级覆盖门禁：`scripts/check-product-blueprint.mjs changes` 对 open change 声明故事但缺 `acceptance.yaml` 或漏场景时报 `SCENARIO_NOT_DECLARED` error；`tide-archive-sweep` 的 `archiveDecisionFor` 增加 `acceptanceOk`，归档前再拦一次；归档历史不追溯判红。
- 读面与看板：`buildBoard` 读取所有本地 change 的 `acceptance.yaml` 声明传入 `boardDocument`，board 增加 `acceptance` 汇总与每故事 `scenarioCoverage{total,declared,missing}`；`/api/tide/stories` 透传 `acceptance` 与 `scenarioCoverage`；`observability.html` 新增 `#bdd-acceptance` 面板展示覆盖率卡片与缺声明故事清单（读不到时显式报错，不伪造 0）。
- 文档与蓝图：`docs/bdd-acceptance-coverage.md`；`long-term-collaboration.yaml` version 12 新增故事 `us-collab-bdd-acceptance-coverage`；新增 OpenSpec change 与 `story-evidence-binding` 主 spec 增量。
- 兼容边界：CI（GitHub Actions）继续只产 raw；Tide 侧 `verify-evidence-map/1` 把 raw 映射成 `verify-evidence-bundle/1`，场景证据沿蓝图 story/scenario id 对齐；本 change 不把 CI 与 Tide schema 耦合，也不把声明覆盖率等同执行证据覆盖率。

## Stories

- `us-collab-bdd-acceptance-coverage` — BDD 验收契约覆盖审计、门禁与看板（自迭代验收层）

## Impacts
- 代码：`lib/story-acceptance-audit.js`（新）、`lib/story-verdict.js`、`scripts/lib/story-acceptance-repo.js`（新）、`scripts/tide-audit-acceptance.mjs`（新）、`scripts/check-product-blueprint.mjs`、`scripts/tide-archive-sweep.mjs`、`scripts/tide-blueprint.mjs`、`facet/tide-human-board.js`、`facet/web/public/observability.html`。
- 测试：`lib/story-acceptance-audit.test.js`（新）、`scripts/test-story-acceptance-audit.mjs`（新）、`lib/story-verdict.test.js`、`scripts/check-product-blueprint.test.mjs`、`scripts/test-archive-sweep-gate.mjs`、`scripts/tide-blueprint.test.mjs`、`facet/tide-human-board.test.mjs`、`facet/observability-html.test.mjs`。
- 数据/文档：O11 `acceptance.yaml`、`product-blueprints/long-term-collaboration.yaml`、`docs/bdd-acceptance-coverage.md`、`openspec/specs/story-evidence-binding/spec.md`。
- 不引入 SQLite；不改变 `storyVerdict` 四态判定语义与既有 gate 四项检查；不修改 CI workflow。