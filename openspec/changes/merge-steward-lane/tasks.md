# 任务：merge-steward-lane

## 1. 止血：admit 的 verify 段接受实现卡上的 verifier gate 证据

- [ ] 1.1 `server/tide-task-plan.js`：新增 `verifierGateEvidenceOf(taskId, gateDetail)`（读 detail.byRole==="verifier" ∧ 四检全 pass ∨ env_gated_pending）；`mergeGateFor` 加 `gateDetailOf` 可选入参，无 verify 行时回退到它；旧调用无 gateDetailOf 时行为零变化 — **verify**: 新增单测三例（无 verify 行+合格 detail→ok；无 verify 行+coordinator detail→missing verify；有 verify 行→原路径），旧测试全绿
- [ ] 1.2 `scripts/tide.mjs` admit 动词：传 `gateDetailOf = (taskId) => 最新 task.gate 事件 detail`（读 task_events 表）；`--json` 面加 `verifySource` 字段标明证据来源 — **verify**: `tide admit --change facet-plugin-host` 在已 verifier regate 后 exit 0（真实复跑）

## 2. `tide review-state` 动词

- [ ] 2.1 `scripts/tide.mjs`：新增 `review-state <taskId> --verdict pass|fail --reasons "..."` → `ledger.recordReview`；参数/台账错误 exit 2，verdict=fail exit 1，成功 0 — **verify**: 对一条真卡跑 pass 与 fail 两例（fixture db），`tide admit` 随 review_ledger 变化改变结论
- [ ] 2.2 pack 双书：`tide-coding-roles` manifest 的 `tide-reviewer` 增 `review-state` 叶；`server/tide-topology.js` 的 `TIDE_ROLE_TOOLS["tide-reviewer"]` 同步 — **verify**: `server/tide-topology.test.js` 全绿（含 widen/required 双向负例）

## 3. 主理人回合 + 协调者纪律

- [ ] 3.1 pack 双书：`tide-steward` 的 `mcpTools` 增 `admit`/`merge`/`archive`（manifest `resources` + 顶层 `mcpServers` allowTools 两处）；`TIDE_ROLE_TOOLS["tide-steward"]` 同步 — **verify**: topology 测试绿
- [ ] 3.2 `packs/tide-guide/skills/tide-merge/SKILL.md`：补「0.5 主理人回合」段（admit exit 0 后派 `--role steward`，永不手敲 git merge）与协调者纪律 — **verify**: 文件含该段，`tide-guide` 的 skill 测试绿
- [ ] 3.3 `scripts/tide-run-backlog.mjs`：`--role steward` 通路验证（lane 以 steward 角色 dispatch 一次，claim role 正确落在 `task_claims.role`） — **verify**: fixture 跑一次、`task_claims` 行 role=steward

## 4. 追溯与探针

- [ ] 4.1 对本晚三批已合入未过 admit 的改动（facet-plugin-host、flotilla 11.2/11.3、add-payment-ledger 2.4）写 `task.merge_admission` 事件（coordinatorOverride + 理由） — **verify**: 三张卡的事件存在且 detail.ok=true
- [ ] 4.2 新 `scripts/probe-merge-admission-compliance.mjs`（pass/fail/block 三态，`--since` 默认 2026-12-12）：done 的实现卡若已合入 HEAD 祖先链而无 ok 的 merge_admission → fail 点名 — **verify**: 负例构建一次（fixture 台账 + 假 merge 轨迹）；登记 chain-probes.json（fd-infra-deploy 仓，跨仓项单列）
- [ ] 4.3 `openspec validate merge-steward-lane --strict` + 归档 — **verify**: 退出码 0

## 5. 第二阶段（正解，留 follow-up）

- [ ] 5.1 `tide-run-backlog` legacy 分支建 review/verify 占位卡（needs=[implement]），主理人回合按序派 — **verify**: `TIDE_PLAN_DUMP` 断言 3 卡 + 回归测试
- [ ] 5.2 `tide admit` 对「占位卡未派发」的 change 报 missing 带下一动作提示（tide dispatch --role reviewer / verifier） — **verify**: 单测两态
