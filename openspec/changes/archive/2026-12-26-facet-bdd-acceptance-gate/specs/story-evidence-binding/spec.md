## ADDED Requirements

### Requirement: 全场景声明覆盖门禁（open 阻断 / 归档冻结）

当 open change 的 `proposal.md` 声明了蓝图故事时，系统 SHALL 核对该 change 的 `acceptance.yaml` 是否声明该故事全部场景；缺任一场景 MUST 产出 `SCENARIO_NOT_DECLARED` error（`check-product-blueprint changes --strict` 非零退出），`tide-archive-sweep` 归档判定 MUST 以 `acceptanceOk=false` 拒绝归档。`story: none` 或未声明故事的 change MUST 不触发门禁；已归档历史缺声明 MUST 仅作为审计债务，不追溯判红。

#### Scenario: open change 缺 acceptance.yaml 或漏场景即红

- **WHEN** open change 声明了故事的 2 条场景，但 `acceptance.yaml` 缺失或只声明其中 1 条
- **THEN** `check-product-blueprint changes` 退出 1 并报缺失场景的 `SCENARIO_NOT_DECLARED`；只声明 2/2 时退出 0

#### Scenario: 归档判定与历史冻结

- **WHEN** 归档候选 change 的 `acceptanceOk=false`；或检查历史归档 change 缺 `acceptance.yaml`
- **THEN** `archiveDecisionFor` 返回 `ready=false` 且 reason 指明 `acceptance coverage missing`；历史归档仅计入审计债务，不报覆盖 error

### Requirement: 声明覆盖审计 CLI

系统 SHALL 提供 `node scripts/tide-audit-acceptance.mjs [--root <dir>] [--blueprint <id>] [--json] [--limit N]`，输出 `story-acceptance-audit/1`：场景声明总数/已声明/缺失/覆盖率、完整覆盖故事数、change 有/无声明数、open 门禁失败数、归档缺声明债务与缺失故事清单。

#### Scenario: 审计输出与 O11 声明收口

- **WHEN** 运行审计 CLI 并检查 `long-term-collaboration` 蓝图
- **THEN** 返回 `story-acceptance-audit/1` 汇总与缺声明故事；`us-collab-metrics-regression` 的 2 条场景全部声明且 `fullyDeclared=true`；归档缺声明债务显式可见

### Requirement: 看板声明覆盖读面

`buildBoard` MUST 读取本地 change 的 `acceptance.yaml` 声明并传给 `boardDocument`；board MUST 输出 `acceptance` 汇总与每故事 `scenarioCoverage{total,declared,missing}`（无声明时 `available=false`/`null`，不伪造 0）。`GET /api/tide/stories` MUST 透传二者；`observability.html#bdd-acceptance` MUST 展示覆盖率与缺声明故事清单。声明覆盖率与执行证据覆盖率分开显示；CI raw 证据继续由 Tide 侧 `verify-evidence-map/1` 受管映射消费。

#### Scenario: 看板声明覆盖读面

- **WHEN** 请求 `GET /api/tide/stories` 或打开 `observability.html`
- **THEN** 响应含 `acceptance` 汇总与每故事 `scenarioCoverage`，看板显示场景声明覆盖率、完整覆盖故事、缺声明数与缺声明故事表；读不到声明时显示明确错误而非 0%