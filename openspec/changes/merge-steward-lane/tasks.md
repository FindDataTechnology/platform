# 任务：merge-steward-lane

## 1. 止血：admit 的 verify 段接受实现卡上的 verifier gate 证据

- [x] 1.1 `server/tide-task-plan.js`：新增 `verifierGateEvidenceOf(taskId, gateDetail)`（读 detail.byRole==="verifier" ∧ 四检全 pass ∨ env_gated_pending）；`mergeGateFor` 加 `gateDetailOf` 可选入参，无 verify 行时回退到它；旧调用无 gateDetailOf 时行为零变化 — **verify**: 新增单测三例（无 verify 行+合格 detail→ok；无 verify 行+coordinator detail→missing verify；有 verify 行→原路径），旧测试全绿
  - **证据**: `server/tide-task-plan.js:390`（`normalizeGateDetail`）·`:412`（`verifierGateEvidenceOf`，与 `scripts/probe-role-dispatch-compliance.mjs` 的 `judgeTask` 同判据 `byRole==="verifier"`）·`mergeGateFor` 回退分支 `server/tide-task-plan.js:512`
  - **红绿**: `/tmp/tide-merge-red/verifier-gate-evidence.test.mjs` 改前 7 fail（无导出/无回退）→ 改后 11 pass（coordinator 负例、三检负例、`tide regate` 嵌套形状、旧调用零变化、refusal 事件带 verifySource）
  - **回归**: `node --test server/tide-task-plan.test.js` → 25 pass / 0 fail（改前改后同为 25/25）
  - **白名单缺口**: 这三例本该落 `server/tide-task-plan.test.js`（不在本轮白名单）→ 暂以 /tmp 夹具跑红绿，扩围后原样搬入
- [ ] 1.2 `scripts/tide.mjs` admit 动词：传 `gateDetailOf = (taskId) => 最新 task.gate 事件 detail`（读 task_events 表）；`--json` 面加 `verifySource` 字段标明证据来源 — **verify**: `tide admit --change facet-plugin-host` 在已 verifier regate 后 exit 0（真实复跑）
  - **已完成（接线）**: admit **先一次性预读**所有 implement 卡的 task_events（读不全 → exit 2，绝不当成「没有证据」），再把 `gateDetailOf` 交给 `mergeGateFor`；两种事件形状（dispatch 扁平 / `tide regate` 嵌套 `{attempt,detail}`）统一由 `normalizeGateDetail` 归一；人话面新增 `证据来源: verify ← verify 任务行 | 实现卡 task.gate（byRole=verifier 四检全 pass）| 无`
  - **CLI 红绿**: `/tmp/tide-merge-red/merge-admission-cli.test.mjs` 8 pass / 0 fail（真 sqlite + 真 CLI 子进程）：无 verify 行+verifier 事件→exit 0；coordinator 事件→exit 1 且 missing `verify`；verify 行在场→回退通道零调用；嵌套形状→exit 0
  - **真实复跑（未达 exit 0，原因在台账不在代码）**: `node scripts/tide.mjs admit --change facet-plugin-host` → exit 1，`缺失: bl-facet-plugin-host:gate, review, verify`。readonly 查 `~/.facet/tide.db`：该卡 `status=ready gate=unknown`，`wave_reviews` 该 change 零行——「先 regate 成 done」「有 review 行」两个前提都不在
  - **BLOCKED（`--json` 加 `verifySource`）**: 顶层键集被 `test/tide-admit.test.mjs:170` 钉死为五键（`changeId,envGatedPending,evidence,missing,ok`，spec tide-merge-admission-cli），加第六键必红，而该测试不在白名单。现状：来源写进 `evidence.verify[0].kind="implement-gate-detail"`，`--json` 仍可读。解除条件：白名单加 `test/tide-admit.test.mjs` + 本 change 补 spec delta（第六键）
  - **新发现（要 design 回应）**: legacy 卡没有 **review 行**，止血只补 verify 段 → 仅靠 1.1/1.2 永远到不了 exit 0（见上条真实复跑）。`latestReviewFor` 只按 review/verify 卡的任务 id 匹配，change 级 verdict（taskId=NULL）进不了 review 段。要么 5.1 的占位卡，要么补一条「change 级 verdict 满足 review 段」的决定

## 2. `tide review-state` 动词

- [x] 2.1 `scripts/tide.mjs`：新增 `review-state <taskId> --verdict pass|fail --reasons "..."` → `ledger.recordReview`；参数/台账错误 exit 2，verdict=fail exit 1，成功 0 — **verify**: 对一条真卡跑 pass 与 fail 两例（fixture db），`tide admit` 随 review_ledger 变化改变结论
  - **证据**: `scripts/tide.mjs:965`（verb）·`:52`（TIDE_COMMANDS）·`:203`（usage）
  - **红绿**: 同 CLI 夹具三例：pass → exit 0 且 `admit` 由 1 变 0；fail → exit 1、台账存 `block`、理由按 `;` 拆分、`admit` 报 `bl-demo--2.1:review`；随后 pass（round 2）→ `admit` 回绿
  - **exit 2 四例**: 缺 `--verdict` / fail 无 `--reasons` / 任务不存在 / 任务无 changeId → 均 2，且 `wave_reviews` 无新行（错误路径不落账）
  - **口径补白（design 决策 2）**: `--verdict fail` 落台账为 `block`——`REVIEW_VERDICTS` 只有 `pass|block`，且 block 必须带理由；CLI 面保留 `fail`（与 admit 的 0/1 语义对齐），`block` 作同义词
  - **白名单缺口**: 这三例本该落 `test/tide-admit.test.mjs`（不在白名单），同上暂以 /tmp 夹具
- [ ] 2.2 pack 双书：`tide-coding-roles` manifest 的 `tide-reviewer` 增 `review-state` 叶；`server/tide-topology.js` 的 `TIDE_ROLE_TOOLS["tide-reviewer"]` 同步 — **verify**: `server/tide-topology.test.js` 全绿（含 widen/required 双向负例）
  - **BLOCKED（三处越界，均非本簇可动）**: ①pack manifest 在 `../fleet-packs/tide/tide-coding-roles/manifest.json`（另一仓）；②`TIDE_ROLE_TOOLS` 条目是 **MCP 工具名**，要过 `mcpServers[].allowTools`，而 `fd-memory` allowTools 只有 `memory_*`——`review-state` 是 `tide` CLI 动词不是 MCP 叶，加进去会同时触发 `TIDE_ROLE_MCP_TOOLS_WIDEN` 与「pack 必须声明 duty tool」两条；③`server/tide-topology.test.js` 本机基线即红：`../fleet-packs` 是 v4 老形态（`fleet.orchestration.mode="pipeline"`、5 条 handoff、agent 无 `resources.mcpTools`），实测 6 pass / 13 fail，与本 change 无关
  - **解除条件**: 先定 `review-state` 的可调用形态（bash 动词 vs fd-memory 新叶），再同改 fleet-packs manifest 两处 + fd-memory allowTools + 本仓 topology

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

## 本轮执行记录（tide/msl 实施岗）

调度指示：只做第 1、2 节，第 3-5 节留 follow-up。本节是复跑清单，命令与输出都是本机真实返回。

- 环境：Node v26.13.0（`.ts` 类型剥离需要 ≥22；系统默认 node 20 会 `ERR_UNKNOWN_FILE_EXTENSION`）。`node_modules` 是指向 `../paas-tide/node_modules` 的软链（仓内 .gitignore 已忽略，未提交）。
- `node --test server/tide-task-plan.test.js` → `tests 25 / pass 25 / fail 0`
- `node --test test/tide-admit.test.mjs` → `tests 9 / pass 9 / fail 0`
- `node --test scripts/tide.test.mjs` → `tests 23 / pass 23 / fail 0`
- `node --test /tmp/tide-merge-red/verifier-gate-evidence.test.mjs` → `11 pass / 0 fail`（同一夹具改前 `7 fail`）
- `node --test /tmp/tide-merge-red/merge-admission-cli.test.mjs` → `8 pass / 0 fail`
- `node --test server/tide-topology.test.js` → `6 pass / 13 fail`（改前亦同数；失败源是 `../fleet-packs` 为 v4 老形态，不是本 change）
- `node scripts/tide.mjs admit --change facet-plugin-host` → exit 1，`缺失: bl-facet-plugin-host:gate, review, verify`（该次判定按 spec 写入一条 `task.merge_admission`）

未闭合三处（都要白名单/跨仓授权）：1.2 的 `--json` 第六键、2.2 的 pack 双书（fleet-packs + fd-memory）、把上面两个 /tmp 夹具搬进 `server/tide-task-plan.test.js` 与 `test/tide-admit.test.mjs`。

