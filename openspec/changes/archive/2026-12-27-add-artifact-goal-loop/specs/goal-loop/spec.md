# Spec Delta: goal-loop — Artifact 门禁驱动停机与缺口回流

## ADDED Requirements

### Requirement: Goal Loop 契约 artifacts 声明校验
`goal-loop/1` SHALL 接受可选 `artifacts` 声明（`id/title/description/kind/audience/path/requiredStatus/requireFresh/minRevision/sources/evidence/tags`），默认 `requiredStatus="published"`、`requireFresh=true`、`minRevision=1`；未知字段、非法枚举、重复 id 或非法 `minRevision` MUST 返回 `GOAL_CONTRACT_INVALID` 且不落库。

#### Scenario: 契约声明 artifacts 的默认值与非法值
- **WHEN** 声明包含合法 `artifacts` 的 `goal-loop/1` 契约，或声明含未知字段 / 非法枚举 / 重复 artifact id / `minRevision=0` 的契约
- **THEN** 合法契约归一化出默认 `requiredStatus="published"`、`requireFresh=true`、`minRevision=1`；非法契约返回 `GOAL_CONTRACT_INVALID` 且不落库

### Requirement: Artifact 门禁判定与 Goal 停机语义
系统 SHALL 提供 `goal-loop-artifact-gate/1` 纯核心，按 Artifact Ledger 状态与文件新鲜度判定 `satisfied` 或缺口（`awaiting_review/awaiting_publish/changes_requested/rejected/draft/status_below_required/revision_too_low/missing/archived/missing_file/stale/unchecked`）。声明 artifacts 时门禁 MUST 驱动停机：可执行缺口→`artifact_gaps`，仅待评审/发布→`wait_artifacts`，门禁 `ok` 才 `complete(artifacts_verified)`；自动登记只可提交 `in_review`，缺 store fail-closed 为 `unchecked`。

#### Scenario: 产出物未评审不完成、发布后达标完成
- **WHEN** 目标候选已验证但声明产出物仍为 `draft`/`in_review`，随后产出物被显式评审通过并发布且文件新鲜
- **THEN** 门禁先给出 `awaiting_review` / `awaiting_publish` 缺口候选与 `artifact_gaps` 或 `wait_artifacts`，目标不得 `completed`；发布后门禁 `ok=true`，下一拍 `complete` 且 reason=`artifacts_verified`

#### Scenario: 缺文件、漂移与缺 store 的诚实失败
- **WHEN** 声明产出物文件缺失或登记后被修改导致新鲜度不是 `ok`，或调用方未注入 Artifact store
- **THEN** 门禁分别报告 `missing_file` / `stale` / `unchecked` 缺口并返回 `artifact_gaps` 或维持等待，不得把未达标产出物判为完成

### Requirement: Artifact 门禁控制器与执行适配器接线
Goal Loop 控制器与执行适配器 SHALL 接受 `artifactStore/artifactTenant/baseDir` 并在视图、tick、event、`driveGoal` 中输出 `artifactGate`/`declaredArtifacts`。`driveGoal` MUST 合并 artifact 缺口候选、本地验证绿后自动登记 path 产出物（失败记 `artifact_register_failed` 且不发 `local_green`），并在 round prompt 注入产出物要求与禁止伪造评审规则。

#### Scenario: drive 自动登记、等待评审与缺口回流
- **WHEN** 对声明 artifacts 的目标执行 `driveGoal`，候选本地验证通过但产出物尚未评审
- **THEN** 驱动自动登记 path 产出物为待评审并输出 `awaiting_artifacts` / `artifact_gaps` 与 `artifactGate`，不宣称完成；登记失败时记录 `artifact_register_failed` 且不发 `local_green`

### Requirement: Artifact 门禁的 CLI、API 与看板可见面
`facet goal` CLI MUST 支持 `--artifact-tenant`、`--no-artifacts` 并让 show/status/tick/event/resume/drive 加载门禁；`GET /api/goal/loops` 列表与详情 MUST 暴露 `artifactGate`；`observability.html` Goal Loop 表格 MUST 展示“产出物门禁”列；缺 store 显示 `unchecked`，不得伪造达标。

#### Scenario: CLI/API/看板暴露 artifact gate
- **WHEN** 运行 `facet goal show|status|tick|event|resume`、`GET /api/goal/loops` 或打开 observability Goal Loop 面板
- **THEN** CLI JSON、API 摘要/详情与看板表格均返回/展示同一 `artifactGate`（如 `1/1 达标 ✓` 或缺口原因），`--no-artifacts` 可显式关闭扫描，缺 store 显示 `unchecked`
