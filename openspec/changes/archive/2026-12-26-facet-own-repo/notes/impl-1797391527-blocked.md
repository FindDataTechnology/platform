# Impl evidence — bl-facet-own-repo--1.2 (round impl-1797391527)

- verdict: **BLOCKED (structural)** — 同签名第 3 次出现（另见 memory: facet-own-repo 1.2 结构性 BLOCK）
- baseline: dc350fde65bced215ccf38a79163e6dd50eeff39 · branch: drive/facet-own-repo
- changes_done: 0 — 白名单 5 文件在 HEAD 已合规、树内未改，**无白名单内可做的工作**

## 事实

1. AC1 在**工作树** rc=0，但绿是 3 个**白名单外未提交**文件背着的：
   - `packages/facet-runtime/src/runtime.js` +82（owner：本 change 1.1 的 files 列表）
   - `facet/board-dispatch.js` +9/-6（**全仓 tasks.yaml 无任何卡认领**，逐一 grep 过）
   - `facet/tide-plan-routes.js` +3/-1（owner：change-proposal-review-gate 1.3 的 files 列表）
2. AC1 在 **HEAD 提交态** 红 7 行，全在白名单外：
   - `facet/board-dispatch.js:48,49,52,53,54`（`../lib/wave-ledger.js`、`../server/tide-dispatch.js` 等 5 行）
   - `facet/tide-plan-routes.js:23,24`（`../server/tide-task-plan.js`、`../lib/change-approval.js`）
   - 负例已证：对 `git show HEAD:<file>` 跑 AC1 同一 pattern 必红（判据在真实数据上会触发）。
3. **更严重：HEAD 链接态已断**。`facet/index.js:30` 具名 import 的 5 个符号
   （getFacadeAnnotation / getRepoAnnotation / getRepoSkillAnnotation / loadRepoAnnotations / readJsonOr）
   与 `facet/tide-overview-routes.js:27` 的 `availableLocalHarnesses`（共 6 个，即 memory 的「包缺 6 符号」）
   在 `git show HEAD:packages/facet-runtime/src/runtime.js` 中**全部不存在**（market-annotations /
   persistence / acp-local-harnesses 三个 re-export 块整体缺席）；ESM 具名 import 缺导出 = 加载即 SyntaxError。
   修它们的 +82 只存在于工作树未提交。
4. AC2（`node --test facet/tide-task-routes.test.mjs facet/web/src/conversation-model.test.mjs`）：
   **22/22 pass**（工作树）。

## 解除条件（需调度岗动作，均超出本卡白名单）

- a. 重派本 change **1.1** 交付 `packages/facet-runtime/src/runtime.js`（+82 已在树，只需收编）；
- b. 给 `facet/board-dispatch.js` 指定归属卡（例如并入 1.2 的 files；树内修复 +9/-6 已就绪）；
- c. `facet/tide-plan-routes.js` 的修复经 change-proposal-review-gate 侧收编（或并入某卡白名单；树内 +3/-1 已就绪）；
- d. 附带：AC1 的 `grep -v shim` 洞与 `facet/tide-*-routes.js` glob 覆盖他 change 文件的问题，请调度岗裁决是否收窄。

## 踩到的约束反射

- ⑤ subproject-task：本卡验收面横跨他 change 拥有的文件（tide-plan-routes.js）与无主文件（board-dispatch.js）。
- ② verification-chain-must-reach-the-judge：tree 绿 ≠ HEAD 绿；判事的是收编后的提交与 CI，而收编只收白名单。
