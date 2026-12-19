# review bl-add-collector-repo-gates--2.1 — verdict: PASS

基线 ecfbd96f7；scripts/ 相对基线 0 diff（交付内容已在基线内，结构性）。工作树仅 .facet-acp-sessions.json（会话簿记）+ notes/ 未跟踪文件，无越界改动。

## ① spec 一致性（逐 Scenario 对拍）
- Req1「提交前显式过仓库门」：接线在 scripts/tide-run-backlog.mjs:631-638（gate pass 后、git add 前，`collectorGatePlan`+`runCollectorGates`，失败返回 `{committed:false, reason:"repo_gate_failed", gateCommand, gateOutput}`）；日志点名失败命令与输出尾 :4680-4684。
  - Scenario lint 违规不提交 → test "lint failure blocks commit: no git add / git commit" ✔
  - Scenario 干净交付照常提交 → test "clean code + locale delivery runs both gates then commits" ✔
  - Scenario 纯文档不跑门（负向对照）→ test "pure docs delivery runs no gate (negative control)" ✔
  - Scenario locale 树追加门 → test "locale failure blocks commit" ✔
- Req2 纯函数：scripts/lib/collector-gates.mjs:35-40 无 git/子进程/IO；isCode :13-18 与 lint-changed.mjs CODE_PATH(:37)/CODE_EXT(:38)/前缀(:145-148) 逐字符一致，注释带出处；三个 Scenario 对应 test collectorGatePlan 三例 ✔
- 真进程证明门真判：`runCollectorGates` real-process 组 4 例 —— "clean+violating pair reds (proves the joined --files list)"、缺 biome 响亮 exit 1、SKIP_LINT_HOOK=1 继承下仍真判（d9f2f845c scrub，collector-gates.mjs:45-49 gateEnv）。

## ② 代码质量
无 must-fix。isCode 双源同步风险已用注释钉住出处；gateEnv scrub SKIP_LINT_HOOK 防 bypass 有真进程负向测试。

## ③ 五条硬约束
- 判据在真实数据触发：真进程组用真实临时文件跑 lint-changed.mjs，violating 文件真红。
- 验证链到判点：node --test scripts/test-collector-gates.mjs → 58/58 pass, fail 0, rc=0（本卡判据）。
- 回归：node --test scripts/test-auto-regate.mjs scripts/test-tide-regate.mjs → 12/12 pass rc=0。
- 未 commit、未合并 main、未跑全量（只跑本卡点名文件）。

## ④ 词汇
spec/proposal 文案未踩 CONTEXT.md _Avoid_ 反名（交付/仓库门/collector 等为既有正名）。

## 判据原文
`node --test scripts/test-collector-gates.mjs` → tests 58 / pass 58 / fail 0 / duration 14.5s
