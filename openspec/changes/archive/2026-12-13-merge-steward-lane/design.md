# 设计：merge-steward-lane

## 决策 1（A 段）：先止血后正解

- **止血（本 change 第一阶段）**：`mergeGateFor` 的 verify 段接受两种等价证据之一：
  1. 已有 verify 行的 review verdict=pass / gate=env_gated_pending（现状）；
  2. **没有 verify 行**时，implement 卡的最新 `task.gate` 事件满足：`detail.byRole === "verifier"` ∧（四检全 pass ∨ `verdict==="env_gated_pending"`）。
     这与 `probe-role-dispatch-compliance` 读的是**同一份 detail**——判据收敛到一处，由 `gateDetailOf(taskId)` 一个函数产出。
- **正解（第二阶段）**：`tide-run-backlog` 为 legacy change 建 implement 卡时，同 wave 加两张占位卡 review/verify（status queued, needs=[implement]）。主理人回合按序派发。这样 admit 的三段证据都来自真实任务行，而不是从 implement 卡的事件里推断。
- 为什么先止血：当前台账的 legacy 卡全部只有 implement 行；若第一阶段就改建卡，已 in-flight 的 change 需要重派才有 review/verify 行，且 Wave 与确定性 task id 有回收逻辑（`回收了 1 个旧任务行`），改动面大、回归风险高。止血一天内可落，正解作为第二阶段任务。

## 决策 2（B 段）：review-state 动词

```
tide review-state <taskId> --verdict pass|fail --reasons "r1;r2" [--json]
```
- 底层 `ledger.recordReview(waveId, {changeId, reviewer, verdict, reasons, taskId})` 已存在（lib/wave-ledger.js:539）。动词只补取 waveId（从 task 行拿）、reviewer（默认 `--as` 或 `$USER`/coordinator）、参数校验。
- exit 码：0 写入成功；1 verdict=fail（写入成功但表示不可合—与 admit 的 0/1 语义对齐）；2 用法/台账错。**写入失败永不 exit 0**。
- 这是审核岗（人或 ACP lane）的可执行出口；pack `tide-reviewer` 的工具面加 `review-state`（与 topology 双书）。

## 决策 3（C 段）：verify 判据统一

新函数放 `server/tide-task-plan.js`（与 mergeGateFor 同文件）：

```js
export function verifierEvidenceOf(task, gateDetailOverride = null) {
  // gateDetailOverride allows mergeGateFor to be used with pre-read details
  // (admit already reads them). Returns {ok, kind: "verify-row"|"implement-gate-detail", ...}
}
```
- `mergeGateFor({..., gateDetailOf = null})`：caller（tide admit CLI）传入 `(taskId) => 最新 task.gate 的 detail | null`，测试也走同一入口。
- 兼容：无 verify 行 ∧ 无 gateDetailOf → 保持现状（missing 加 verify），行为对旧调用零变化。

## 决策 4（D 段）：主理人回合的派发形态

- `tide dispatch --role steward`（`TIDE_ROLE_TOOLS["tide-steward"]` 需扩宽 `admit`/`merge`/`archive` 三个叶，同时 pack manifest 的 steward `resources.mcpTools` 镜像声明——双书）。
- `tide-merge` 技能补「0.5 主理人回合」：admit exit 0 后，把合入动作写成 `tide dispatch --change <id> --role steward --note "<admit 输出>"`，worker 在 worktree 里 cherry-pick/fast-forward + `openspec archive`，回推分支；会话只收编。
- **协调者纪律（写进技能与本 change 的 spec delta）**：协调者永不自己 `git merge` 一个 change 分支；它派主理人回合并验收产物。

## 决策 5（E 段）：追溯与探针

- 本晚三批已合入未过 admit 的改动：`facet-plugin-host`、`flotilla-multi-section`（merge 5cbb656）、`add-payment-ledger-infrastructure`（merge 088b069）。给每张 implement 卡写 `task.merge_admission` 事件（`{ok: true, coordinatorOverride: true, overrideReason: "<本 change 立项前的手工合入，历史记录>"}`），让台账如实。
- 新探针 `scripts/probe-merge-admission-compliance.mjs`：扫 done 的 implement 卡——若其 change 有合入轨迹（branch 已 merge 入 integrate/tide 的 HEAD 祖先链）而卡上没有 `task.merge_admission` ok 事件 → fail 并点名。同 role-dispatch 探针形态：pass/fail/block（判不出）三态。

## 任务拆分

见 tasks.md。

## 风险与兼容

- **历史台账**：本 change 只约束未来合入。探针有 `--since` 参数（默认只看 2026-12-12 之后 done 的卡），历史欠账在 E 段一次性补记后清零。
- **wave 回收**：第二阶段建卡改动了 `tide-run-backlog.mjs` 的 legacy 分支——伴随回归测试（dry-run 下的 TIDE_PLAN dump 断言 3 卡）。
- **pack 双书**：steward 工具面扩宽改 topology 的 TIDE_ROLE_TOOLS，`server/tide-topology.test.js` 的「real tide packs validate」用例会挂——必须同时改 pack manifest 的两处（preset resources + 顶层 mcpServers allowTools）。
