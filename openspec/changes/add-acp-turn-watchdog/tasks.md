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

- [ ] 1.3 `agent-runner/acp-task-runner.js`：`adapterSupervisor` 门面转调时传 `stallMs: 0, hardCapMs: 0`；
      测试断言该次调用参数（用桩 adapter 记录）。
      验证：`node --test agent-runner/test/acp-public-facing.test.mjs` 绿 + 新用例断言 0/0。

## 2. facet chat 的结构化失败面

- [ ] 2.1 `facet/cli/facet.js`：`chatRun` 的 `--json` 路径在回合失败时追加
      `{ok:false, error:{code, message}}`（`code` 取 `err.code ?? 'TURN_FAILED'`）并保持非零退出；
      成功行字段集合不动。
      验证：新增夹具跑 `facet chat --json`，断言失败行 `error.code==='TURN_STALLED'`、
      成功行无 `ok:false`（负向对照同一条测试内两臂）。

## 3. tide 侧的结算与证据

- [ ] 3.1 `scripts/tide-run-backlog.mjs`：失败分支先解析 stdout 最后一行 JSON 的 `error.code`；
      `TURN_STALLED` → settle `turn_stalled` + `task_events` `task.turn_stalled`
      （`detail` 带 `reason/silentMs/lastUpdate`），且**跳过** `envKillByText`/`envKillByStructure`
      的重试阶梯；其他 code 走既有判定。`server/tide-convergence.js` 的 `settleReasonLabel`
      加 `turn_stalled` 一行。
      验证：`node --test server/tide-convergence.test.js`（若无则以 `node -e` 断言 label 非空）
      + 新用例覆盖「TURN_STALLED 不重试 / ACP_ERROR 仍重试」两臂。

## 4. 审核与验证

- [ ] 4.1 review（`tide-reviewer`）：对拍 8 条 Requirement 与实现；确认 `turn_timeout` 兜底与
      `TASK_TRANSITIONS` 未被改动；三条负向对照（`off` 回滚、思考 vs 静默、code 两臂）都在测试里可跑。
      验证：`node --test test/acp-turn-watchdog.test.mjs` 与
      `node --test test/acp-thought-pulse.test.mjs` 双绿。

- [ ] 4.2 verify（`tide-verifier`）：`openspec validate add-acp-turn-watchdog --strict` rc=0；
      真跑一条静默回合（夹具，`ACP_TURN_STALL_MS=200`）并录下「耗时 / code / 是否收到 cancel」三行证据；
      `ACP_TURN_STALL_MS=off` 再跑一次同夹具，录「未在 1s 内返回」的对照行。
      验证：证据写进 `notes/verify-*.md`（含命令与输出摘要）。
