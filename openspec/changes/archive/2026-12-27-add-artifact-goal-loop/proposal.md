# Change: add-artifact-goal-loop

## Why

Goal Loop 此前的完成条件只看候选是否全部 `verified`（本地验证 + CI 绿），但长期迭代真正的成果是人要消费的产出物（架构图、规范、报告、证据包）。测试绿不等于产出物达标：产出物可能尚未登记、仍在评审、文件缺失或登记后被改漂移。把 **Artifact Ledger** 接入 Goal Loop，才能让“目标 → 执行 → 产出物 → 评审/新鲜度 → 下一轮候选 → 达标才停机”形成诚实闭环，避免迭代退化成只管绿灯的概率生成器。

## What Changes

- **契约 `goal-loop/1` 新增 `artifacts` 声明**（`lib/goal-loop.js`）：`id/title/description/kind/audience/path/requiredStatus/requireFresh/minRevision/sources/evidence/tags`；默认 `requiredStatus=published`、`requireFresh=true`、`minRevision=1`；未知字段/非法枚举/重复 id 拒绝。
- **门禁纯核心 `lib/goal-loop-artifacts.js`（`goal-loop-artifact-gate/1`）**：`evaluateArtifactGate` 判定 `satisfied / awaiting_review / awaiting_publish / changes_requested / rejected / draft / status_below_required / revision_too_low / missing / archived / missing_file / stale / unchecked`；可执行缺口生成带证据的普通候选（`artifact:<id>:<state>:r<rev>[:<reviewId>]`）；`loadArtifactGate` 读取 Artifact Ledger 与文件新鲜度；`registerGoalArtifactsFromRound` 对 `path` 产出物自动登记/更新 revision 并提交 `in_review`，**绝不自动 approve/publish**；缺失文件诚实失败。
- **共享新鲜度探测 `lib/artifact-freshness.js`**：抽出 `probeArtifactPath`，供 `facet/artifact-routes.js` 与 Goal Loop 共用。
- **停机语义升级**：`decideNextAction` / `applyRoundEvent` 在声明 artifacts 时：候选全验证但门禁不可执行缺口 → `artifact_gaps`；只剩等待评审/发布 → `wait_artifacts`；门禁 `ok` 才 `complete`（`artifacts_verified`）；`ci_green` 未达标不置 `completed`；等待评审不阻塞其他未验证候选，仍按分数开轮。
- **控制器接线 `lib/goal-loop-controller.js`**：视图/摘要/声明/恢复/追加候选/tick/event 支持 `artifactStore/artifactTenant/baseDir`；返回 `artifactGate` 与 `declaredArtifacts`。
- **执行适配器 `lib/goal-loop-work-adapter.js`**：round prompt 注入产出物要求与禁止伪造评审规则；run-card 带 `goalLoop.artifactRequirements`；`driveGoal` 启动/每轮扫描缺口自动加候选，本地验证绿后自动登记（登记失败不发 `local_green`），返回 `artifactGate` 与 `artifact_scan/register_artifacts/awaiting_artifacts/artifact_register_failed` 动作。
- **CLI/HTTP/看板**：`facet goal --artifact-tenant`；`scan` 合并缺口候选（`--no-artifacts` 可关）；`show/status/tick/event/resume/drive` 为声明 artifacts 的目标加载 Artifact Ledger；`GET /api/goal/loops` 与 `/:goalId` 返回 gate；`/observability` Goal Loop 表格新增“产出物门禁”列。
- **测试**：契约/gate 纯核心、自动登记、真实 PG 驱动闭环（等待评审→发布→完成；request_change→重开 round→r2 重新评审；缺文件阻断；spawned CLI 门禁）。
- **文档**：`docs/artifact-goal-loop.md`。

## Impacts

- 代码：`lib/goal-loop.js`、`lib/goal-loop-artifacts.js`、`lib/artifact-freshness.js`、`lib/goal-loop-controller.js`、`lib/goal-loop-work-adapter.js`、`facet/artifact-routes.js`、`facet/goal-routes.js`、`facet/cli/goal-commands.mjs`、`facet/web/public/observability.html`。
- 数据：复用 Artifact Ledger 现有 3 张表与 Goal Loop 现有表，无新增数据库表。
- 兼容：未声明 `artifacts` 的 goal 行为不变（仍以 `candidates_exhausted` 完成）；声明 `artifacts` 且缺 Artifact store 时 fail-closed 为 `unchecked`，不会假装达标。
- 不改变 Artifact Ledger 的评审/发布权限与 API 语义，不自动批准任何产出物。
