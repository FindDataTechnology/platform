# 任务：tide-dashboard（需求输入与立账壳）

> 本轮（2026-12-12 18:30 波次）在本壳内只做三件事：蓝图 v4 五故事、立载体 change、点火。
> 18:37 返工波次补第四件：按 operator note 复核载体 change 的 spec delta / tasks.yaml 负例 / strict / 点火。
> 实施卡在 `openspec/changes/add-human-tide-board/tasks.yaml`，不在本壳。

- [x] 1.1 蓝图 v4：五条人性化故事写进 `product-blueprints/tide-dashboard.yaml`（version 3→4，history 声明式重写条目；r-owner 角色；uses.domains=facet；三条诚实 out_of_scope），每条带 so_that + 三段式 acceptance + links.changes=add-human-tide-board
  - 验证：`node scripts/check-product-blueprint.mjs --strict product-blueprints/tide-dashboard.yaml` → `OK — 9 story(ies), version 4` / `✔ strict 通过`（exit 0）
- [x] 1.2 故事↔change 双侧登记过机检：载体 change `proposal.md` frontmatter `stories:` 与 `## Stories` 段逐条对上
  - 验证：`node scripts/check-product-blueprint.mjs changes --strict` → `✔ strict 通过`（exit 0）
  - 负向对照：把蓝图 links 改成不存在的 `add-human-tide-board-nope` 后重跑 → `RELATION_ONE_SIDED` + 5×`RELATION_CHANGE_UNKNOWN` 逐条点名（改后已还原）
- [x] 1.3 载体 change `add-human-tide-board` 四件套 + `tasks.yaml` 四卡（1.1 数据面 / 2.1 前端与写面 / 3.1 验收 / 4.1 审核），spec delta 七条 Requirement 全带可执行 Scenario
  - 验证：`openspec validate add-human-tide-board --strict` → `Change 'add-human-tide-board' is valid`（exit 0）
  - 验证：`node -e "import('./server/tide-task-plan.js')..."` 用派发器同一校验器读 tasks.yaml → `ok: true`，needs 链 `1.1 → 2.1 → 3.1 → 4.1`
- [x] 1.4 点火：载体 change 已进台账（首派可发现），报告落 `notes/2026-12-12-proposer-report.md`
  - 验证：`node scripts/tide.mjs drive --first-dispatch --dry-run` → 列表里**没有** `add-human-tide-board`（另有 5 个 first_dispatch 候选，与本 change 无关）
  - 验证：`node scripts/tide.mjs list --wave backlog-1797071519229-np73gj` → 5 行：`--1.1 [offered]`、`--2.1/--3.1/--4.1/--merge [queued]`；登记用 `tide-run-backlog --limit 0`，零派发（未起 worker）

## 2. 返工核对（18:37 波次，operator note 四项）

- [x] 2.1 ① spec delta 复核：`openspec/changes/add-human-tide-board/specs/tide-human-board/spec.md` 七条 Requirement 全带 `#### Scenario`；按巡检①补两条负例——attention 上报 `intervention.available`（:24）、非 loopback 不渲染介入按钮（:105）
  - 验证：`openspec validate add-human-tide-board --strict` → `Change 'add-human-tide-board' is valid`（exit 0；openspec 2.1.0）
  - 说明：operator note 写的路径是 `specs/human-tide-board/spec.md`，仓内实际能力目录是 `tide-human-board`（proposal/blueprint/卡三处一致），按现名保留
- [x] 2.2 ② tasks.yaml 负例可判：1.1 补 `intervention-gate-test-present`（:46）+ `intervention-gate-negative`（:50）；2.1 补 `view-uses-intervention-gate`（:85）、`hosted-negative-test-present`（:89）、`hosted-intervention-route-404`（:93）——`file-contains` 与 `--test-name-pattern` 成对，防 0 命中假绿
  - 验证：`node -e "loadTaskPlanFile(tasks.yaml)"` → `ok 4`，`1.1->2.1->3.1->4.1`，acceptance 9/7/4/2 条
- [x] 2.3 ④ 点火刷新：旧波次 5 卡 acceptance 是旧快照，用 `tide-run-backlog --limit 0 --allow-in-flight` 重新登记到 wave `backlog-1797071811360-abjzjd`（5 行：1.1 offered / 2.1、3.1、4.1、merge queued），零派发
  - 验证：`node scripts/tide.mjs drive --first-dispatch --dry-run` → 5 个 launch 不含 `add-human-tide-board`（已可发现）
- [x] 2.4 白名单外交付：`openspec/changes/add-human-tide-board/**` 已由并行 proposer lane 在 `a4471cda4` 提交；本卡核实负例改动在该 commit 的字节里（tasks.yaml :50/:85/:93，spec :24/:105），本卡自身不提交
