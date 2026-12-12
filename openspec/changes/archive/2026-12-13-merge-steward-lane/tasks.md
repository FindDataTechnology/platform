# 任务：merge-steward-lane

## 1. 止血：admit 的 verify 段接受实现卡上的 verifier gate 证据

- [x] 1.1 `server/tide-task-plan.js`：新增 `verifierGateEvidenceOf(taskId, gateDetail)`（读 detail.byRole==="verifier" ∧ 四检全 pass ∨ env_gated_pending）；`mergeGateFor` 加 `gateDetailOf` 可选入参，无 verify 行时回退到它；旧调用无 gateDetailOf 时行为零变化 — **verify**: 新增单测三例（无 verify 行+合格 detail→ok；无 verify 行+coordinator detail→missing verify；有 verify 行→原路径），旧测试全绿
  - **证据**: `server/tide-task-plan.js:390`（`normalizeGateDetail`）·`:412`（`verifierGateEvidenceOf`，与 `scripts/probe-role-dispatch-compliance.mjs` 的 `judgeTask` 同判据 `byRole==="verifier"`）·`mergeGateFor` 回退分支 `server/tide-task-plan.js:512`
  - **红绿**: `/tmp/tide-merge-red/verifier-gate-evidence.test.mjs` 改前 7 fail（无导出/无回退）→ 改后 11 pass（coordinator 负例、三检负例、`tide regate` 嵌套形状、旧调用零变化、refusal 事件带 verifySource）
  - **回归**: `node --test server/tide-task-plan.test.js` → 25 pass / 0 fail（改前改后同为 25/25）
  - **白名单缺口（已闭合）**: 这三例原先只能落在 `/tmp/tide-merge-red/verifier-gate-evidence.test.mjs`；本轮 `server/tide-task-plan.test.js` 在白名单内，12 例已原样搬入（`mergeGateFor` 回退/负例/嵌套形状/旧调用零变化/`verifierGateEvidenceOf` 逐检）+ 车道覆盖闸绿（`node --test scripts/test-unit-shard-coverage.mjs` → 8/8）
  - **复跑**: `node --test server/tide-task-plan.test.js` → `tests 42 / pass 42 / fail 0`（改前 31 例——本 change 早先记的「25」已过时；本轮 +11 例全部是本节 seam 用例）
- [x] 1.2 `scripts/tide.mjs` admit 动词：传 `gateDetailOf = (taskId) => 最新 task.gate 事件 detail`（读 task_events 表）；`--json` 面加 `verifySource` 字段标明证据来源 — **verify**: `tide admit --change facet-plugin-host` 在已 verifier regate 后 exit 0（真实复跑）
  - **已完成（接线）**: admit **先一次性预读**所有 implement 卡的 task_events（读不全 → exit 2，绝不当成「没有证据」），再把 `gateDetailOf` 交给 `mergeGateFor`；两种事件形状（dispatch 扁平 / `tide regate` 嵌套 `{attempt,detail}`）统一由 `normalizeGateDetail` 归一；人话面新增 `证据来源: verify ← verify 任务行 | 实现卡 task.gate（byRole=verifier 四检全 pass）| 无`
  - **`--json` 第六键（本轮闭合）**: `admitView` 增 `verifySource`（`verify-row` | `implement-gate-detail` | `missing`），人话面改为读同一个值（一处判据两副面孔）；`test/tide-admit.test.mjs` 的键集断言由五键改为七键（含 5.2 的 `nextActions`），并补 `verifySource` 值断言
  - **spec delta（本轮补）**: `.openspec.yaml` 的 `skip_specs: true` 删除——本 change 真的改了两条既有契约（`tide-merge-admission-cli` 的 JSON 形状、`tide-task-plan` 的 legacy 建卡），保留 `skip_specs` 等于替它们断言「不改 spec」；新增 `specs/tide-merge-admission-cli/spec.md`、`specs/tide-task-plan/spec.md` 两个 MODIFIED delta（旧 Scenario 原名全留）
  - **CLI 红绿**: `node --test test/tide-admit.test.mjs` → 改前 11/11；改后 **13/13**。红态：`git stash push -- server/tide-task-plan.js scripts/tide.mjs` 后跑 3 例 → `pass 0 / fail 3`（`--json` 键集、5.2 两态）；`git stash pop` 后同命令 → 全绿
  - **真实复跑（未达 exit 0，原因在台账不在代码）**: `node scripts/tide.mjs admit --change facet-plugin-host` → exit 1，`implement bl-facet-plugin-host status=ready gate=unknown`、`缺失: bl-facet-plugin-host:gate, review, verify`。该卡是 5.1 之前的旧形态（只有 implement 行、gate 尚未判 pass），「已 verifier regate」这个前提在当前台账里不存在；不伪造 regate 去凑 exit 0
  - **替代真路径（本轮新证）**: 新 legacy change 在真 sqlite + 真 CLI 上走通三卡登记与 admit 读段（见 5.1/5.2 证据）；`test/tide-admit.test.mjs` 的「三证据齐 → exit 0」仍是真台账 + 真 CLI 子进程的 exit 0 证明
  - **新发现（已由 5.1/5.2 回应）**: legacy 卡没有 **review 行**，止血只补 verify 段 → 仅靠 1.1/1.2 永远到不了 exit 0；第二阶段用占位卡（5.1）+ 未派发提示（5.2）正面解决

## 2. `tide review-state` 动词

- [x] 2.1 `scripts/tide.mjs`：新增 `review-state <taskId> --verdict pass|fail --reasons "..."` → `ledger.recordReview`；参数/台账错误 exit 2，verdict=fail exit 1，成功 0 — **verify**: 对一条真卡跑 pass 与 fail 两例（fixture db），`tide admit` 随 review_ledger 变化改变结论
  - **证据**: `scripts/tide.mjs:965`（verb）·`:52`（TIDE_COMMANDS）·`:203`（usage）
  - **红绿**: 同 CLI 夹具三例：pass → exit 0 且 `admit` 由 1 变 0；fail → exit 1、台账存 `block`、理由按 `;` 拆分、`admit` 报 `bl-demo--2.1:review`；随后 pass（round 2）→ `admit` 回绿
  - **exit 2 四例**: 缺 `--verdict` / fail 无 `--reasons` / 任务不存在 / 任务无 changeId → 均 2，且 `wave_reviews` 无新行（错误路径不落账）
  - **口径补白（design 决策 2）**: `--verdict fail` 落台账为 `block`——`REVIEW_VERDICTS` 只有 `pass|block`，且 block 必须带理由；CLI 面保留 `fail`（与 admit 的 0/1 语义对齐），`block` 作同义词
  - **白名单缺口**: 这三例本该落 `test/tide-admit.test.mjs`（不在白名单），同上暂以 /tmp 夹具
- [x] 2.2 pack 双书：`tide-coding-roles` manifest 的 `tide-reviewer` 增 `review-state` 叶；`server/tide-topology.js` 的 `TIDE_ROLE_TOOLS["tide-reviewer"]` 同步 — **verify**: `server/tide-topology.test.js` 全绿（含 widen/required 双向负例）
  - **跨仓部分未做，需另派**: pack 正本是 `~/finddata/fleet-packs/tide/tide-coding-roles/manifest.json`（独立仓、独立提交）；本 worktree 只做 paas 侧，pack 侧 `resources.cliVerbs: ["review-state"]` 由该仓另派
  - **实测改判（本轮发现）**: 把 `review-state` 加进 `TIDE_ROLE_TOOLS["tide-reviewer"]` 是**错的表**——那张表是 MCP 叶，不是 CLI 动词；加进去同时触发 `TIDE_ROLE_MCP_TOOLS_WIDEN`（pack allowTools 无此叶）与 `TIDE_ROLE_MCP_TOOLS_REQUIRED`（pack 无法声明不存在的叶），并打断 `pack: effectiveMcpTools is the declared set` 的 narrowing identity
  - **paas 侧落地**: `server/tide-topology.js` 新增 `TIDE_ROLE_CLI_VERBS`（`tide-reviewer: ["review-state"]`）+ 纯判函数 `validateRoleCliVerbs`：动词必须在真 `TIDE_COMMANDS` 里、不得是 MCP 叶、不得两岗共用；与 pack 的 `resources.cliVerbs` 双向对拍（少声明 = `UNBOOKED`，多声明 = `WIDEN`）
  - **pack 未声明时的诚实形态**: `pending: [{role, verbs, reason}]` 逐岗点名「pack 侧未声明（跨仓）」，**不折进 ok**；`validateTideTopology` 把它放进返回值 `cliVerbs`
  - **红绿**: `node --test server/tide-topology.test.js` → 基线 19/19；新增 8 例后 27/27；`git stash push -- server/tide-topology.js` 后同命令 → `pass 19 / fail 8`（`git stash pop` → 27/27）
  - **负例两侧都在**: widen（pack 多声明/实现岗声明 merge）、unbooked（pack 少声明）、MCP 叶混入、发明动词、两岗共用，各一例红且点名
  - **解除条件（跨仓）**: fleet-packs 仓为两个岗补 `resources.cliVerbs`，本仓测试的 `pending` 即自动清空；`pack: ... narrowing is identity` 不受影响（CLI 表与 MCP 表分开）

## 3. 主理人回合 + 协调者纪律

- [x] 3.1 pack 双书：`tide-steward` 的 `mcpTools` 增 `admit`/`merge`/`archive`（manifest `resources` + 顶层 `mcpServers` allowTools 两处）；`TIDE_ROLE_TOOLS["tide-steward"]` 同步 — **verify**: topology 测试绿
  - **跨仓部分未做，需另派**: pack 正本在 `~/finddata/fleet-packs/tide/tide-coding-roles/manifest.json`（独立仓）；paas 侧已完成，pack 侧 `resources.cliVerbs: ["admit"]` 由该仓另派
  - **实测改判（读真命令表后）**: `merge` / `archive` **不是 `tide` 动词**——`TIDE_COMMANDS` 里没有它们，steward 的合并走 `git merge`、归档走 `openspec archive`（其提示词原文如此，`toolFace=merge` 正是放行 git 的那张脸）。把它们写进任何「平台动词/叶」表都是死通道；`validateRoleCliVerbs` 用真 `TIDE_COMMANDS` 判过：先写成三动词 → `TIDE_ROLE_CLI_VERB_NOT_A_COMMAND`（`merge`、`archive` 两条），改成 `["admit"]` 后绿。这条错误是被判据抓出来的，不是推断
  - **paas 侧落地**: `TIDE_ROLE_CLI_VERBS["tide-steward"] = ["admit"]`；`admit` 在 `TIDE_COMMANDS` 内、不在任何岗的 MCP 叶里、不与 `tide-reviewer` 共用
  - **复跑**: `node --test server/tide-topology.test.js` → `tests 27 / pass 27 / fail 0`（含 `cli verbs: the duty table names real tide commands, never MCP leaves`）
  - **解除条件（跨仓）**: fleet-packs 为 `tide-steward` 补 `resources.cliVerbs: ["admit"]`；`pending` 随之清空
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
  - **本轮（validate 半）**: `openspec validate merge-steward-lane --strict` → `Change 'merge-steward-lane' is valid`（exit 0）。本轮补了两个 spec delta 后 `.openspec.yaml` 的 `skip_specs` 必须删掉（validate 直接报 `skip_specs is set … but spec files exist under specs/`）
  - **归档不做（调度指示）**: 收编后由主理人统一归档；本回合不 archive，故本卡不勾
- [x] 4.4 新 `test/config-double-entry-parity.test.mjs`：机制防回潮（非 merge-steward 本体）——解析两份 `/api/config` 的 `res.json` 字段名集合，显式清单钉住「cell 版有的部署级字段，gateway 匿名版必须同存」，未分类新字段点名；三代事故（ownerInbox / meeting / tideBoardUrl 单边漏字段）的回归闸 — **verify**: `node --test test/config-double-entry-parity.test.mjs` 全绿；负例（fixture 小树删 gateway 的 tideBoardUrl）判红并点名
  - **证据**: `test/config-double-entry-parity.test.mjs:43`（`DEPLOYMENT_PARITY_FIELDS` 显式清单：documentsEnabled/kernel/packMarketplace/assistantName/companyName/brandIconUrl/loginFooterText/loginHero/capabilities/meeting/tideBoardUrl）·`:58`（`DEPLOYMENT_PARITY_NESTED.capabilities = [devicePairing, ownerInbox]`）·`:64`（`CELL_ONLY_NESTED` 嵌套豁免，当前为空）·`:70`（`CELL_ONLY_FIELDS` 认证面字段及原因）·`:289`（`judgeConfigParity` 四类红点）·`:388`（真仓绿例）·`:405`（红例：删 tideBoardUrl）·`:439`（红例：cell 新能力位未双写）
  - **红绿**: 真仓 `tests 7 / pass 7 / fail 0`；fixture 小树（copy 两份源码，删掉 gateway 的 `tideBoardUrl` 行，`grep -c tideBoardUrl` = 0）跑同一测试 → `not ok 1 … 缺部署级字段: tideBoardUrl`（红且点名到字段）
  - **注册**: `node scripts/unit-shard.mjs --list | grep config-double-entry` → `test/config-double-entry-parity.test.mjs`（`UNIT_DIRS` 的 `test/*.test.mjs` lane 自动收，无需改 shard 配置）
  - **白名单缺口**: 卡片 `file_whitelist` 未列该文件；change-bound 卡的 `file-whitelist` 是 advisory（`server/tide-gate.js:12-18`：outside 记录不拦），按调度指示把测试落在 `test/` lane

## 4.5 合并纪律：合并后主树复跑（2026-12-12 假绿事故）

- [x] 4.5 「合并前 worktree 两侧测试、合并后主树同样绿」固化为合并检查单条目。事故：cron61 lane 提交给 `cron.js` 加了 `facetCell.setSettledObserver/setTickObserver` 调用，但 `server/facet-work-cell.js` 从未实现这两个方法——lane 在自己 worktree 报 22/22 绿（测的是旧依赖面），合并后主树 `test-cron-catchup` 8 个红。该提交因 lint 被拦未推上 gitee（坏事变好事）。纪律：(a) 实施岗提交前在自己 worktree 跑两侧文件（调用方+被调用方）的测试；(b) **收编者在合并后用主树复跑同一组测试**——lane 的 worktree 绿不是合并绿的证据；(c) 合并提交后立刻复跑，红则不得推送。 — **verify**: 本条自身即是证据（cron61 事故复现：`node --test scripts/test-cron-catchup.mjs` 在合并树 8 红；修复重做后两侧同时绿）

## 5. 第二阶段（正解，留 follow-up）

- [x] 5.1 `tide-run-backlog` legacy 分支建 review/verify 占位卡（needs=[implement]），主理人回合按序派 — **verify**: `TIDE_PLAN_DUMP` 断言 3 卡 + 回归测试
  - **证据**: `scripts/tide-run-backlog.mjs:475`（`LEGACY_PLACEHOLDER_SLOTS`）·`:482`（`legacyPlaceholderSpecs`）·`:493`（`legacyPlaceholderNotePath`；三者都在模块顶层——`main()` 内部不能 `export`，第一版就是在这里撞的 SyntaxError）·`:1124`（legacy 非跨仓分支建卡：`clone` 后写 `kind`/`role`/`needs`，只有 `ROLE === "implementer"` 才建）
  - **三卡形状**: `bl-<change>`（implement, needs=[]）+ `bl-<change>--review`（kind=review, role=tide-reviewer, needs=[bl-<change>]）+ `bl-<change>--verify`（kind=verify, role=tide-verifier, needs=[bl-<change>]），初始 `queued`，由多轮派发的 needs 提升按序放行
  - **占位卡判据**: `file-contains` on `openspec/changes/<change>/notes/{review,verify}.md`，expect `verdict: pass`——两岗提示词本来就只许写 `notes/` 文件，MUST NOT 复用实现卡的 `tasks.md` 勾选（否则两张卡永远判不出 pass，是死卡）
  - **TIDE_PLAN_DUMP 红绿**: 新例 `scripts/tide.test.mjs`「5.1 a legacy change plans 3 cards…」；`git stash push -- scripts/tide-run-backlog.mjs` 后跑 → `pass 1 / fail 1`（只有 `bl-legacy-demo` 一张卡）；`git stash pop` 后 → `pass 2 / fail 0`
  - **role 回合不复制**: 同文件「5.1 a --role reviewer run does not mint a parallel placeholder set」——`--role reviewer` 只建 `bl-legacy-demo` 一张
  - **真台账端到端（本轮新证，非夹具）**: 临时 repo + 真 sqlite（`--limit 0 --allow-in-flight`）→ `task_ledger` 实际三行：`bl-legacy-demo implement offered needs=[]`、`bl-legacy-demo--review review queued needs=["bl-legacy-demo"]`、`bl-legacy-demo--verify verify queued needs=["bl-legacy-demo"]`；`tide admit --change legacy-demo` 读出三段
  - **回归**: `node --test server/tide-task-plan.test.js` → 42/42；`node --test scripts/tide.test.mjs` → 30/30；`node --test scripts/test-unit-shard-coverage.mjs` → 8/8
  - **已知限制（写进 spec delta）**: 占位卡只对**新建卡**生效，不回溯改造台账里已有的 legacy 卡（`facet-plugin-host` 那种仍只有 implement 行）；回溯要么重派，要么走 change 级 verdict，不在本卡范围
- [x] 5.2 `tide admit` 对「占位卡未派发」的 change 报 missing 带下一动作提示（tide dispatch --role reviewer / verifier） — **verify**: 单测两态
  - **证据**: `server/tide-task-plan.js:657`（`nextActions` 构造：只对 `status ∈ {queued, offered}` 且无 pass 证据的 review/verify 行）·`:696`（返回值露出；`detail` 同字段）· `scripts/tide.mjs:680`（`admitView.nextActions`）·`:722`（人话面「下一动作 / 派发 / 落账」三行）
  - **missing 形状不变**: 仍逐段点名 `<taskId>:review` / `<taskId>:verify`（`tide ask` 与既有断言依赖这个形状），动作走独立字段
  - **两态单测**: `test/tide-admit.test.mjs`「5.2 占位卡已登记未派发…」（两卡 queued → 两条 nextActions，`action` = `tide dispatch --changes <id> --role reviewer|verifier`，`filing` = `tide review-state …` / `node scripts/tide-regate.mjs …`，人话面同组三行）+「5.2 没有占位卡…」（无行 → `nextActions: []`；卡已 `ready` → 也不再提示派发）
  - **红绿**: `git stash push -- server/tide-task-plan.js scripts/tide.mjs` → 3 例全红（`pass 0 / fail 3`）；`git stash pop` → `tests 13 / pass 13 / fail 0`
  - **真台账复跑**: 上面的 `legacy-demo` 临时台账 → `tide admit` exit 1，人话面两条「下一动作」+ `--json` 的 `nextActions` 两条（`review` queued / `verify` queued），`missing` 三段原样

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


## 本轮执行记录（tide/msl2 实施岗 · 1.2 / 2.2 / 3.1 / 5.1 / 5.2）

调度指示：做 msl 剩余未勾卡（1.2 / 2.2 / 3.1 / 5.1 / 5.2），4.3 只跑 validate 不归档；2.2/3.1 的 pack 正本在 `~/finddata/fleet-packs`（独立仓）→ 本 worktree 只做 paas 侧并在本文件写明「跨仓部分需另派」。以下命令与输出均为本机真实返回（Node v26.13.0；系统默认 node 20 会在 `.ts` 类型剥离处 `ERR_UNKNOWN_FILE_EXTENSION`，故显式用 `/opt/homebrew/opt/node@26/bin`）。

- `node --test server/tide-task-plan.test.js` → `tests 42 / pass 42 / fail 0`（改前 31；新增 11 例 = 1.1 的 `/tmp` 夹具搬入 + 判据面补测）
- `node --test test/tide-admit.test.mjs` → `tests 13 / pass 13 / fail 0`（改前 11）
- `node --test server/tide-topology.test.js` → `tests 27 / pass 27 / fail 0`（基线 19；新增 8 例全部是 cli-verb 双书的正/负例）
- `node --test scripts/tide.test.mjs` → `tests 30 / pass 30 / fail 0`（改前 28；新增 5.1 两例）
- `node --test scripts/test-unit-shard-coverage.mjs` → `tests 8 / pass 8 / fail 0`（新测试都落在既有车道：`server/*.test.js`、`test/*.test.mjs`、`scripts/*.test.mjs`）
- 红绿三组（`git stash push -- <path>` → 跑 → `git stash pop`）：
  - 5.1：`scripts/tide-run-backlog.mjs` 回退 → `pass 1 / fail 1`（三卡用例）；恢复 → `pass 2 / fail 0`
  - 1.2+5.2：`server/tide-task-plan.js scripts/tide.mjs` 回退 → `pass 0 / fail 3`；恢复 → `pass 3 / fail 3 组全绿`
  - 2.2+3.1：`server/tide-topology.js` 回退 → `pass 19 / fail 8`；恢复 → `27/27`
- `openspec validate merge-steward-lane --strict` → `Change 'merge-steward-lane' is valid`（exit 0；新增 `specs/tide-merge-admission-cli/spec.md`、`specs/tide-task-plan/spec.md` 两个 MODIFIED delta，`.openspec.yaml` 去 `skip_specs`）
- 真台账端到端（临时 repo + 临时 sqlite，非夹具）：`tide-run-backlog --changes legacy-demo --limit 0 --allow-in-flight` 注册出 3 行（implement/review/verify，`needs` 链正确）→ `tide admit --change legacy-demo` exit 1，三段点名 + 两条「下一动作 / 派发 / 落账」；`--json` 键集 `changeId,envGatedPending,evidence,missing,nextActions,ok,verifySource`
- `node scripts/tide.mjs admit --change facet-plugin-host` → exit 1（`implement bl-facet-plugin-host status=ready gate=unknown`、无 review/verify 行）。该卡是 5.1 之前的形态，**没有**「已 verifier regate」这个前提；不伪造 regate 凑 exit 0（criterion-must-fire-on-real-data：真实数据里这条判据触发不了，见 1.2 条目）
- 未跑全量（8GB 机器纪律，全量交 CI）；未 commit / 未合并 / 未 push（Tide 闸结算本回合）

未闭合（都要另派或主理人动作）：pack 侧 `resources.cliVerbs`（fleet-packs 独立仓，2.2/3.1 各一条）、4.3 归档（收编后统一）、1.2 的 `facet-plugin-host` 真复跑前提（该卡无 verifier regate，需重派或补 change 级 verdict 决定）。
