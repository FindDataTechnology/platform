# Tasks: add-acp-turn-watchdog

## 1. adapter 层的三个钟

- [ ] 1.1 `agent-runner/harness/acp.js`：`turn()` 内维护「最后一条 update 的时刻」+「未闭合 tool_call 集合」；
      按 `ACP_TURN_STALL_MS` / `ACP_TURN_TOOL_STALL_MS` 选阈值，到点 `#notify("session/cancel", …)`
      并在 `ACP_TURN_CANCEL_GRACE_MS` 后以 `code='TURN_STALLED'` 拒绝（`stalled` 带
      `reason/lastUpdate/silentMs/thresholdMs/pulses`）；`ACP_TURN_MAX_MS` 作硬顶（`reason='hard-cap'`）。
      四个 env 走一个新的 `turnClockFromEnv()`：显式 `off`/`0`/空 = 关，其余按 `envInt` 的 `n>0` 口径。
      进展判据复用 `:827-831` 的同一组 `sessionUpdate` 类型（思考/工具/计划/用量）。
      验证：`node --test test/acp-turn-watchdog.test.mjs` 三组（静默、思考、工具）绿；
      `node --test test/acp-thought-pulse.test.mjs` 仍绿（老语义不破）。

- [ ] 1.2 `test/fixtures/silent-acp-agent.mjs`（新，或给 `pulse-acp-agent.mjs` 加 `MODE` 开关）：
      三种可驱动形状——`silent`（不回任何包）、`thought-forever`（持续 thought 脉冲 + 永不结束）、
      `tool-open`（发 tool_call 后静默）；并把收到的 `session/cancel` 落到一个文件供断言。
      `test/acp-turn-watchdog.test.mjs`（新）：静默被取消 / 思考不触发 / 工具用宽阈值 /
      工具闭合回窄阈值 / 硬顶 / `off` 回滚，六臂各一条。
      验证：`node --test test/acp-turn-watchdog.test.mjs` 绿。

- [x] 1.3 `agent-runner/acp-task-runner.js`：`adapterSupervisor` 门面转调时传 `stallMs: 0, hardCapMs: 0`；
      测试断言该次调用参数（用桩 adapter 记录）。
      验证：`node --test agent-runner/test/acp-public-facing.test.mjs` 绿 + 新用例断言 0/0。
      **实施**：`:33` 的 `turn()` 透传参数补 `stallMs: 0, hardCapMs: 0`（D3：supervisor 拥有该回合的钟，
      关掉 adapter 的钟避免两个判事者重复结算）；`test/acp-turn-watchdog.test.mjs` 第 7 臂以桩 adapter 断言 0/0。
      **验证**：`node --test test/acp-turn-watchdog.test.mjs` → tests 12 / pass 12 / fail 0（含 7 臂
      “facade passes stallMs=0 / hardCapMs=0 to the adapter”）；`node --test agent-runner/test/acp-public-facing.test.mjs`
      → 11 passed, 0 failed；facade 子串门（`adapterSupervisor` 后 1800 字符含 `stallMs` 与 `hardCapMs`）rc=0。
      **注意**：本卡交付时该 3 行改动仅在 worktree（`git diff` +3/-1），未进 HEAD——由 gate 后的交付提交带走。

## 2. facet chat 的结构化失败面

- [ ] 2.1 `facet/cli/facet.js`：`chatRun` 的 `--json` 路径在回合失败时追加
      `{ok:false, error:{code, message}}`（`code` 取 `err.code ?? 'TURN_FAILED'`）并保持非零退出；
      成功行字段集合不动。
      验证：新增夹具跑 `facet chat --json`，断言失败行 `error.code==='TURN_STALLED'`、
      成功行无 `ok:false`（负向对照同一条测试内两臂）。

## 3. tide 侧的结算与证据

- [x] 3.1 `scripts/tide-run-backlog.mjs`：失败分支先解析 stdout 最后一行 JSON 的 `error.code`；
      `TURN_STALLED` → settle `turn_stalled` + `task_events` `task.turn_stalled`
      （`detail` 带 `reason/silentMs/lastUpdate`），且**跳过** `envKillByText`/`envKillByStructure`
      的重试阶梯；其他 code 走既有判定。`server/tide-convergence.js` 的 `settleReasonLabel`
      加 `turn_stalled` 一行。
      验证：`node --test server/tide-convergence.test.js`（若无则以 `node -e` 断言 label 非空）
      + 新用例覆盖「TURN_STALLED 不重试 / ACP_ERROR 仍重试」两臂。
      **实施**：`server/tide-convergence.js:283` 加 `turn_stalled` 一行；`:302-370` 新增纯件
      `TURN_STALLED_CODE` / `turnFailureOf`（自 stdout 末尾反扫 `{ok:false,error:{code,…}}`，
      数字 code 原样保留、无 code 回退 `TURN_FAILED`）/ `isTurnStalled`（只认 code，不做文本匹配）/
      `turnStallDetailOf`（缺字段留 null，不编数）。`scripts/tide-run-backlog.mjs:3412-3428` 失败分支
      先读结构化 code，命中即走 `settleTurnStalledTask`（`:2116-2160`）并 `throw`——envKill 阶梯
      在这条路径上根本不被求值；其他 code 逐字节走既有 `envKillByText/envKillByStructure`。
      **结算层归属**：台账终态词表是闭集（`lib/turn-claim.js:35`，`scripts/test-turn-claim.mjs:84`
      钉死 deepEqual），且 `reasonOf()`（`server/tide-dispatch.js:149`）没有 stall 分支——照
      `turn_timeout` 的同一层记（`server/tide-dispatch.js:661-694`）：终态词 `incomplete`（ready、
      可重跑、不计失败）+ evidence `turnOutcome:'turn_stalled'` + `label`。先结算再抛，dispatch 的
      迟到结算落 `claim_not_active`（no-op），`err.interrupted=true` 只作未结算时的兜底。
      **验证**：`node --test server/tide-convergence.test.js` → tests 18 / pass 18 / fail 0；
      台账真跑（临时 db + 真 `dispatchTask`）→ status `ready`、`evidenceRef.turnOutcome='turn_stalled'`、
      `task.settled` reason `incomplete`、`task.turn_stalled` 事件 detail=`{reason:'stall',silentMs:203,
      lastUpdate:null,…}`；负向对照：同分支收到 `{code:'ACP_ERROR'}` 不命中、普通错误仍 settle `failed`。
      **未入库项**：本卡白名单不含 `server/tide-convergence.test.js`，新增两臂用例只能出库真跑
      （/tmp 脚本 12/12），须由拥有测试文件的卡补进 `test/`。

## 4. 审核与验证

- [ ] 4.1 review（`tide-reviewer`）：对拍 8 条 Requirement 与实现；确认 `turn_timeout` 兜底与
      `TASK_TRANSITIONS` 未被改动；三条负向对照（`off` 回滚、思考 vs 静默、code 两臂）都在测试里可跑。
      验证：`node --test test/acp-turn-watchdog.test.mjs` 与
      `node --test test/acp-thought-pulse.test.mjs` 双绿。

- [ ] 4.2 verify（`tide-verifier`）：`openspec validate add-acp-turn-watchdog --strict` rc=0；
      真跑一条静默回合（夹具，`ACP_TURN_STALL_MS=200`）并录下「耗时 / code / 是否收到 cancel」三行证据；
      `ACP_TURN_STALL_MS=off` 再跑一次同夹具，录「未在 1s 内返回」的对照行。
      验证：证据写进 `notes/verify-*.md`（含命令与输出摘要）。
