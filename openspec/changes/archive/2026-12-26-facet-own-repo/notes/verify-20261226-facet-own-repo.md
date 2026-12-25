# facet-own-repo 验收记录（2026-12-26 本会话手工接管）

## 1.1 packages/facet-runtime 共享面
- 补齐 `packages/facet-runtime/src/runtime.js` 导出：wave-ledger +15（含 MERGE_CARD_SUFFIX、TASK_ACTIVE_STATES、TASK_STATES、closeWave、gateBlockTransitionOf、imageGateRequestFor、isMergeAdmissionCard、latestImageGateVerdict、listTaskLedgerByChange、reapStaleBudgetSessions、recordWaveEvent、requeueTask、sessionReapWindowMs、settleGateBlock、taskEventById）、tide-gate +3（EVAL_DELTA_CHECK_ID、buildLintProbe、parseEvalDelta）、logto-auth +1（healthIdentity），并新增 facet 侧消费的根 lib/server 模块 re-export 块（change-approval/domains-catalog/facet-pg-store/market-annotations/persistence/rbac-decision/task-pool/tide-eval-v2/verify-evidence-bundle/acp-local-harnesses/agent-messages/tide-dispatch/tide-task-plan/workbench）。
- `node --test packages/facet-runtime/src/runtime.test.mjs` → 4/4 pass。

## 1.2 facet 侧 import 走包
- facet/index.js、facet/tide-{overview,intervention,task,plan}-routes.js、facet/board-dispatch.js 共 24 条 `../lib/` / `../server/` import 的 specifier 改为 `../packages/facet-runtime/src/index.js`（保留原导入子句）。
- AC1 `bash -c '! grep -rn "from \"\.\./lib/\|from \"\.\./server/" facet/index.js facet/tide-*-routes.js facet/tide-human-board.js facet/board-dispatch.js 2>/dev/null | grep -v shim'` → rc=0。
- AC2 `node --test facet/tide-task-routes.test.mjs facet/web/src/conversation-model.test.mjs` → 22/22 pass。

## 1.3 / 1.4
- `node --test tools/split-facet-repo.test.mjs` → 5/5 pass。
- `node --test scripts/test-facet-image-workflow.mjs` → 1/1 pass。

## 2.1
- `npx openspec validate facet-own-repo --strict` → Change 'facet-own-repo' is valid。

## 3.1（BLOCKED(needs-environment)，不勾）
- gh api 实证：`FindDataTechnology/facet` 为 PUBLIC 仓、默认分支 main，存在 `facet/index.js`、存在 active workflow `facet-image`。
- 但最近 run 全部 failure：run 51843662057（2026-12-25T20:29:09Z，head fe4cbfe9）在 `docker/login-action@v3` 失败：`Username and password required`（TCR_USERNAME / TCR_PASSWORD 未配置）。
- `gh api repos/FindDataTechnology/facet/actions/secrets` 返回空（0 个 repo secret）；失败发生在凭据注入层，不是代码/镜像内容失败，本仓无法代配外部仓凭据。
- 解除条件：在 GitHub `FindDataTechnology/facet` 仓配置 `TCR_USERNAME` / `TCR_PASSWORD`（hkccr.ccs.tencentyun.com 推送凭据）后重跑 facet-image，最近一次 run 结论为 success；届时复跑 `gh api "repos/FindDataTechnology/facet/actions/runs?per_page=1" --jq '.workflow_runs[0].conclusion'` 应输出 success。
