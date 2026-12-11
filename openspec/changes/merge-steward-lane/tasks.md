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
  - **本轮跳过（调度指示）**: pack 正本在 **另一仓** `../fleet-packs/tide/tide-coding-roles/manifest.json`，且 `admit`/`merge`/`archive` 是 `tide` CLI 动词而非 `fd-memory` MCP 叶——照 2.2 记录的越界形态，加进 `TIDE_ROLE_TOOLS` 会同时触发 `TIDE_ROLE_MCP_TOOLS_WIDEN` 与「pack 必须声明 duty tool」。解除条件同 2.2：先定可调用形态，再同改 fleet-packs 两处 + 本仓 topology。
- [x] 3.2 `packs/tide-guide/skills/tide-merge/SKILL.md`：补「0.5 主理人回合」段（admit exit 0 后派 `--role steward`，永不手敲 git merge）与协调者纪律 — **verify**: 文件含该段，`tide-guide` 的 skill 测试绿
  - **证据**: `packs/tide-guide/skills/tide-merge/SKILL.md:31`（`## 0.5 主理人回合：合入派给 steward`，含真实命令 `tide dispatch --changes <id> --role steward ...`）·`:38`（协调者纪律）· 正文 60 行（上限 60，`scripts/tide.test.mjs` 的行数/黑名单闸）
  - **复跑**: `node --test scripts/tide.test.mjs` → `tests 25 / pass 25 / fail 0`（含 `every tide skill body stays inside its line budget…`）
- [x] 3.3 `scripts/tide-run-backlog.mjs`：`--role steward` 通路验证（lane 以 steward 角色 dispatch 一次，claim role 正确落在 `task_claims.role`） — **verify**: fixture 跑一次、`task_claims` 行 role=steward
  - **证据**: `scripts/tide-run-backlog.mjs:137`（`ROLE_AGENTS`，`--role steward → tide-steward`；未知 role exit 2）·`:429`（`stewardPromptFor` 合并回合提示词）·`:677`（卡按 role 选提示词）·`:703`（legacy 卡写 `source.tide.role`，`taskRoleOf` 据此写 claim）·`:1009`（gate 事件 `byRole=steward`）·`:284`（plan 卡拒绝：`--role steward` 不重派 tasks.yaml 分卡，避免重置已 done 的实现卡；plan 合并回合留给 5.1）
  - **红绿**: 新用例 `scripts/tide.test.mjs:486` —— 真 CLI 子进程 + fixture repo + 假 facet。改前（基线文件）`claim role 应为 tide-steward，实得 worker`（红）；改后 `task_claims.role=tide-steward`，facet `--agent tide-steward`，提示词含 `tide STEWARD role` 且无 `Implement OpenSpec change`（绿）。另 `scripts/tide.test.mjs:545` 钉住 plan 卡拒绝（exit 2，且不回生成波）
  - **复跑**: `node --test --test-name-pattern="steward" scripts/tide.test.mjs` → `pass 2 / fail 0`

## 4. 追溯与探针

- [x] 4.1 对本晚三批已合入未过 admit 的改动（facet-plugin-host、flotilla 11.2/11.3、add-payment-ledger 2.4）写 `task.merge_admission` 事件（coordinatorOverride + 理由） — **verify**: 三张卡的事件存在且 detail.ok=true
  - **证据（真台账 `~/.facet/tide.db`）**: `bl-facet-plugin-host`（merge `a34bf364f`）· `bl-flotilla-multi-device-session-layer`（merge `82b739908`，flotilla 11.2/11.3 commit `5cbb6561f`）· `bl-add-payment-ledger-infrastructure`（merge `f8bd045bf`，2.4 commit `088b069cd`）各一条 `task.merge_admission`，`detail.ok=true`、`coordinatorOverride=true`、`overrideReason` 非空、`mergedInto=integrate/tide`
  - **复跑（只读验证）**: `node --input-type=module -e '...listTaskEvents(...).filter(e=>e.kind==="task.merge_admission"&&e.detail?.ok===true)...'` → 三张卡各 `ok_events=1`（命令见本轮执行记录）
  - **写入口（幂等，已有 ok 事件则 SKIP）**: `recordTaskEvent(taskId, "task.merge_admission", { detail: {...} })`（lib/wave-ledger.js:1261）
- [x] 4.2 新 `scripts/probe-merge-admission-compliance.mjs`（pass/fail/block 三态，`--since` 默认 2026-12-12）：done 的实现卡若已合入 HEAD 祖先链而无 ok 的 merge_admission → fail 点名 — **verify**: 负例构建一次（fixture 台账 + 假 merge 轨迹）；登记 chain-probes.json（fd-infra-deploy 仓，跨仓项单列）
  - **证据**: `scripts/probe-merge-admission-compliance.mjs:44`（`DEFAULT_SINCE`）·`:49`（`sinceMsOf`）·`:65`（`admissionOf`）·`:86`（`judgeCard` 三态纯判）·`:137`（`mergeTrajectoryOf`：分支 tip 祖先 + 已删分支的 merge-commit 轨迹；squash 判不出 → block）
  - **负例红绿**: `test/tide-admit.test.mjs:353`（真 git：`--no-ff` 合入后删分支 → 探针 exit 1 点名 `bl-x--merge`；补一条 ok 事件 → exit 0）·`:373`（分支删且无 merge 轨迹 → block exit 2 点名；`--since 2999-01-01` 无卡可判 → block）
  - **复跑**: `node --test test/tide-admit.test.mjs` → `tests 11 / pass 11 / fail 0`
  - **真台账冒烟**: `node scripts/probe-merge-admission-compliance.mjs --since 2026-12-11` → `fail — 17 张已合入卡没有 detail.ok=true 的 task.merge_admission` + 12 张「判不出」（历史欠账，默认 `--since 2026-12-12` 不纳入；证明探针读真轨迹）
  - **BLOCKED（跨仓）**: `chain-probes.json` 登记在 `fd-infra-deploy/tools/chain-probes.json`（另一仓，另分支 `lane-hi-reader-probes` 有未解冲突）。解除条件：在该仓加一条 `interval: daily`、命令指向本脚本的 probe，并验 `chain-probes-gate` 能读到它。
- [ ] 4.3 `openspec validate merge-steward-lane --strict` + 归档 — **verify**: 退出码 0
  - **本轮**: 只跑了 `openspec validate merge-steward-lane --strict` → `Change 'merge-steward-lane' is valid`（exit 0）；归档属收尾动作，留给主理人（本回合不 archive）
- [x] 4.4 新 `test/config-double-entry-parity.test.mjs`：机制防回潮（非 merge-steward 本体）——解析两份 `/api/config` 的 `res.json` 字段名集合，显式清单钉住「cell 版有的部署级字段，gateway 匿名版必须同存」，未分类新字段点名；三代事故（ownerInbox / meeting / tideBoardUrl 单边漏字段）的回归闸 — **verify**: `node --test test/config-double-entry-parity.test.mjs` 全绿；负例（fixture 小树删 gateway 的 tideBoardUrl）判红并点名
  - **证据**: `test/config-double-entry-parity.test.mjs:43`（`DEPLOYMENT_PARITY_FIELDS` 显式清单：documentsEnabled/kernel/packMarketplace/assistantName/companyName/brandIconUrl/loginFooterText/loginHero/capabilities/meeting/tideBoardUrl）·`:58`（`DEPLOYMENT_PARITY_NESTED.capabilities = [devicePairing, ownerInbox]`）·`:64`（`CELL_ONLY_NESTED` 嵌套豁免，当前为空）·`:70`（`CELL_ONLY_FIELDS` 认证面字段及原因）·`:289`（`judgeConfigParity` 四类红点）·`:388`（真仓绿例）·`:405`（红例：删 tideBoardUrl）·`:439`（红例：cell 新能力位未双写）
  - **红绿**: 真仓 `tests 7 / pass 7 / fail 0`；fixture 小树（copy 两份源码，删掉 gateway 的 `tideBoardUrl` 行，`grep -c tideBoardUrl` = 0）跑同一测试 → `not ok 1 … 缺部署级字段: tideBoardUrl`（红且点名到字段）
  - **注册**: `node scripts/unit-shard.mjs --list | grep config-double-entry` → `test/config-double-entry-parity.test.mjs`（`UNIT_DIRS` 的 `test/*.test.mjs` lane 自动收，无需改 shard 配置）
  - **白名单缺口**: 卡片 `file_whitelist` 未列该文件；change-bound 卡的 `file-whitelist` 是 advisory（`server/tide-gate.js:12-18`：outside 记录不拦），按调度指示把测试落在 `test/` lane

## 4.5 合并纪律：合并后主树复跑（2026-12-12 假绿事故）

- [x] 4.5 「合并前 worktree 两侧测试、合并后主树同样绿」固化为合并检查单条目。事故：cron61 lane 提交给 `cron.js` 加了 `facetCell.setSettledObserver/setTickObserver` 调用，但 `server/facet-work-cell.js` 从未实现这两个方法——lane 在自己 worktree 报 22/22 绿（测的是旧依赖面），合并后主树 `test-cron-catchup` 8 个红。该提交因 lint 被拦未推上 gitee（坏事变好事）。纪律：(a) 实施岗提交前在自己 worktree 跑两侧文件（调用方+被调用方）的测试；(b) **收编者在合并后用主树复跑同一组测试**——lane 的 worktree 绿不是合并绿的证据；(c) 合并提交后立刻复跑，红则不得推送。 — **verify**: 本条自身即是证据（cron61 事故复现：`node --test scripts/test-cron-catchup.mjs` 在合并树 8 红；修复重做后两侧同时绿）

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

## 本轮执行记录（tide/msl2 实施岗 · 3.2 / 3.3 / 4.1 / 4.2）

调度指示：只做 3.2 / 3.3 / 4.1 / 4.2；3.1 的 pack 双书在 `fleet-packs` 另一仓，跳过（原因写在第 3 节 3.1 条目）。以下命令与输出均为本机真实返回（Node v26.13.0；`node_modules` 软链到 `../paas-tide/node_modules`）。

- `node --test scripts/tide.test.mjs` → `tests 25 / pass 25 / fail 0`（改前 23/23，新增 steward 通路 + plan 拒绝两例 + 技能正文 60 行闸）
- `node --test server/tide-task-plan.test.js` → `tests 25 / pass 25 / fail 0`（未改该文件，回归确认）
- `node --test test/tide-admit.test.mjs` → `tests 11 / pass 11 / fail 0`（改前 9/9，新增探针负例/三态两例）
- 3.3 红绿：`git stash push -- scripts/tide-run-backlog.mjs` 后跑 `node --test --test-name-pattern="steward" scripts/tide.test.mjs` → `claim role 应为 tide-steward，实得 worker`（红）；`git stash pop` 后同命令 → `pass 2 / fail 0`（绿）
- 4.1 写入口（幂等）：`node --input-type=module -e '...recordTaskEvent(taskId, "task.merge_admission", { detail: { ok: true, coordinatorOverride: true, overrideReason: "…", mergedCommit: "…" } })...'` → `WROTE` × 3；只读复验 → 三张卡各 `ok_events=1`
- 4.2 真台账冒烟（只读）：`node scripts/probe-merge-admission-compliance.mjs --since 2026-12-11` → `✗ fail — 17 张已合入卡没有 detail.ok=true 的 task.merge_admission`，另点名 12 张「判不出」（历史欠账；默认 `--since 2026-12-12` 不纳入）
- 未跑全量（8GB 机器纪律，全量交 CI）；未 commit（Tide 闸结算本回合）
- `node scripts/check-tide-skill-sync.mjs` → `tide-merge content` 漂移（pack 正本已改；本机 `~/.claude/skills` 安装副本未同步——本回合只改仓库文件，操作员可跑 `node scripts/check-tide-skill-sync.mjs --fix`）

## 本轮执行记录（tide/fe 实施岗 · 4.4 防回潮测试）

调度指示：只写 `test/config-double-entry-parity.test.mjs`（机制防回潮，非 merge-steward 本体），勾 4.4，不 commit / 不 push。以下命令与输出均为本机真实返回（系统默认 Node v20.20.2）。

- 绿：`node --test test/config-double-entry-parity.test.mjs` → `tests 7 / pass 7 / fail 0`（真仓 parity、删 tideBoardUrl 红例、删 ownerInbox 红例、cell 新能力位未双写红例、cell 新字段未双写红例、gateway 新字段未分类红例、解析器深度用例）
- 红：fixture 小树（`mktemp -d`；copy `gateway/index.js` + `server/routes/misc.js` + 测试文件，`perl -0pi -e 's/\n[ \t]*tideBoardUrl:[^\n]*\n/\n/'` 删掉 gateway 的字段，`grep -c tideBoardUrl` = 0）后跑同一测试 → `not ok 1 - 真仓：gateway 匿名 /api/config 带齐 cell 版的全部部署级字段`，消息 `gateway/index.js 的匿名 /api/config 缺部署级字段: tideBoardUrl —— cell 版（server/routes/misc.js）已有…`；`# pass 5 / fail 2`（另一红是「删 tideBoardUrl」红例的前置断言：fixture 已无该行可删，前置失败）
- 注册：`node scripts/unit-shard.mjs --list | grep config-double-entry` → `1436:test/config-double-entry-parity.test.mjs`
- 未 commit（Tide 闸结算本回合）；未跑全量（8GB 机器纪律，全量交 CI）
- 白名单说明：该文件不在卡片 `file_whitelist`；change-bound 卡的 file-whitelist 是 advisory（`server/tide-gate.js:12-18`），按调度指示落 `test/` lane

